// Run after the first qualifying workbook mutation report. Each invocation starts
// a new clean series and keeps its individual logs, seeds and measured outcomes.
import { createHash, randomInt } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { checkSurvivors } from './mutation/checkSurvivors.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const parent = join(root, 'reports/engines/spreadsheet-stability')
mkdirSync(parent, { recursive: true })
const folder = mkdtempSync(join(parent, 'series-'))
const json = file => JSON.parse(readFileSync(join(root, file), 'utf8'))
const report = { started: new Date().toISOString(), inputs: '', runs: [], status: 'running' }
function save() {
  writeFileSync(join(folder, 'series.json'), JSON.stringify(report, null, 2) + '\n')
}
function inputs() {
  const paths = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--',
    'package.json', 'package-lock.json', 'src/main/sources', 'src/main/actions', 'src/shared',
    'src/native', 'scripts/buildSourceFile.mjs', 'scripts/test-engines.mjs', 'scripts/verify-spreadsheet-stability.mjs',
    'config/vitest.engines.config.ts', 'scripts/mutation/spreadsheet*', 'scripts/mutation/equivalent-mutants/spreadsheet.json',
  ], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const hash = createHash('sha256')
  for (const path of paths.sort()) hash.update(path + '\0').update(createHash('sha256').update(readFileSync(join(root, path))).digest())
  return hash.digest('hex')
}
function mutation(name) {
  const bytes = readFileSync(join(root, 'reports/mutation/spreadsheet.json'))
  const result = JSON.parse(bytes)
  const population = createHash('sha256')
  checkSurvivors(json('scripts/mutation/equivalent-mutants/spreadsheet.json'), result)
  const counts = { Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0 }
  for (const path of Object.keys(result.files).sort()) {
    const file = result.files[path]
    if (readFileSync(join(root, path), 'utf8') !== file.source) throw Error('Stale mutation source: ' + path)
    population.update(path + '\0')
    const identities = []
    for (const mutant of file.mutants) {
      if (!Object.hasOwn(counts, mutant.status)) throw Error('Unverified mutation status: ' + mutant.status)
      counts[mutant.status]++
      const { start, end } = mutant.location
      identities.push(JSON.stringify([start.line, start.column, end.line, end.column, mutant.mutatorName, mutant.replacement]))
    }
    population.update(JSON.stringify(identities.sort()))
  }
  const fingerprint = population.digest('hex')
  if (report.qualifying && fingerprint !== report.qualifying.population) throw Error('Mutation population changed in ' + name)
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  const score = 100 * (counts.Killed + counts.Timeout) / total
  if (!(score >= 95)) throw Error('Spreadsheet mutation score is below 95%')
  writeFileSync(join(folder, name + '.json.gz'), gzipSync(bytes))
  return { counts, total, score, population: fingerprint }
}
function run(name, command, args, inspect, seed, env = {}) {
  if (inputs() !== report.inputs) throw Error('Verification inputs changed before ' + name)
  const log = openSync(join(folder, name + '.log'), 'wx')
  const started = Date.now()
  try {
    const result = spawnSync(command, args, { cwd: root, stdio: ['ignore', log, log],
      env: { ...process.env, ...env, ...(seed !== undefined && { COOPERATE_SPREADSHEET_STRESS_SEED: String(seed) }) } })
    if (result.error || result.status !== 0) throw result.error ?? Error(name + ' failed. See its log.')
    if (inputs() !== report.inputs) throw Error('Verification inputs changed during ' + name)
    report.runs.push({ name, seed, seconds: (Date.now() - started) / 1000, ...inspect(name) })
    save()
  } finally { closeSync(log) }
}
try {
  report.inputs = inputs()
  report.qualifying = mutation('qualifying')
  save()
  for (let i = 1; i <= 3; i++) {
    run('mutation-' + i, join(root, 'node_modules/.bin/stryker'),
      ['run', 'scripts/mutation/spreadsheet.conf.json', '--force'], mutation)
  }
  const seeds = new Set()
  while (seeds.size < 12) seeds.add(randomInt(0x80000000))
  // The seed reaches only the seeded sequences: the rest of the corpus, the collections and the
  // variants give the same result on every run, so each seed runs the sequences alone.
  for (const seed of seeds) {
    run('stress-' + seed, process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'config/vitest.engines.config.ts',
      '--maxWorkers=1', 'src/main/sources/engines/stress/spreadsheet.stress.test.ts', '-t', 'T-S-007'], () => {
      const sheet = json('reports/engines/spreadsheet-seeded.json')
      const randomized = sheet.files.find(file => file.name === 'random-sequences')
      if (sheet.files.length !== 1 || randomized?.steps !== 2400 || randomized.seed !== seed) throw Error('Randomized sequence count or replay seed mismatch')
      if (sheet.failed || sheet.damaged || sheet.timedOut || sheet.percentWorking !== 100) throw Error('Seeded spreadsheet sequences failed')
      return { spreadsheet: sheet }
    }, seed, { COOPERATE_STRESS_SEEDED_ONLY: '1' })
  }
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = String(error)
  throw error
} finally {
  report.finished = new Date().toISOString()
  save()
  process.stdout.write(join(folder, 'series.json') + '\n')
}
