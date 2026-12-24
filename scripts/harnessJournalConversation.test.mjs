// The whole conversation, joined to the events (Research §6.8 item 4): every transcript entry
// is shown once, in the transcript's own order, at the event that owns it, never placed by
// timestamp. Checked on the HTML page, whose blocks carry their entry ids.
// Test Plan: optimization-capture §4.7.4
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FIX, parse5 } from './harnessJournalTestHelpers.mjs'
import { ROOTS, run } from './harnessJournalTestCommands.mjs'

const BOTH = ['fixtures/server', 'fixtures/laptop']

// Every transcript in the fixtures (the made-up homes and the journals' archive copies):
// entry id → { session, index in file order, ts }.
function transcripts() {
  const entries = new Map(), sessions = new Map()
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n)
      if (fs.statSync(p).isDirectory()) walk(p)
      else if (n.endsWith('.jsonl') && !n.endsWith('.events.jsonl') && !p.includes(`${path.sep}runs${path.sep}`) && !p.includes(`${path.sep}index${path.sep}`)) {
        const lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
        if (lines[0]?.type !== 'session') continue
        const sid = lines[0].id
        const list = sessions.get(sid) ?? []
        lines.slice(1).forEach((e, i) => { if (!entries.has(e.id)) { entries.set(e.id, { session: sid, index: i, ts: e.timestamp, type: e.type, role: e.message?.role }); list.push(e.id) } })
        sessions.set(sid, list)
      }
    }
  }
  walk(path.join(FIX, 'hosts'))
  for (const j of ['laptop', 'server']) walk(path.join(FIX, j, 'archive'))
  return { entries, sessions }
}

function blocks(args) {
  const r = run([...args, '--format', 'html'])
  assert.equal(r.code, 0, r.stderr)
  const out = []
  const walk = (n) => {
    const cls = n.attrs?.find((a) => a.name === 'class')?.value ?? ''
    if (cls.split(' ').includes('block') && n.attrs.some((a) => a.name === 'data-entry')) out.push({ entry: n.attrs.find((a) => a.name === 'data-entry').value, role: cls.match(/role-(\S+)/)[1], toolCall: n.attrs.find((a) => a.name === 'data-tool-call')?.value ?? null })
    for (const c of n.childNodes ?? []) walk(c)
  }
  walk(parse5.parse(r.stdout))
  return out
}

// The checks, as a function, so the prove-fail below can run them on a wrong placement.
function problems(shown, { entries }) {
  const found = []
  const seen = new Set()
  const last = new Map()
  for (const b of shown) {
    const t = entries.get(b.entry)
    if (!t) { found.push(`block of unknown entry ${b.entry}`); continue }
    const key = `${b.entry}|${b.role}|${b.toolCall}`
    if (seen.has(key)) found.push(`shown twice: ${key}`)
    seen.add(key)
    const prev = last.get(t.session) ?? -1
    if (t.index < prev) found.push(`out of transcript order in ${t.session}: entry ${b.entry} (#${t.index}) after #${prev}`)
    last.set(t.session, Math.max(prev, t.index))
  }
  return found
}

const T = transcripts()
const full = blocks([...BOTH, ...ROOTS])

test('T-U-24.2.24 every block is a real entry, shown once, in its transcript\'s file order', () => {
  assert.ok(full.length > 150, `${full.length} blocks`)
  assert.deepEqual(problems(full, T), [])
})

test('T-U-24.2.24 nothing is left out: every message of every transcript that can be read is shown', () => {
  const shownEntries = new Set(full.map((b) => b.entry))
  const readable = new Set([...shownEntries].map((id) => T.entries.get(id).session))
  assert.ok(readable.size >= 8, `${readable.size} sessions joined`)
  for (const sid of readable) {
    const missing = T.sessions.get(sid).filter((id) => { const e = T.entries.get(id); return e.type === 'message' && !shownEntries.has(id) })
    assert.deepEqual(missing, [], `session ${sid}`)
  }
})

test('T-U-24.2.24 the conversation is never placed by timestamp (prove-fail: a timestamp placement is caught)', () => {
  // The session with the clock jump writes entries whose timestamps go back. Ordering its blocks
  // by timestamp, as a join by time would, breaks the transcript order the checks require.
  const byTs = [...full].sort((a, b) => Date.parse(T.entries.get(a.entry).ts) - Date.parse(T.entries.get(b.entry).ts))
  const found = problems(byTs, T)
  assert.ok(found.some((p) => p.startsWith('out of transcript order')), 'a timestamp join would be caught')
})

test('T-U-24.2.24 under a filter, a block is shown only with the event that owns it', () => {
  const some = blocks([...BOTH, ...ROOTS, '--kind', 'agent.tool.call'])
  assert.ok(some.length > 0)
  assert.deepEqual(problems(some, T), [])
  assert.ok(some.every((b) => b.role === 'call' || b.role === 'result' || b.role === 'agent' || b.role === 'thinking'), [...new Set(some.map((b) => b.role))].join())
  assert.equal(blocks([...BOTH, ...ROOTS, '--brief']).length, 0, '--brief shows no conversation')
})

test('T-U-24.2.25 where a transcript cannot be read, the output says why at that point', () => {
  const md = run(BOTH).stdout // no --root: the homes are not found
  assert.match(md, /transcript not readable here: nothing is at \/Users\/robin-poc4\/.*; if it is on another computer, pass --root/)
  assert.match(md, /transcript not readable here: it is on build-box, which only CoOperate's runtime can reach/)
  const all = run([...BOTH, ...ROOTS]).stdout
  assert.match(all, /transcript not readable here: the chat was deleted and its copy into archive\/ failed/)
  assert.match(all, /transcript: \[archive\/2026-12-09\/[0-9a-f-]+\/\]/) // the archived folder copy of an attached chat
})

test('T-U-24.2.25 headings use the chat\'s title at that point; renames are lines of their own', () => {
  const md = run([...BOTH, ...ROOTS, '--brief']).stdout
  const heads = md.split('\n').filter((l) => /^### Agent chat “/.test(l))
  const orchard = heads.filter((l) => l.includes('Summarise the orchard'))
  const titles = [...new Set(orchard.map((l) => l.match(/“(.*?)”/)[1]))]
  assert.deepEqual(titles, ['New chat', 'Orchard survey summary', 'Orchard \\<summary\\> & "notes"'])
  assert.match(md, /chat renamed “Orchard survey summary” → “Orchard \\<summary\\> & "notes"” by the person/)
})

test('T-U-24.2.25 an event whose entry is not in its transcript says so at that point', () => {
  const md = run([...BOTH, ...ROOTS]).stdout
  assert.match(md, /skill read `orchard-notes` \(user\) · entry ab12cd34 is not in the transcript/)
})

test('T-U-24.2.25 --root: the longer of two matching prefixes wins, whichever is given first', () => {
  // The blocks shown (the printed open: commands repeat the --root options, so they differ).
  assert.ok(full.length > 50)
  // A shorter prefix that would send /Users/… elsewhere does not take over the longer one.
  assert.deepEqual(blocks([...BOTH, '--root', '/Users=fixtures/nowhere', ...ROOTS]), full)
  assert.deepEqual(blocks([...BOTH, ...ROOTS, '--root', '/Users=fixtures/nowhere']), full)
  // A longer wrong prefix wins over a shorter right-looking one, and the output says where it looked.
  const md = run([...BOTH, '--root', '/Users/robin-poc4=fixtures/nowhere', '--root', '/Users=fixtures/hosts']).stdout
  assert.match(md, /nothing is at \/Users\/robin-poc4\/[^ ]* \(looked in [^)]*fixtures\/nowhere\//)
})

test('T-U-24.2.25 a transcript that does not parse says so at that point; transcripts are unchanged after every run; --brief is under three quarters of the full size', async () => {
  const { tmpDir, treeHash } = await import('./harnessJournalTestHelpers.mjs')
  const before = treeHash(path.join(FIX, 'hosts'))
  const sizes = {}
  for (const args of [[...BOTH, ...ROOTS], [...BOTH, ...ROOTS, '--brief'], [...BOTH, ...ROOTS, '--format', 'html']]) {
    const r = run(args)
    assert.equal(r.code, 0, r.stderr)
    sizes[args.at(-1)] = Buffer.byteLength(r.stdout)
    assert.equal(treeHash(path.join(FIX, 'hosts')), before, `${args.join(' ')} left the transcripts as they were`)
  }
  // Smaller by the whole conversation (the "Needs review" list is the same in both).
  assert.ok(sizes['--brief'] < sizes['/Users/garden-poc4=fixtures/hosts/studio-mac'] * 0.75, `--brief ${sizes['--brief']} against ${sizes['/Users/garden-poc4=fixtures/hosts/studio-mac']}`)
  const d = tmpDir('broken-transcript')
  try {
    const hosts = path.join(d, 'hosts')
    fs.cpSync(path.join(FIX, 'hosts'), hosts, { recursive: true })
    const files = []
    const walk = (x) => { for (const n of fs.readdirSync(x).sort()) { const p = path.join(x, n); if (fs.statSync(p).isDirectory()) walk(p); else if (n.endsWith('.jsonl') && !n.endsWith('.events.jsonl')) files.push(p) } }
    walk(path.join(hosts, 'travel-laptop'))
    const broken = files.find((f) => JSON.parse(fs.readFileSync(f, 'utf8').split('\n')[0]).type === 'session')
    fs.writeFileSync(broken, 'this is not JSON\n{ nor is this\n')
    const r = run([...BOTH, '--root', `/Users/robin-poc4=${path.join(hosts, 'travel-laptop')}`, '--root', `/Users/garden-poc4=${path.join(hosts, 'studio-mac')}`])
    assert.equal(r.code, 0, r.stderr)
    // REQ-059 AC3: the reason is that the file doesn't parse, at the path the journal recorded.
    const recorded = '/Users/robin-poc4/' + path.relative(path.join(hosts, 'travel-laptop'), broken).split(path.sep).join('/')
    assert.equal(unescapedReasons(r.stdout).filter((l) => l.includes(recorded)).length > 0, true, r.stdout)
    for (const l of unescapedReasons(r.stdout).filter((l) => l.includes(recorded))) assert.equal(l, `transcript not readable here: the file at ${recorded} doesn't parse`)
    assert.doesNotMatch(r.stdout, /another chat's transcript|holds no transcript of this session/)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

// The "transcript not readable here" lines of a Markdown output, with the Markdown escapes undone.
const unescapedReasons = (md) => md.split('\n').filter((l) => l.startsWith('transcript not readable here: ')).map((l) => l.replace(/\\([\\`*_[\]<>|])/g, '$1'))

test('T-U-24.2.25 an archived copy that does not parse says so, naming the file in archive/', async () => {
  const { tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const d = tmpDir('broken-archive')
  try {
    const laptop = path.join(d, 'laptop')
    fs.cpSync(path.join(FIX, 'laptop'), laptop, { recursive: true })
    const copies = []
    const walk = (x) => { for (const n of fs.readdirSync(x).sort()) { const p = path.join(x, n); if (fs.statSync(p).isDirectory()) walk(p); else if (n.endsWith('.jsonl') && !n.endsWith('.events.jsonl')) copies.push(p) } }
    walk(path.join(laptop, 'archive'))
    assert.equal(copies.length, 1)
    const intact = run(['fixtures/server', laptop, ...ROOTS])
    assert.equal(intact.code, 0, intact.stderr)
    assert.deepEqual(unescapedReasons(intact.stdout).filter((l) => /archived copy|the file at archive\//.test(l)), [])
    fs.writeFileSync(copies[0], 'this is not JSON\n{ nor is this\n')
    const r = run(['fixtures/server', laptop, ...ROOTS])
    assert.equal(r.code, 0, r.stderr)
    const rel = path.relative(laptop, copies[0]).split(path.sep).join('/')
    assert.ok(unescapedReasons(r.stdout).includes(`transcript not readable here: the file at ${rel} doesn't parse`), unescapedReasons(r.stdout).join('\n'))
    assert.doesNotMatch(r.stdout, /holds no file of this session/)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})


// --- small synthetic changes to a copy of the transcripts (the shared fixture stays as it is) ---

const SESSION_FILES = (dir) => {
  const out = []
  const walk = (d) => { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else if (n.endsWith('.jsonl') && !n.endsWith('.events.jsonl')) out.push(p) } }
  walk(dir)
  return out
}
const editTranscripts = (hosts, edit) => {
  for (const f of SESSION_FILES(hosts)) {
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const changed = edit(lines, f)
    if (changed) fs.writeFileSync(f, changed.map((x) => JSON.stringify(x)).join('\n') + '\n')
  }
}

// The whole conversation, in process, with the transcripts read from `hosts`.
async function conversation(hosts, { fsx = fs, format = 'md' } = {}) {
  const { main } = await import('./harness-journal.mjs')
  let out = ''
  const code = await main([path.join(FIX, 'server'), path.join(FIX, 'laptop'), '--root', `/Users/robin-poc4=${path.join(hosts, 'travel-laptop')}`, '--root', `/Users/garden-poc4=${path.join(hosts, 'studio-mac')}`, '--format', format], {
    stdout: { write: (s) => { out += s; return true }, once() {} }, stderr: { write: () => true }, fs: fsx, env: { JOURNAL_NOW: '2026-12-12 12:00' }, prog: ['journal'],
  })
  assert.equal(code, 0)
  return out
}

async function withHosts(fn) {
  const { tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const d = tmpDir('transcripts')
  try {
    const hosts = path.join(d, 'hosts')
    fs.cpSync(path.join(FIX, 'hosts'), hosts, { recursive: true })
    return await fn(hosts)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
}

test('T-U-24.2.24 shuffled transcript timestamps, and times moved past the events, change nothing in the output', async () => {
  await withHosts(async (hosts) => {
    const before = { md: await conversation(hosts), html: await conversation(hosts, { format: 'html' }) }
    assert.match(before.md, /The north survey is the longest; start there\./)
    // The entries' times in reverse order within each transcript.
    editTranscripts(hosts, (lines) => { const ts = lines.slice(1).map((x) => x.timestamp).reverse(); return [lines[0], ...lines.slice(1).map((x, i) => ({ ...x, timestamp: ts[i] }))] })
    assert.equal(await conversation(hosts), before.md, 'reversed times')
    assert.equal(await conversation(hosts, { format: 'html' }), before.html, 'reversed times (HTML)')
    // Every entry a day after every event.
    editTranscripts(hosts, (lines) => [lines[0], ...lines.slice(1).map((x) => ({ ...x, timestamp: new Date(Date.parse(x.timestamp) + 86400000 * 3).toISOString() }))])
    assert.equal(await conversation(hosts), before.md, 'times moved past the events')
  })
})

test('T-U-24.2.24 a thinking signature is never printed, and a redacted thinking block says so', async () => {
  await withHosts(async (hosts) => {
    const plain = await conversation(hosts)
    assert.match(plain, /The north survey is the longest; start there\./)
    assert.doesNotMatch(plain, /sig_98356b3dd5e710565bbaf143/)
    // As Pi writes a provider's redacted_thinking: placeholder text, the opaque payload as signature.
    editTranscripts(hosts, (lines) => lines.some((x) => JSON.stringify(x).includes('The north survey is the longest')) && lines.map((x) => x.message?.role !== 'assistant' ? x
      : { ...x, message: { ...x.message, content: x.message.content.map((b) => b.type === 'thinking' ? { type: 'thinking', thinking: '[Reasoning redacted]', thinkingSignature: 'opaque_madeup_payload_0001', redacted: true } : b) } }))
    for (const format of ['md', 'html']) {
      const out = await conversation(hosts, { format })
      assert.match(out, /\[thinking redacted by the provider\]/, format)
      assert.doesNotMatch(out, /opaque_madeup_payload_0001|Reasoning redacted|The north survey is the longest/, format)
    }
  })
})

test('T-U-24.2.24 details.fullOutputPath is never followed: the file it names is not opened or shown', async () => {
  await withHosts(async (hosts) => {
    const full = path.join(path.dirname(hosts), 'full-output.txt')
    fs.writeFileSync(full, 'MADE-UP FULL OUTPUT that only the side file holds\n')
    let added = 0
    editTranscripts(hosts, (lines) => lines.map((x) => {
      if (x.message?.role !== 'toolResult' || added) return x
      added++
      return { ...x, message: { ...x.message, details: { ...x.message.details, truncation: { truncated: true }, fullOutputPath: full } } }
    }))
    assert.equal(added, 1)
    const touched = []
    const watch = (name) => (file, ...rest) => { if (String(file) === full) touched.push(name); return fs[name](file, ...rest) }
    const guarded = { ...fs, openSync: watch('openSync'), readFileSync: watch('readFileSync'), statSync: watch('statSync'), existsSync: watch('existsSync'), createReadStream: watch('createReadStream') }
    for (const format of ['md', 'html']) {
      const out = await conversation(hosts, { fsx: guarded, format })
      assert.doesNotMatch(out, /MADE-UP FULL OUTPUT/, format)
    }
    assert.deepEqual(touched, [])
  })
})

// The transcript blocks of an HTML page, in document order, each with the event (`li data-id`)
// it is shown at.
function placedBlocks(html) {
  const out = []
  const walk = (n, event) => {
    const attr = (name) => n.attrs?.find((a) => a.name === name)?.value
    if (n.nodeName === 'li' && attr('data-id')) event = attr('data-id')
    const cls = attr('class') ?? ''
    if (cls.split(' ').includes('block') && attr('data-entry') != null) out.push({ entry: attr('data-entry'), role: cls.match(/role-(\S+)/)[1], toolCall: attr('data-tool-call') ?? null, event })
    for (const c of n.childNodes ?? []) walk(c, event)
  }
  walk(parse5.parse(html), null)
  return out
}

// `${session}|${toolCall}` → the agent.tool.call event that owns the call, from both journals.
// `nested` holds the calls with events of their own inside (a CLI call in a bash call): those
// show the call on a separate opening line.
function callOwners() {
  const owners = new Map(), spans = new Map(), parents = new Set()
  for (const j of ['laptop', 'server']) {
    const runs = path.join(FIX, j, 'runs')
    for (const day of fs.readdirSync(runs).sort()) for (const f of fs.readdirSync(path.join(runs, day)).sort()) {
      for (const l of fs.readFileSync(path.join(runs, day, f), 'utf8').split('\n')) {
        let e
        try { e = JSON.parse(l) } catch { continue }
        if (e?.parent) parents.add(e.parent)
        if (e?.kind === 'agent.tool.call' && e.ref?.toolCall) {
          const key = `${e.ref.session.replace(/^ses_/, '')}|${e.ref.toolCall}`
          owners.set(key, e.id)
          spans.set(key, e.span)
        }
      }
    }
  }
  owners.nested = new Set([...spans].filter(([, span]) => parents.has(span)).map(([key]) => key))
  return owners
}

// Calls and results not shown at the event that owns their call.
function misplaced(shown, owners, session) {
  return shown.filter((b) => b.toolCall && (b.role === 'call' || b.role === 'result') && owners.has(`${session}|${b.toolCall}`) && !owners.nested?.has(`${session}|${b.toolCall}`) && b.event !== owners.get(`${session}|${b.toolCall}`))
    .map((b) => `${b.role} ${b.toolCall} at ${b.event}`)
}

test('T-U-24.2.24 a transcript with a fork shows both branches, in file order', async () => {
  await withHosts(async (hosts) => {
    let session = null, forked = 0
    // The second person message of the first transcript with two becomes a sibling of the first
    // (same parent), after a branch summary, as Pi writes a fork made by going back in the tree.
    editTranscripts(hosts, (lines) => {
      if (session) return null
      const people = lines.map((x, i) => x.message?.role === 'user' ? i : -1).filter((i) => i >= 0)
      if (people.length < 2) return null
      session = lines[0].id
      const [first, second] = people
      const summary = { type: 'branch_summary', id: 'branchsum01', parentId: lines[first].parentId, timestamp: lines[second].timestamp, fromId: lines[second - 1].id, summary: 'Synthetic summary of the branch left behind' }
      forked++
      return [...lines.slice(0, second), summary, { ...lines[second], parentId: summary.id }, ...lines.slice(second + 1)]
    })
    assert.equal(forked, 1)
    const file = SESSION_FILES(hosts).find((f) => f.includes(session))
    const entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    // The fork is real: two entries share a parent.
    const people = entries.filter((x) => x.message?.role === 'user')
    const summary = entries.find((x) => x.id === 'branchsum01')
    assert.equal(typeof summary.parentId, 'string')
    assert.equal(summary.parentId, people[0].parentId)
    assert.equal(people[1].parentId, summary.id)
    const order = new Map(entries.map((x, i) => [x.id, i]))
    const html = await conversation(hosts, { format: 'html' })
    const shown = placedBlocks(html).filter((b) => order.has(b.entry))
    // Every message entry of both branches is shown, and the summary of the one left behind.
    const expected = entries.filter((x) => x.type === 'message' || x.type === 'branch_summary').map((x) => x.id)
    assert.deepEqual([...new Set(shown.map((b) => b.entry))].sort(), [...new Set(expected)].sort())
    assert.ok(shown.some((b) => b.entry === 'branchsum01' && b.role === 'branch-summary'))
    // In file order: never an entry before one that comes earlier in the file.
    const back = shown.filter((b, i) => i > 0 && order.get(b.entry) < order.get(shown[i - 1].entry))
    assert.deepEqual(back, [])
    assert.match(await conversation(hosts), /Synthetic summary of the branch left behind/)
  })
})

test('T-U-24.2.24 parallel tool results written out of call order are shown at their own calls\' events', async () => {
  await withHosts(async (hosts) => {
    let session = null, pair = null
    const owners = callOwners()
    // Two consecutive calls become one assistant message with both calls (a parallel call), and
    // their results are written in the other order. The second message keeps its entry, empty.
    editTranscripts(hosts, (lines) => {
      if (session) return null
      const calls = (x) => x?.message?.role === 'assistant' ? (x.message.content ?? []).filter((b) => b.type === 'toolCall') : []
      const plain = (x) => calls(x).length === 1 && owners.has(`${lines[0].id}|${calls(x)[0].id}`) && !owners.nested.has(`${lines[0].id}|${calls(x)[0].id}`)
      const i = lines.findIndex((x, i) => plain(x) && plain(lines[i + 2]) && lines[i + 1]?.message?.toolCallId === calls(x)[0].id
        && calls(lines[i + 2]).length === 1 && lines[i + 2].message.content.length === 1 && lines[i + 3]?.message?.toolCallId === calls(lines[i + 2])[0].id)
      if (i < 0) return null
      session = lines[0].id
      pair = [calls(lines[i])[0].id, calls(lines[i + 2])[0].id]
      const both = { ...lines[i], message: { ...lines[i].message, content: [...lines[i].message.content, ...lines[i + 2].message.content] } }
      const emptied = { ...lines[i + 2], message: { ...lines[i + 2].message, content: [] } }
      return [...lines.slice(0, i), both, lines[i + 3], lines[i + 1], emptied, ...lines.slice(i + 4)]
    })
    assert.ok(pair, 'a transcript has two consecutive single calls')
    const [a, b] = pair.map((c) => owners.get(`${session}|${c}`))
    assert.ok(a && b && a !== b, 'each call has its own event')
    const shown = placedBlocks(await conversation(hosts, { format: 'html' }))
    // Both calls and both results are shown, each once, at its own call's event.
    for (const [call, owner] of [[pair[0], a], [pair[1], b]]) {
      assert.deepEqual(shown.filter((x) => x.toolCall === call).map((x) => [x.role, x.event]), [['call', owner], ['result', owner]], call)
    }
    assert.deepEqual(misplaced(shown, owners, session), [])
    // The check catches results placed by position (the first result written to the first call).
    const byPosition = shown.map((x) => x.role === 'result' && pair.includes(x.toolCall) ? { ...x, event: x.toolCall === pair[1] ? a : b } : x)
    assert.deepEqual(misplaced(byPosition, owners, session).sort(), [`result ${pair[0]} at ${b}`, `result ${pair[1]} at ${a}`].sort())
  })
})
