import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { buildSync } from 'esbuild'

export interface CorpusEntry {
  name: string
  producer: string
  exercises: string[]
  license: string
  file?: string
  generated?: string
  remote?: { url: string; sha256: string }
  refusal?: string[]
  timeoutMs?: number
  /** A public-collection file: the worker proposes its contract from its first list. */
  auto?: boolean
  /** A real engine bug this file shows. The case is expected to fail until the engine is fixed; the text says what goes wrong. */
  knownBug?: string
}

export interface CaseResult {
  status: 'working' | 'refused' | 'damaged' | 'failed' | 'skipped'
  reason?: string
  /** Where a case stopped: contract, read, compare, write, check or undo. */
  stage?: string
  timedOut?: boolean
  seed?: number
  steps?: number
  /** How long the case's read, its writes and their undo took, in milliseconds. */
  timings?: { readMs: number; writeMs: number; undoMs: number }
  /** For a variants run: what each generated variant of the file did. */
  variants?: Array<{ name: string; status: CaseResult['status']; stage?: string; reason?: string }>
}

async function retrieve(remote: NonNullable<CorpusEntry['remote']>, cache: string) {
  const file = join(cache, remote.sha256)
  const matches = (data: Buffer) => createHash('sha256').update(data).digest('hex') === remote.sha256
  if (existsSync(file) && matches(readFileSync(file))) return file
  const response = await fetch(remote.url, { signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!matches(bytes)) throw new Error('Downloaded bytes differ from the pinned digest')
  writeFileSync(file, bytes)
  return file
}

export interface CorpusOptions {
  /** Also run the pinned public collections in `collections.json` (REQ-058 criterion 1.2). */
  collections?: boolean
  /** The report's file name, in reports/engines (default: the engine's). */
  report?: string
  /** Run generated variants of every corpus and collection .xlsx that works (REQ-058 criterion 1.3). */
  variants?: boolean
}

export async function runCorpus(engine: string, root = process.cwd(), options: CorpusOptions = {}) {
  const here = resolve(root, 'src/main/sources/engines/stress')
  const corpus = join(here, 'corpus', engine)
  let entries: CorpusEntry[] = JSON.parse(readFileSync(join(corpus, 'corpus.json'), 'utf8'))
  if (options.collections) {
    // The collection files are .xlsx and .ods; the ODS engine takes the .ods ones.
    const shelf = JSON.parse(readFileSync(join(resolve(here, 'corpus/spreadsheet'), 'collections.json'), 'utf8')).entries as CorpusEntry[]
    entries = shelf.filter(e => /\.ods$/i.test(e.name) === (engine === 'ods')).map(e => ({ ...e, auto: true, timeoutMs: ((e as CorpusEntry & { bytes?: number }).bytes ?? 0) > 5_000_000 ? 300_000 : undefined }))
  }
  if (options.variants) {
    // Committed files that exist as files (not generated, not required refusals) and the collection's .xlsx files of up to a megabyte.
    const shelf = (JSON.parse(readFileSync(join(resolve(here, 'corpus/spreadsheet'), 'collections.json'), 'utf8')).entries as Array<CorpusEntry & { bytes?: number }>)
      .filter(e => /\.xlsx$/i.test(e.name) && (e.bytes ?? 0) <= 1_000_000)
      .map(e => ({ ...e, auto: true }))
    entries = [...entries.filter(e => e.file && !e.refusal && !e.generated && !/\.(xlsb|xlsm)$/i.test(e.name)), ...shelf].map(e => ({ ...e, timeoutMs: 600_000 })).filter(e => !process.env.COOPERATE_VARIANTS_ONLY || new RegExp(process.env.COOPERATE_VARIANTS_ONLY).test(e.name))
  }
  // In a gate run, the collections suite has just run each collection file through the same checks a
  // variant's base would: the variants vary the ones that worked there and skip the rest unopened.
  // Outside a gate run, or without that run's report, each file's base is checked here again.
  const gateRun = process.env.COOPERATE_GATE_RUN
  let collected: Map<string, CaseResult['status']> | undefined
  if (options.variants && gateRun) {
    const found = join(resolve(root, 'reports/engines'), 'spreadsheet-collections.json')
    const earlier = existsSync(found) ? JSON.parse(readFileSync(found, 'utf8')) as { run?: string; files: Array<{ name: string; status: CaseResult['status'] }> } : undefined
    if (earlier?.run === gateRun) collected = new Map(earlier.files.map(f => [f.name, f.status]))
  }
  // Only the seeded cases, whose result depends on the seed: what a stability series repeats
  // (scripts/verify-spreadsheet-stability.mjs). Reported apart, so the full run's report stays.
  const seededOnly = !!process.env.COOPERATE_STRESS_SEEDED_ONLY
  if (seededOnly) entries = entries.filter(e => e.generated === 'random')
  const cache = resolve(root, 'node_modules/.cache/source-corpus')
  mkdirSync(cache, { recursive: true })
  // Keep the bundled test worker under node_modules for dependency resolution.
  const bundleDir = mkdtempSync(join(cache, 'worker-'))
  const bundle = join(bundleDir, 'worker.cjs')
  const results: Array<CaseResult & { name: string; ms: number; accepted: boolean }> = []
  try {
    buildSync({ define: { __dirname: JSON.stringify(resolve('src/main/sources')) }, entryPoints: [join(here, engine + '.worker.ts')], outfile: bundle, bundle: true, packages: 'external', platform: 'node', format: 'cjs' })
    for (const entry of entries) {
      const start = performance.now()
      const earlier = entry.auto ? collected?.get(entry.name) : undefined
      if (earlier && earlier !== 'working') {
        results.push({ status: 'skipped', reason: 'the file itself does not work (' + earlier + ' in the collections run), so there is nothing to vary', stage: 'proposal', name: entry.name, ms: 0, accepted: false })
        continue
      }
      let result: CaseResult
      const scratch = mkdtempSync(join(tmpdir(), 'source-corpus-'))
      try {
        if (!entry.license?.trim() || !entry.producer?.trim() || !entry.exercises?.length) throw new Error('Missing corpus provenance or coverage')
        let fixture: string | undefined
        try { fixture = entry.remote ? await retrieve(entry.remote, cache) : entry.file ? join(corpus, entry.file) : undefined }
        catch (error) { throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { download: true }) }
        const output = await new Promise<string>((done, fail) => {
          const child = execFile(process.execPath, ['--max-old-space-size=8192', bundle], {
            encoding: 'utf8', timeout: entry.timeoutMs ?? 90_000, killSignal: 'SIGKILL',
          }, (error, stdout, stderr) => {
            if (error?.killed && error.signal === 'SIGKILL') done(JSON.stringify({
              status: 'refused', timedOut: true, reason: 'Reader exceeded its wall-time limit',
            }))
            else if (error) fail(new Error(String(error.signal ?? error) + ' ' + stderr.slice(-600)))
            else done(stdout)
          })
          child.stdin?.on('error', fail)
          child.stdin?.end(JSON.stringify({ entry, fixture, scratch, variants: options.variants, baseWorks: earlier === 'working' }))
        })
        result = JSON.parse(output.trim())
        if (!['working', 'refused', 'damaged', 'failed', 'skipped'].includes(result.status)) throw new Error('Invalid worker result')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // A file that can't be downloaded fails the run, which says so and carries on: the gate
        // needs the full corpus (REQ-058 failure modes).
        result = { status: 'failed', reason: (error as { download?: boolean }).download ? 'download: ' + message : message }
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
      const row = { ...result, name: entry.name, ms: Math.round(performance.now() - start), accepted: !entry.refusal && result.status !== 'skipped', knownBug: entry.knownBug }
      results.push(row)
      const timing = row.timings ? ` [read ${row.timings.readMs}ms, writes ${row.timings.writeMs}ms, undo ${row.timings.undoMs}ms]` : ''
      console.log(`${engine} ${entry.name}: ${row.status} (${row.ms}ms)${row.reason ? ' ' + row.reason : ''}${timing}`)
    }
  } finally {
    rmSync(bundleDir, { recursive: true, force: true })
  }
  const accepted = results.filter(r => r.accepted)
  const refusedBy: Record<string, number> = {}
  for (const r of results) if (r.status === 'refused' && !r.timedOut) { const key = (r.reason ?? '').split(':').slice(0, 2).join(':').slice(0, 100); refusedBy[key] = (refusedBy[key] ?? 0) + 1 }
  const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 5).map(r => ({ name: r.name, ms: r.ms }))
  const report = {
    engine, ...(gateRun && { run: gateRun }), skipped: results.filter(r => r.status === 'skipped').length, refusedBy, slowest, totalMs: results.reduce((n, r) => n + r.ms, 0), total: results.length, accepted: accepted.length, working: results.filter(r => r.status === 'working').length,
    refused: results.filter(r => r.status === 'refused').length, damaged: results.filter(r => r.status === 'damaged').length,
    timedOut: results.filter(r => r.timedOut).length,
    failed: results.filter(r => r.status === 'failed').length,
    percentWorking: accepted.length ? accepted.filter(r => r.status === 'working').length * 100 / accepted.length : 0,
    timings: Object.fromEntries(results.flatMap(r => r.timings ? [[r.name, r.timings]] : [])),
    files: results,
  }
  const dir = resolve(root, 'reports/engines')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, basename(options.report ?? engine) + (seededOnly ? '-seeded' : '') + '.json'), JSON.stringify(report, null, 2) + '\n')
  return report
}
