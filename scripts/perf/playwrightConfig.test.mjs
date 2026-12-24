import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

afterEach(() => vi.unstubAllEnvs())
const PERF = ['perf-stress', 'worktree-territory-perf', 'canvas-gestures-perf', 'perf-loop']
const ignoresPerf = (config) => PERF.every(name => config.testIgnore.some(pattern => String(pattern).includes(`${name}.spec.ts`)))

it('T-U-024 excludes all four perf specs by default and under E2E_SKIP_PERF=1', async () => {
  vi.stubEnv('E2E_INCLUDE_PERF', '')
  vi.stubEnv('E2E_SKIP_PERF', '')
  vi.resetModules()
  expect(ignoresPerf((await import('../../playwright.config.ts')).default)).toBe(true)
  vi.stubEnv('E2E_SKIP_PERF', '1')
  vi.resetModules()
  expect(ignoresPerf((await import('../../playwright.config.ts')).default)).toBe(true)
  // The explicit exclude wins over the include.
  vi.stubEnv('E2E_INCLUDE_PERF', '1')
  vi.resetModules()
  expect(ignoresPerf((await import('../../playwright.config.ts')).default)).toBe(true)
})
it('E2E_INCLUDE_PERF=1 includes the perf specs', async () => {
  vi.stubEnv('E2E_INCLUDE_PERF', '1')
  vi.stubEnv('E2E_SKIP_PERF', '')
  vi.stubEnv('E2E_INCLUDE_PROFILE', '')
  vi.resetModules()
  const { default: config } = await import('../../playwright.config.ts')
  expect(PERF.some(name => config.testIgnore.some(pattern => String(pattern).includes(name)))).toBe(false)
  // d6207fbd: fixture unit tests and the separate profile lane stay ignored.
  // The engine lane's specs stay out of every normal run, perf included (REQ-058 criterion 6).
  const engineLane = config.testIgnore.filter(pattern => !['**/fixtures/**/*.test.ts', '**/perf-leak-*.spec.ts', '**/perf-profile-*.spec.ts'].includes(pattern))
  expect(config.testIgnore.slice(0, 3)).toStrictEqual(['**/fixtures/**/*.test.ts', '**/perf-leak-*.spec.ts', '**/perf-profile-*.spec.ts'])
  expect(engineLane).toHaveLength(9)
  expect(engineLane.every(pattern => /^\*\*\/(extension|source)-[a-z-]+\.spec\.ts$/.test(pattern))).toBe(true)
})
it('T-U-021 keeps the statistics module free of package imports', () => {
  const source = readFileSync(new URL('./perfStats.mjs', import.meta.url), 'utf8')
  expect(source).not.toMatch(/\bimport\s*(?:\(|["'{*]|[\w]+\s+from)/)
})
