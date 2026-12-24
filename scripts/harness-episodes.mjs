#!/usr/bin/env node
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  UsageError, readJournals, mergeEvents, applyClockOffsets, parseCommandLine, resolveRange, selectEvents,
  nowOf, detectFindings, PATTERNS, LIMITS, diagnosisGap, renderMarkdown, renderSummary, summarize, readLedger, applyLedger,
  jsonlPieces
} from './harness-journal.mjs'
import { createEpisodeFileAccess, sshLocator } from './harnessEpisodesRemote.mjs'

const HELP = 'Usage: node scripts/harness-episodes.mjs <journal|ssh://host/path>... [--since <date>] [--root <recorded>=<here>] [--ledger <file>] [--before <steps>] [--after <steps>] [--out <folder>] [--summary]'
// The episode window: steps before and after each selected event (REQ-043 AC3).
export const DEFAULT_WINDOW = Object.freeze({ before: 15, after: 10 })
const delimiter = value => !!value && value !== '..' && !value.startsWith('..' + path.sep) && !path.isAbsolute(value)
const episodeFile = id => /^[a-z0-9_-]+$/i.test(id) ? id : 'episode-' + createHash('sha256').update(id).digest('hex')
const markdown = value => String(value ?? '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])

function parse(argv) {
  const forwarded = ['show']
  let summary = false
  let out
  const window = { ...DEFAULT_WINDOW }
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === '--summary') summary = true
    else if (argument === '--before' || argument === '--after') {
      const value = argv[++index]
      if (!/^\d+$/.test(value ?? '') || Number(value) > 1000) throw new UsageError(argument + ' needs a number of steps from 0 to 1000.')
      window[argument.slice(2)] = Number(value)
    } else if (argument === '--out') {
      out = argv[++index]
      if (!out || out.startsWith('--') || out.startsWith('ssh://')) throw new UsageError('--out needs a local folder.')
    } else if (argument.startsWith('--')) {
      if (!['--since', '--root', '--ledger'].includes(argument)) throw new UsageError('Unknown option ' + argument)
      const value = argv[++index]
      if (!value || value.startsWith('--')) throw new UsageError(argument + ' needs a value.')
      forwarded.push(argument, value)
    } else forwarded.push(argument)
  }
  const options = parseCommandLine(forwarded)
  if (!options.journals.length) throw new UsageError('Name at least one journal folder.')
  return { options, out, summary, window }
}

function realOrParent(file) {
  if (fs.existsSync(file)) return fs.realpathSync(file)
  const parent = path.dirname(file)
  if (parent === file) return file
  return path.join(realOrParent(parent), path.basename(file))
}

// The "count first" ranking comes from each journal's index files (REQ-042 AC1). An index
// that is missing, unreadable or older than the newest run file is rebuilt in memory from
// the events the journal tool read (AC3); the index files themselves are never written.
function readIndexes(ctx, warn) {
  const fsx = ctx.fs
  const rebuilt = new Map()
  return ctx.journals.map(journal => {
    const newest = Math.max(0, ...journal.runs.map(run => fsx.statSync(run.file).mtimeMs))
    try {
      const [runs, sessions, fingerprints] = ['runs', 'sessions', 'fingerprints'].map(name => {
        const file = path.join(journal.dir, 'index', name + '.jsonl')
        if (fsx.statSync(file).mtimeMs < newest) throw new Error('stale')
        return fsx.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
      })
      return { journal: journal.given, fresh: true, runs: runs.length, sessions: sessions.length, fingerprints }
    } catch {
      warn(`${journal.given}: indexes missing, stale or unreadable; rebuilt them in memory from the runs.`)
      if (!rebuilt.size) for (const { e, journal: from, run } of mergeEvents(ctx)) {
        const index = rebuilt.get(from) ?? { sessions: new Set(), fingerprints: new Map() }
        rebuilt.set(from, index)
        if (e.kind === 'agent.session.start' && e.data?.session) index.sessions.add(e.data.session)
        if (typeof e.fp !== 'string') continue
        const fp = index.fingerprints.get(e.fp) ?? { fp: e.fp, kind: e.kind, count: 0, occurrences: 0, first: e.ts, last: e.ts, versions: new Set() }
        fp.count++
        fp.occurrences += typeof e.data?.repeats === 'number' && e.data.repeats > 0 ? e.data.repeats : 1
        if (e.ts < fp.first) fp.first = e.ts
        if (e.ts > fp.last) fp.last = e.ts
        if (run.start?.version) fp.versions.add(run.start.version)
        index.fingerprints.set(e.fp, fp)
      }
      const index = rebuilt.get(journal) ?? { sessions: new Set(), fingerprints: new Map() }
      const fingerprints = [...index.fingerprints.values()].map(fp => ({ ...fp, versions: [...fp.versions].sort() }))
      return { journal: journal.given, fresh: false, runs: journal.runs.length, sessions: index.sessions.size, fingerprints }
    }
  })
}

// Fingerprints of every journal, ranked by count (then name), from the indexes.
function rankFingerprints(indexes) {
  const merged = new Map()
  for (const index of indexes) for (const fp of index.fingerprints) {
    const entry = merged.get(fp.fp) ?? { fp: fp.fp, kind: fp.kind, count: 0, occurrences: 0 }
    entry.count += fp.count
    entry.occurrences += fp.occurrences ?? fp.count
    merged.set(fp.fp, entry)
  }
  return [...merged.values()].sort((a, b) => b.count - a.count || (a.fp < b.fp ? -1 : 1))
}

function goalComparisons(items, ctx) {
  const groups = new Map()
  for (const item of items) {
    const session = item.e.ref?.session ?? (item.e.kind === 'agent.session.start' ? item.e.data?.session : undefined)
    const goal = ctx.meta.sessions.get(session)?.goal
    if (!goal) continue
    if (!groups.has(goal)) groups.set(goal, new Map())
    const group = groups.get(goal)
    const stats = group.get(session) ?? { session, start: item.t, end: item.t, calls: 0, last: item }
    stats.end = item.t
    stats.calls += Number(item.e.kind === 'agent.tool.call')
    stats.last = item
    group.set(session, stats)
  }
  const findings = []
  for (const [goal, group] of groups) {
    if (group.size < 2) continue
    const candidates = [...group.values()]
    const measures = [['longest', x => x.end - x.start], ['most-calls', x => x.calls]]
    for (const [name, measure] of measures) {
      const ranked = [...candidates].sort((a, b) => measure(b) - measure(a))
      if (measure(ranked[0]) === measure(ranked[1])) continue
      const item = ranked[0].last
      findings.push({ id: `goal-${name}-${item.e.id}`, key: `goal:${name}:${goal}`,
        title: `${name === 'longest' ? 'Longest run' : 'Most tool calls'} across ${ranked.length} sessions for the same goal`,
        events: [item.e.id], occurrences: ranked.length, versions: [item.run.start?.version].filter(Boolean) })
    }
  }
  return findings
}

export function episodeWindow(ctx, options, item, steps = DEFAULT_WINDOW) {
  const { e } = item
  // Tool results and their child CLI events share the call span. A broader
  // panel or actor keeps nearby tool calls, messages and actions in view.
  const window = { ...options, aroundId: e.id, hasMatch: true, window: { before: steps.before, after: steps.after } }
  if (e.panel) window.multi = { ...window.multi, '--panel': [e.panel] }
  else if (e.actor) window.actors = [e.actor]
  else if (e.span || e.parent) window.spans = [e.span ?? e.parent]
  else if (e.ws) window.multi = { ...window.multi, '--workspace': [e.ws] }
  return selectEvents(ctx, window)
}

// The episodes to write, by problem and by pattern, from the journal tool's findings
// (REQ-043 AC1, AC2). The tool decides what is a finding; this only picks which of them
// get an episode, splits crashes and flags into one episode each, and adds the two goal
// comparisons that need several sessions.
export function chooseEpisodes(ctx, selected) {
  const byId = new Map(selected.map(item => [item.e.id, item]))
  const covered = new Set()
  const findings = ctx.findings.list.filter(finding => {
    const include = finding.occurrences >= 2 || finding.tag === 'FLAG' || finding.tag === 'CRASH'
      || finding.type === 'diagnosis-gap' || Object.hasOwn(PATTERNS, finding.label)
      || finding.events.some(id => byId.get(id)?.e.level === 'error')
    if (include) for (const id of finding.events) covered.add(id)
    return include
  }).flatMap(finding => {
    if (finding.tag !== 'CRASH' || finding.events.length < 2) return [finding]
    return finding.events.map(id => ({ ...finding, id: finding.id + '-' + id, events: [id], occurrences: 1 }))
  })
  for (const item of selected) {
    const { e } = item
    if (e.level === 'error' && !covered.has(e.id)) findings.push({
      id: `error-${e.id}`, key: e.fp ?? e.kind, title: e.msg ?? e.kind, events: [e.id], occurrences: 1,
      versions: [item.run.start?.version].filter(Boolean)
    })
  }
  findings.push(...goalComparisons(selected, ctx))
  return findings
}

// The default --out folder, dated by the day in the chosen time zone (local unless --tz).
export function defaultOutput(env, zone) {
  const now = nowOf(env, zone)
  const day = new Date(now + zone.offset(now) * 60000).toISOString().slice(0, 10)
  return fileURLToPath(new URL(`../test-results/${day}/episodes`, import.meta.url))
}

// Folders an episode must never be written into: the journals, the folders --root reads
// transcripts from, and the folders holding the transcripts the journals name (REQ-042 AC5).
function protectedFolders(ctx, userRoots) {
  const folders = ctx.journals.map(journal => ({ folder: journal.real, what: `the journal ${journal.given}` }))
  for (const root of userRoots) folders.push({ folder: realOrParent(path.resolve(root.to)), what: `the --root folder ${root.to}` })
  for (const session of ctx.meta.sessions.values()) {
    const transcript = typeof session.transcript === 'string' ? session.transcript.replace(/^~(?=\/|$)/, process.env.HOME ?? '~') : ''
    if (path.isAbsolute(transcript)) folders.push({ folder: realOrParent(path.dirname(transcript)), what: `the transcript folder of ${session.transcript}` })
  }
  return folders
}

const shellWord = word => /^[A-Za-z0-9_./:=@%+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Episodes name where evidence really lives. Files read over SSH were copied into a
// temporary folder that is deleted when the run ends, so every reference to that copy is
// replaced: `open:` commands lose the --root that pointed at it, links into it become the
// ssh:// address or cooperate-runtime:// locator, and a transcript that could not be read
// over SSH says why (REQ-042 AC4, REQ-043 AC3).
export function placeRemoteEvidence(text, { output, mounts, autoRoots = [], unreadable = new Map() }) {
  for (const root of autoRoots) text = text.replaceAll(' --root ' + shellWord(`${root.from}=${root.to}`), '')
  const ordered = [...mounts].sort((a, b) => b.local.length - a.local.length)
  const locate = file => {
    for (const mount of ordered) {
      const relative = path.relative(mount.local, file)
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue
      return relative ? mount.shown.replace(/\/$/, '') + '/' + relative.split(path.sep).join('/') : mount.shown
    }
  }
  text = text.split('\n').map(line => {
    if (!line.startsWith('transcript not readable here: ')) return line
    for (const [local, problem] of unreadable) {
      if (line.includes(local) || line.includes(local.replace(/([\\`*_[\]<>|])/g, '\\$1'))) {
        return `transcript not readable here: \`${problem.shown}\` could not be read over SSH from ${problem.host}: ${problem.reason}; copy it here and pass --root <recorded>=<folder>`
      }
    }
    return line
  }).join('\n')
  text = text.replace(/\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)/g, (link, label, href) => {
    if (href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return link
    let file
    try { file = path.resolve(output, decodeURI(href.replace(/%29/g, ')'))) } catch { return link }
    const shown = locate(file)
    if (!shown) return link
    const plain = label.replace(/\\(.)/g, '$1')
    return plain === shown || shown.endsWith('/' + plain) ? '`' + shown + '`' : `${label} (\`${shown}\`)`
  })
  for (const mount of ordered) {
    text = text.replace(new RegExp(escapeRegExp(mount.local) + '(?![0-9])', 'g'), mount.shown.replace(/\$/g, '$$$$'))
  }
  return text
}

export function extractEpisodes(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env, ssh, timeout } = {}) {
  if (argv.some(arg => arg === '--help' || arg === '-h')) { stdout.write(HELP + '\n'); return 0 }
  const warnings = new Set()
  const warn = text => { if (!warnings.has(text)) { warnings.add(text); stderr.write(text + '\n') } }
  const access = createEpisodeFileAccess({ ssh, timeout, warn })
  try {
    const { options, out, summary, window: steps } = parse(argv)
    const userRoots = [...options.roots]
    const dirs = options.journals.map(value => {
      if (!value.startsWith('ssh://')) return value
      const locator = sshLocator(value)
      return access.mount(locator.host, locator.remotePath, value.replace(/\/$/, ''))
    })
    const ctx = readJournals(dirs, { fs: access.fs })
    for (const journal of ctx.journals) {
      journal.given = options.journals[dirs.indexOf(journal.given)] ?? journal.given
      const skipped = journal.runs.reduce((sum, run) => sum + run.skipped.length, 0)
      if (skipped) warn(`${journal.given}: skipped ${skipped} line(s) that did not parse.`)
      if (journal.newer) warn(`${journal.given}: schema ${journal.schemaVersion} is newer; reporting fields this reader knows.`)
    }
    const indexes = readIndexes(ctx, warn)
    applyClockOffsets(ctx)
    options.prog = ['tools/journal']
    resolveRange(ctx, options, { now: nowOf(env, options.zone), fs: access.fs })
    const runtimes = new Map()
    const autoRoots = []
    const unreadable = new Map()
    const offsetFor = (event, journal) => runtimes.get(`${journal.index}:${event.ws}`)
    for (const { e, journal } of mergeEvents(ctx)) {
      if (e.kind === 'ws.runtime.connect' && e.ws && e.data?.host) runtimes.set(`${journal.index}:${e.ws}`, e.data)
      if (e.kind !== 'agent.session.start') continue
      const transcript = e.ref?.transcript ?? e.data?.transcript
      if (!transcript?.startsWith('cooperate-runtime://')) continue
      if (options.roots.some(root => transcript === root.from || transcript.startsWith(root.from + '/'))) continue
      const runtime = offsetFor(e, journal)
      if (!runtime?.host) continue
      let local
      try {
        const remotePath = decodeURIComponent(transcript.replace(/^cooperate-runtime:\/\/[^/]+/, ''))
        local = access.mount(runtime.host, remotePath, transcript)
      } catch { warn(`${transcript}: no usable SSH address; copy the transcript locally and pass --root.`); continue }
      // Fetch it now, so a failure is known with its reason before episodes are written.
      try { if (access.fs.statSync(local).isFile()) access.fs.readFileSync(local) }
      catch { unreadable.set(local, { shown: transcript, host: runtime.host, reason: access.problem(local) ?? 'it could not be read' }) }
      autoRoots.push({ from: transcript, to: local })
      options.roots.push({ from: transcript, to: local })
    }
    options.roots.sort((a, b) => b.from.length - a.from.length)
    ctx.findings = detectFindings(ctx, options)
    if (options.ledger) {
      const ledger = readLedger(options.ledger, access.fs, warn)
      ctx.ledger = applyLedger(ctx.findings, ledger)
      for (const [fingerprint, entry] of ledger) {
        if (entry.status.startsWith('fixed@') && !entry.test) warn(`${fingerprint}: fixed entry has no test.`)
      }
      for (const entry of ctx.ledger.unseen) if (entry.status.startsWith('fixed@')) warn(`${entry.fingerprint}: fixed fingerprint not seen in this range; check whether guidance can be removed.`)
      for (const finding of ctx.findings.list) if (finding.review?.state === 'back') warn(`${finding.key}: still seen after a fix; check whether the fix or guidance should be removed.`)
      for (const finding of ctx.findings.list) if (finding.review?.grown) warn(`${finding.key}: noted finding grew from ${finding.review.count} to ${finding.occurrences}; look at it again.`)
    }
    const selected = [...selectEvents(ctx, options)]
    const byId = new Map(selected.map(item => [item.e.id, item]))
    const totals = summarize(ctx, selected, options)
    const place = (text, output) => placeRemoteEvidence(text, { output, mounts: access.mounts(), autoRoots, unreadable })
    if (summary) {
      const counts = JSON.parse(place(renderSummary(ctx, totals, { ...options, format: 'jsonl' }), process.cwd()))
      const patterns = ctx.findings.list.filter(finding => Object.keys(PATTERNS).includes(finding.label)).map(finding => ({
        pattern: finding.label, occurrences: finding.occurrences, events: finding.events
      }))
      const ranking = rankFingerprints(indexes)
      stdout.write(JSON.stringify({ ...counts, ranking, indexes: indexes.map(({ fingerprints, ...index }) => ({ ...index, fingerprints: fingerprints.length })), patterns, patternLimits: LIMITS }, null, 2) + '\n')
      return 0
    }
    const output = realOrParent(path.resolve(out ?? defaultOutput(env, options.zone)))
    for (const { folder, what } of protectedFolders(ctx, userRoots)) if (output === folder || delimiter(path.relative(folder, output))) {
      throw new UsageError(`Output ${output} is inside ${what}.`)
    }

    const findings = chooseEpisodes(ctx, selected)
    fs.mkdirSync(output, { recursive: true })
    for (const finding of findings) {
      const window = new Map()
      for (const id of finding.events) {
        const item = byId.get(id)
        if (item) for (const nearby of episodeWindow(ctx, options, item, steps)) window.set(nearby.e.id, nearby)
      }
      const items = selected.filter(item => window.has(item.e.id))
      const stats = summarize(ctx, items, options)
      // Each event's lane, as the journal tool's JSONL output gives it (REQ-043 AC5).
      const lanes = new Map([...jsonlPieces(ctx, items, options, { findings: [] })].map(line => {
        const event = JSON.parse(line)
        return [event.id, event.merge?.lane ?? 'unknown']
      }))
      const provenance = items.map(({ e, journal }) => {
        const lane = lanes.get(e.id) ?? 'unknown'
        const offset = offsetFor(e, journal)?.clockOffset
        const sourceTime = Date.parse(e.srcTs) - offset
        const src = Number.isFinite(sourceTime) ? new Date(sourceTime).toISOString() : undefined
        return `- [${e.id}](#${e.id}) · lane \`${lane}\`${src ? ` · source time ${src}` : ''}`
      })
      const diagnosis = finding.events.map(id => byId.get(id)?.e).filter(Boolean).map(diagnosisGap).filter(Boolean)
      const header = `# ${markdown(finding.title)}\n\nFinding: \`${markdown(finding.key)}\` · ${finding.occurrences} occurrence(s) · versions ${finding.versions.join(', ') || 'unknown'}\n\n`
      const text = place(renderMarkdown(ctx, items, options, stats, { base: output }), output)
      const grown = finding.review?.grown ? ` (grown to ${finding.occurrences} since its note of ${finding.review.count}; look at it again)` : ''
      const review = finding.review?.state ? `Review state: ${finding.review.state}${grown}\n\n` : ''
      const notes = diagnosis.length ? diagnosis.map(reason => `Not enough to diagnose: ${markdown(reason)}`).join('\n') + '\n\n' : ''
      const file = path.join(output, episodeFile(finding.id) + '.md')
      const staging = fs.mkdtempSync(path.join(output, '.episode-'))
      try {
        const prepared = path.join(staging, 'episode.md')
        fs.writeFileSync(prepared, header + review + notes + '## Evidence\n\n' + provenance.join('\n') + '\n\n' + text, { mode: 0o600 })
        fs.renameSync(prepared, file)
      } finally { fs.rmSync(staging, { recursive: true, force: true }) }
    }
    stdout.write(`Wrote ${findings.length} episodes to ${output}\n`)
    return 0
  } catch (error) {
    stderr.write(error.message + '\n')
    return error instanceof UsageError ? 2 : 1
  } finally { access.close() }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = extractEpisodes(process.argv.slice(2))
}
