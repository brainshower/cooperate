// `npm run test:engines:timings [case…]`: times loading the workspace (which starts watching the
// item's source), opening the item, reading it again, a write and its undo
// on large made-up spreadsheets, CSV files and a Markdown folder (src/main/sources/engines/stress/
// everydayTimings.ts), the longest stretch the main thread was held in each, and the heap left. Each case sets
// up its workspace in one process and is measured in a fresh one, so opening is a cold start.
// Cases: xlsx-1000, xlsx-10000, xlsx-100000, csv-1000, csv-10000, csv-100000, markdown-10000
// (a prefix such as `xlsx` picks several, a full name only that case). Prints a table only; nothing is kept.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cases = ['xlsx-1000', 'xlsx-10000', 'xlsx-100000', 'csv-1000', 'csv-10000', 'csv-100000', 'markdown-10000']
const asked = process.argv.slice(2)
const chosen = asked.length ? cases.filter(name => asked.some(prefix => cases.includes(prefix) ? name === prefix : name.startsWith(prefix))) : cases
// Bundled under node_modules so the bundle's own imports resolve.
const bundleDir = mkdtempSync(join(root, 'node_modules/.cache/source-timings-'))
try {
  const outfile = join(bundleDir, 'timings.mjs')
  // The timings and the parse and write workers, built as the app builds them (beside them).
  const worker = join(bundleDir, 'sourceParseWorker.mjs'), writeWorker = join(bundleDir, 'sourceWriteWorker.mjs')
  for (const [entry, file] of [['src/main/sources/engines/stress/everydayTimings.ts', outfile], ['src/main/sources/sourceParseWorker.ts', worker],
    ['src/main/sources/sourceWriteWorker.ts', writeWorker]]) buildSync({
    entryPoints: [join(root, entry)], outfile: file, bundle: true, packages: 'external',
    platform: 'node', format: 'esm', target: 'node22', logLevel: 'error', define: { __dirname: JSON.stringify(join(root, 'src/main/sources')) },
    alias: { 'electron-log/main': join(root, 'src/test/electronLogStub.ts'), 'electron-log': join(root, 'src/test/electronLogStub.ts') },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  })
  console.log('case            load ms (held)      open ms (held)      read ms (held)      write ms (held)     undo ms (held)      heap MB')
  for (const name of chosen) {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'source-timings-')))
    try {
      for (const step of ['set-up', 'measure']) {
        const run = spawnSync(process.execPath, ['--max-old-space-size=8192', '--expose-gc', outfile, step, name, scratch], { cwd: root, stdio: 'inherit',
          env: { ...process.env, SOURCE_TIMINGS_WORKER: worker, SOURCE_TIMINGS_WRITE_WORKER: writeWorker } })
        if (run.status !== 0) { process.exitCode = 1; break }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
} finally {
  rmSync(bundleDir, { recursive: true, force: true })
}
