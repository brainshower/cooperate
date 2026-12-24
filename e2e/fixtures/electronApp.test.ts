// Phase 20 (CoOperate Rename), REQ-024 criterion 6 / INV-06.
// Test Plan: cooperate-rename §4.4.1
//
// T-U-20.1.51: every e2e launch gets its own home folder and the run's own
// runtime root, and the real ones never reach the app's environment.
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, vi, test } from 'vitest'

const f = vi.hoisted(() => ({ launch: vi.fn() }))
vi.mock('./telemetry', () => ({ startTelemetry: vi.fn() }))
vi.mock('esbuild', () => ({ buildSync: vi.fn() }))
vi.mock('playwright', () => ({ _electron: { launch: f.launch } }))
vi.mock('@playwright/test', () => ({
  expect: { poll: () => ({ toBe: async () => {} }) },
  test: { info: () => { throw new Error('outside a Playwright test') } },
}))
import { launchApp } from './electron-app'

// The first window, its built-in runtime already connected.
const connectedPage = { waitForLoadState: async () => {}, evaluate: async () => 'connected' }

// A stand-in for the real home: the launcher must never pass it on.
let realHome: string
// Vitest workers never emit 'exit', so remove the launcher's folders here.
const created = new Set<string>()

beforeAll(() => { realHome = mkdtempSync(path.join(tmpdir(), 'real-home-')) })

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

afterAll(() => { for (const folder of [realHome, ...created]) rmSync(folder, { recursive: true, force: true }) })

function stubRealHome(): void {
  vi.stubEnv('HOME', realHome)
  vi.stubEnv('ZDOTDIR', realHome)
  vi.stubEnv('XDG_CONFIG_HOME', path.join(realHome, '.config'))
  vi.stubEnv('COOPERATE_EXTENSIONS_ROOT', path.join(realHome, '.cooperate', 'extensions'))
  vi.stubEnv('COOPERATE_MCP_CONFIG', path.join(realHome, '.cooperate', 'agent', 'mcp.json'))
  vi.stubEnv('CATE_E2E_RUNTIME_TARBALL', '/fake/runtime.tgz')
}

async function launchedEnv(opts: Parameters<typeof launchApp>[0] = {}): Promise<Record<string, string>> {
  f.launch.mockResolvedValueOnce({
    evaluate: vi.fn(async () => {}),
    firstWindow: async () => connectedPage,
  })
  await launchApp(opts)
  const env: Record<string, string> = f.launch.mock.calls.at(-1)![0].env
  if (!opts.homeDir) created.add(env.HOME)
  created.add(env.CATE_E2E_RUNTIME_ROOT)
  return env
}

const insideRealHome = (value: string) => path.resolve(value).startsWith(realHome)

test('T-U-20.1.51 each launch gets its own existing home folder, never the real one', async () => {
  stubRealHome()
  const first = await launchedEnv()
  const second = await launchedEnv()
  for (const env of [first, second]) {
    expect(env.HOME).toBeTruthy()
    expect(insideRealHome(env.HOME)).toBe(false)
    expect(existsSync(env.HOME)).toBe(true)
  }
  expect(second.HOME).not.toBe(first.HOME)
})

test('T-U-20.1.51 the runtime root is a temporary folder of this run, outside the real home', async () => {
  stubRealHome()
  const first = await launchedEnv()
  const second = await launchedEnv()
  expect(first.CATE_E2E_RUNTIME_ROOT).toBeTruthy()
  expect(insideRealHome(first.CATE_E2E_RUNTIME_ROOT)).toBe(false)
  expect(existsSync(first.CATE_E2E_RUNTIME_ROOT)).toBe(true)
  expect(second.CATE_E2E_RUNTIME_ROOT).toBe(first.CATE_E2E_RUNTIME_ROOT)
})

test('T-U-20.1.51 no variable in the child env points into the real home', async () => {
  stubRealHome()
  const env = await launchedEnv()
  const leaks = Object.entries(env).filter(([, value]) => typeof value === 'string' && value.includes(realHome))
  expect(leaks).toStrictEqual([])
})

test('T-U-20.1.51 a spec cannot hand the real home back through opts.env', async () => {
  stubRealHome()
  const env = await launchedEnv({ env: { HOME: realHome, CATE_E2E_RUNTIME_ROOT: path.join(realHome, '.cooperate', 'runtime') } })
  expect(insideRealHome(env.HOME)).toBe(false)
  expect(insideRealHome(env.CATE_E2E_RUNTIME_ROOT)).toBe(false)
})

test('T-U-20.1.51 a relaunch with the same userDataDir gets the same home; another profile does not', async () => {
  stubRealHome()
  const profile = mkdtempSync(path.join(tmpdir(), 'profile-'))
  try {
    const first = await launchedEnv({ userDataDir: profile })
    const relaunch = await launchedEnv({ userDataDir: profile })
    const other = await launchedEnv({ userDataDir: `${profile}-other` })
    expect(relaunch.HOME).toBe(first.HOME)
    expect(other.HOME).not.toBe(first.HOME)
  } finally { rmSync(profile, { recursive: true, force: true }) }
})

test('T-U-20.1.51 an explicit homeDir is used as given', async () => {
  stubRealHome()
  const seeded = mkdtempSync(path.join(tmpdir(), 'seeded-home-'))
  try {
    expect((await launchedEnv({ homeDir: seeded })).HOME).toBe(seeded)
  } finally { rmSync(seeded, { recursive: true, force: true }) }
})

test('T-U-20.1.51 the home folder is passed as its real path, so the app and its shells see the same folder as HOME', async () => {
  stubRealHome()
  const env = await launchedEnv()
  expect(env.HOME).toBe(realpathSync(env.HOME))
  expect(env.CATE_E2E_RUNTIME_ROOT).toBe(realpathSync(env.CATE_E2E_RUNTIME_ROOT))
})

test('T-U-20.1.51 every launch of a Playwright run uses the run\'s one runtime root from the global setup', async () => {
  stubRealHome()
  const runRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'run-runtime-')))
  created.add(runRoot)
  vi.stubEnv('CATE_E2E_RUN_RUNTIME_ROOT', runRoot)
  vi.resetModules()
  const { launchApp: freshLaunch } = await import('./electron-app')
  f.launch.mockResolvedValueOnce({ evaluate: vi.fn(async () => {}), firstWindow: async () => connectedPage })
  await freshLaunch({})
  const env: Record<string, string> = f.launch.mock.calls.at(-1)![0].env
  created.add(env.HOME)
  expect(env.CATE_E2E_RUNTIME_ROOT).toBe(runRoot)
})
