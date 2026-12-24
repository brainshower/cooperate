import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runCorpus } from './shared.corpus'

let root: string
const source = 'src/main/sources'
const stress = source + '/engines/stress'
function write(path: string, body: string) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, body)
}
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'engine-runner-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('T-S-008 selects one or all suites and remembers only successful results for the current inputs', () => {
  // `npm test` leaves out the stress corpus and the engine unit suites.
  const ordinary = spawnSync(process.execPath, [
    'node_modules/vitest/vitest.mjs', 'list', '--filesOnly', '--passWithNoTests', 'src/main/sources/engines/', 'src/main/actions/runner',
  ], { encoding: 'utf8' })
  expect(ordinary.status, ordinary.stderr).toBe(0)
  expect(ordinary.stdout).not.toMatch(/\.stress\.test\.ts|engines\/csv\/|actions\/runner/)
  write('scripts/test-engines.mjs', '')
  copyFileSync(resolve('scripts/test-engines.mjs'), join(root, 'scripts/test-engines.mjs'))
  copyFileSync(resolve('scripts/engineTests.mjs'), join(root, 'scripts/engineTests.mjs'))
  write('package-lock.json', JSON.stringify({ packages: {} }))
  // The subprocess records the exact suite paths it was given; a simulated
  // regression proves that a previous pass never hides a subsequent failure.
  write('node_modules/vitest/vitest.mjs', [
    "import fs from 'node:fs'", "import path from 'node:path'",
    "fs.appendFileSync('runs', process.argv.slice(2).filter(s => s.includes('.test.')).map(s => path.basename(s)).join(',') + '\\n')",
    "if (fs.existsSync('regression')) process.exitCode = 1",
  ].join('\n'))
  write(stress + '/csv.stress.test.ts', '')
  write(stress + '/spreadsheet.stress.test.ts', '')
  write(source + '/engines/csv/encoding.ts', 'v1')
  write(source + '/engines/csv/encoding.test.ts', 'v1')
  const invoke = (...args: string[]) => spawnSync(process.execPath, ['scripts/test-engines.mjs', ...args], { cwd: root }).status
  const runs = () => readFileSync(join(root, 'runs'), 'utf8').trim().split('\n')
  // An engine's unit suites run first, then its stress files.
  expect(invoke('csv')).toBe(0)
  expect(runs()).toEqual(['encoding.test.ts', 'csv.stress.test.ts'])
  expect(invoke('--if-changed')).toBe(0)
  expect(runs()).toEqual(['encoding.test.ts', 'csv.stress.test.ts', 'spreadsheet.stress.test.ts'])
  write(source + '/engines/csv/encoding.ts', 'v2')
  expect(invoke('--if-changed')).toBe(0)
  expect(runs().slice(3)).toEqual(['encoding.test.ts', 'csv.stress.test.ts'])
  write(source + '/engines/discovery.ts', 'shared format discovery changed')
  expect(invoke('--if-changed')).toBe(0)
  expect(runs().slice(5).sort()).toEqual(['csv.stress.test.ts', 'encoding.test.ts', 'spreadsheet.stress.test.ts'])
  expect(invoke('--if-changed')).toBe(0)
  expect(runs()).toHaveLength(8)
  // A changed unit suite alone reruns its engine.
  write(source + '/engines/csv/encoding.test.ts', 'v2')
  expect(invoke('--if-changed')).toBe(0)
  expect(runs().slice(8)).toEqual(['encoding.test.ts', 'csv.stress.test.ts'])
  const changedSeed = spawnSync(process.execPath, ['scripts/test-engines.mjs', '--if-changed'], {
    cwd: root, env: { ...process.env, COOPERATE_SPREADSHEET_STRESS_SEED: '17' },
  })
  expect(changedSeed.status).toBe(0)
  expect(runs().slice(10)).toEqual(['spreadsheet.stress.test.ts'])
  write('regression', '')
  expect(invoke('csv')).toBe(1)
  expect(existsSync(join(root, 'reports/engines/csv.passed.json'))).toBe(false)
  expect(invoke('typo')).toBe(1)
})

it('T-S-008 keeps the public collections and variants to the gate command, with a pass record of its own', () => {
  write('scripts/engineTests.mjs', '')
  copyFileSync(resolve('scripts/engineTests.mjs'), join(root, 'scripts/engineTests.mjs'))
  copyFileSync(resolve('scripts/test-engines.mjs'), join(root, 'scripts/test-engines.mjs'))
  write('package-lock.json', JSON.stringify({ packages: {} }))
  write('node_modules/vitest/vitest.mjs', [
    "import fs from 'node:fs'", "import path from 'node:path'",
    "fs.appendFileSync('runs', process.argv.slice(2).filter(s => s.includes('.test.')).map(s => path.basename(s)).join(',') + ' ' + (process.env.COOPERATE_GATE_RUN ? 'gate' : '-') + '\\n')",
  ].join('\n'))
  for (const suite of ['spreadsheet', 'spreadsheet.collections', 'spreadsheet.variants', 'csv']) write(stress + '/' + suite + '.stress.test.ts', '')
  const invoke = (...args: string[]) => spawnSync(process.execPath, ['scripts/test-engines.mjs', ...args], { cwd: root }).status
  const runs = () => readFileSync(join(root, 'runs'), 'utf8').trim().split('\n')
  expect(invoke('spreadsheet')).toBe(0)
  expect(runs()).toEqual(['spreadsheet.stress.test.ts -'])
  // The gate runs its suites one at a time, the collections first, under one gate run.
  expect(invoke('--gate')).toBe(0)
  expect(runs().slice(1)).toEqual(['spreadsheet.collections.stress.test.ts gate', 'spreadsheet.variants.stress.test.ts gate'])
  expect(existsSync(join(root, 'reports/engines/spreadsheet.gate.passed.json'))).toBe(true)
  // Each command keeps its own record: an everyday pass never stands in for the gate.
  rmSync(join(root, 'reports/engines/spreadsheet.gate.passed.json'))
  expect(invoke('--if-changed', 'spreadsheet')).toBe(0)
  expect(invoke('--gate', '--if-changed')).toBe(0)
  expect(runs().slice(3)).toEqual(['spreadsheet.collections.stress.test.ts gate', 'spreadsheet.variants.stress.test.ts gate'])
  expect(invoke('--gate', '--if-changed')).toBe(0)
  expect(runs()).toHaveLength(5)
  expect(invoke('--gate', 'csv')).toBe(1)
})

it('T-S-009 records missing downloads, license errors and timeouts and still runs the other files', async () => {
  const fixture = { license: 'MIT', producer: 'test harness', exercises: ['recovery'], generated: 'test' }
  write(stress + '/fake.worker.ts', [
    "import { readFileSync } from 'node:fs'",
    "const { entry } = JSON.parse(readFileSync(0, 'utf8'))",
    "if (entry.name === 'hang') for (;;) {}",
    "process.stdout.write(JSON.stringify({status:'working'}))",
  ].join('\n'))
  write(stress + '/corpus/fake/corpus.json', JSON.stringify([
    { ...fixture, name: 'offline', remote: { url: 'http://127.0.0.1:1/absent', sha256: '0'.repeat(64) } },
    { ...fixture, name: 'missing-license', license: '' },
    { ...fixture, name: 'hang', timeoutMs: 150 },
    { ...fixture, name: 'available' },
  ]))
  const report = await runCorpus('fake', root)
  expect(report.failed).toBe(2)
  expect(report.refused).toBe(1)
  expect(report.timedOut).toBe(1)
  expect(report.working).toBe(1)
  expect(report.files[0]).toMatchObject({ status: 'failed', reason: expect.stringMatching(/^download: /) })
  expect(report.files[1].reason).toContain('provenance')
  expect(report.files[2].reason).toMatch(/wall-time/)
})
