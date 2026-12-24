import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { engineTests } from './engineTests.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sources = join(root, 'src/main/sources')
const engines = join(sources, 'engines')
const stress = join(engines, 'stress')
const reports = join(root, 'reports/engines')
const options = process.argv.slice(2)
const changedOnly = options.includes('--if-changed')
// The gate-only suites (`npm run test:engines:gate`): the pinned public collections and the
// generated variants, run at a phase gate and after an engine library upgrade, never every day.
const gate = options.includes('--gate')
const requested = options.filter(arg => arg !== '--if-changed' && arg !== '--gate')
const suites = readdirSync(stress).filter(f => f.endsWith('.stress.test.ts'))
const group = { runner: 'core', ods: 'spreadsheet', 'spreadsheet.harness': 'spreadsheet' }
const gateGroup = { 'spreadsheet.collections': 'spreadsheet', 'spreadsheet.variants': 'spreadsheet' }
const byEngine = new Map(), gateByEngine = new Map()
for (const file of suites) {
  const suite = file.replace('.stress.test.ts', '')
  const [map, name] = gateGroup[suite] ? [gateByEngine, gateGroup[suite]] : [byEngine, group[suite] ?? suite]
  const files = map.get(name) ?? []
  files.push(file)
  map.set(name, files)
}
// Each engine's unit suites, from the list `npm test` leaves out.
const unitsByEngine = new Map(Object.entries(engineTests).map(([name, patterns]) => [name, [...new Set(patterns.flatMap(pattern => globSync(pattern, { cwd: root })))].sort()]))
for (const name of unitsByEngine.keys()) if (!byEngine.has(name)) byEngine.set(name, [])
const available = gate ? [...gateByEngine.keys()] : [...byEngine.keys()]
const selected = requested.length ? [...new Set(requested)] : available
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages
const folders = { 'records-file': 'recordsFile', 'markdown-folder': 'markdownFolder' }
const libraries = { core: ['papaparse', 'xlsx', 'xlsx-populate', 'jszip', 'exceljs', 'yaml', 'esbuild'], csv: ['papaparse'], spreadsheet: ['xlsx', 'xlsx-populate', 'jszip', 'exceljs'], 'records-file': ['jsonc-parser', 'yaml', 'decimal.js', 'json5', 'js-yaml'], 'markdown-folder': ['yaml', 'smol-toml', 'js-yaml'] }

function fingerprint(engine) {
  const hash = createHash('sha256')
  if (gate) hash.update('gate\0')
  if (engine === 'spreadsheet') hash.update('seed=' + (process.env.COOPERATE_SPREADSHEET_STRESS_SEED ?? '20261125') + '\0')
  function add(file) {
    if (!existsSync(file)) return
    hash.update(relative(root, file)).update('\0').update(readFileSync(file)).update('\0')
  }
  function tree(directory, skip) {
    if (existsSync(directory)) for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(directory, entry.name)
      if (file === skip) continue
      if (entry.isDirectory()) tree(file)
      else add(file)
    }
  }
  for (const entry of readdirSync(sources, { withFileTypes: true })) if (entry.isFile()) add(join(sources, entry.name))
  tree(join(root, 'src/main/actions'))
  add(join(engines, 'rules.ts'))
  if (engine !== 'core') add(join(engines, 'fieldMatrix.mjs'))
  add(join(root, 'src/shared/actionSchema.ts'))
  add(join(root, 'src/shared/choices.ts'))
  if (engine === 'csv' || engine === 'spreadsheet') add(join(engines, 'discovery.ts'))
  if (engine === 'records-file') add(join(engines, 'csv/values.ts'))
  if (engine === 'records-file' || engine === 'markdown-folder') add(join(engines, 'recordDiscovery.ts'))
  tree(join(engines, folders[engine] ?? engine))
  if (['records-file', 'markdown-folder', 'records'].includes(engine)) add(join(stress, 'recordSequences.ts'))
  if (engine === 'spreadsheet') tree(join(engines, 'ods'))
  if (engine === 'records') tree(join(root, 'src/main/extensionData'))
  // The runner's own suites cross every engine, compare against the original kit
  // examples and check the mutation registers.
  if (engine === 'core') {
    tree(engines, stress)
    // The write worker's suite runs it with its test faults.
    add(join(root, 'src/test/sourceWriteWorkerFaults.ts'))
    tree(join(root, 'scripts/mutation'))
    tree(join(root, 'src/test/fixtures/connector-reference'))
  }
  for (const file of unitsByEngine.get(engine) ?? []) add(join(root, file))
  const corpora = engine === 'spreadsheet' ? ['spreadsheet', 'ods'] : [engine]
  for (const name of corpora) {
    const dir = join(stress, 'corpus', name)
    tree(dir)
    const manifest = join(dir, 'corpus.json')
    if (existsSync(manifest)) {
      for (const entry of JSON.parse(readFileSync(manifest, 'utf8'))) if (entry.file) {
        const file = join(dir, entry.file)
        if (statSync(file).isDirectory()) tree(file)
        else add(file)
      }
    }
  }
  const suiteNames = [...byEngine.get(engine), ...gateByEngine.get(engine) ?? []].map(f => f.split('.')[0])
  for (const entry of readdirSync(stress).filter(f => suiteNames.includes(f.split('.')[0]) || f.startsWith('shared.') || ['propose.ts', 'knownBugs.ts'].includes(f)).sort()) add(join(stress, entry))
  add(join(root, 'src/native/source-file.m'))
  add(join(root, 'scripts/buildSourceFile.mjs'))
  add(join(root, 'scripts/test-engines.mjs'))
  add(join(root, 'scripts/engineTests.mjs'))
  add(join(root, 'config/vitest.engines.config.ts'))
  add(join(root, 'vitest.config.ts'))
  // Include transitive lock entries as well. Hoisting may place the selected
  // library's private copy under one of its ancestors.
  const seen = new Set()
  function dependency(name, parent = '') {
    let ancestor = parent
    let key
    while (true) {
      key = ancestor ? ancestor + '/node_modules/' + name : 'node_modules/' + name
      if (lock[key] || !ancestor) break
      const i = ancestor.lastIndexOf('/node_modules/')
      ancestor = i < 0 ? '' : ancestor.slice(0, i)
    }
    if (seen.has(key) || !lock[key]) return
    seen.add(key)
    hash.update(key).update(lock[key].integrity ?? lock[key].version)
    for (const sub of Object.keys(lock[key].dependencies ?? {}).sort()) dependency(sub, key)
  }
  for (const name of ['write-file-atomic', ...(libraries[engine] ?? [])]) dependency(name)
  return hash.digest('hex')
}

if (!selected.length) throw new Error('No engine suites were found')
// One gate run's suites share this id: the variants vary only the collection files that its
// collections suite, run just before, found working (shared.corpus.ts).
const gateRun = gate ? randomUUID() : undefined
function vitest(files, workers) {
  if (!files.length) return 0
  const result = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'config/vitest.engines.config.ts', '--maxWorkers=' + workers, ...(workers === 1 ? ['--no-file-parallelism'] : []), ...files], {
    cwd: root, stdio: 'inherit', env: gateRun ? { ...process.env, COOPERATE_GATE_RUN: gateRun } : process.env,
  })
  if (result.error) throw result.error
  return result.status
}
mkdirSync(reports, { recursive: true })
for (const engine of selected) {
  if (!available.includes(engine)) throw new Error('No engine named ' + engine + '. Engines: ' + available.join(', '))
  const digest = fingerprint(engine)
  const stamp = join(reports, engine + (gate ? '.gate' : '') + '.passed.json')
  if (changedOnly && existsSync(stamp) && JSON.parse(readFileSync(stamp, 'utf8')).digest === digest) {
    process.stdout.write(engine + ' passed on these inputs.\n')
    continue
  }
  rmSync(stamp, { force: true })
  process.stdout.write('\n' + engine + (gate ? ': gate suites\n' : ': unit suites, then stress suites\n'))
  // Unit suites share workers; the heavy stress suites run one file at a time. The gate's run
  // one by one in name order: its collections before its variants, which use what they found.
  const units = gate ? 0 : vitest(unitsByEngine.get(engine) ?? [], 4)
  const stressFiles = (gate ? gateByEngine : byEngine).get(engine).map(file => join(stress, file)).sort()
  const stressRun = units !== 0 ? 1 : gate ? stressFiles.reduce((status, file) => status || vitest([file], 1), 0) : vitest(stressFiles, 1)
  if (units !== 0 || stressRun !== 0) { process.exitCode = 1; continue }
  writeFileSync(stamp, JSON.stringify({ digest, completed: new Date().toISOString() }) + '\n')
}
