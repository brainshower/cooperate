import { afterEach, expect, vi, test } from 'vitest'
const f = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(async () => {}), launch: vi.fn(), attach: vi.fn(), hook: 'beforeEach' }))
vi.mock('./telemetry', () => ({ startTelemetry: f.start }))
vi.mock('esbuild', () => ({ buildSync: vi.fn() }))
vi.mock('playwright', () => ({ _electron: { launch: f.launch } }))
vi.mock('@playwright/test', () => ({
  expect: { poll: () => ({ toBe: async () => {} }) },
  test: { info: () => ({ file: '/x.spec.ts', titlePath: ['suite', 'test'], _currentHookType: () => f.hook, attach: f.attach }) },
}))
import { launchApp, closeApp } from './electron-app'

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); f.hook = 'beforeEach' })

function app() {
  vi.stubEnv('CATE_E2E_RUNTIME_TARBALL', 'mock-runtime.tgz')
  const child = { exitCode: null as number | null, signalCode: null }
  const tracing = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) }
  const a = { evaluate: vi.fn(async () => {}), context: () => ({ tracing }), firstWindow: async () => ({ waitForLoadState: async () => {}, evaluate: async () => 'connected' }), process: () => child, close: vi.fn(async () => { child.exitCode = 0 }) }
  f.launch.mockResolvedValue(a); f.start.mockResolvedValue({ stop: f.stop }); return a
}
test('the real fixture disabled path never initializes a collector or changes launch flags', async () => {
  vi.stubEnv('CATE_E2E_TELEMETRY', ''); const a = app()
  await launchApp(); await closeApp(a as any)
  expect(f.start).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
  expect(f.launch.mock.calls[0][0].env).toMatchObject({ CATE_PERF: '0', CATE_PERF_VISIBLE: '0', CATE_E2E_CHROMIUM_ARGS: '[]' })
})
test('the real fixture labels beforeAll and stops before Electron closes', async () => {
  vi.stubEnv('CATE_E2E_TELEMETRY', '1'); f.hook = 'beforeAll'; const a = app()
  await launchApp(); await closeApp(a as any)
  expect(f.start.mock.calls[0][1]).toMatchObject({ testTitle: 'beforeAll', scope: 'beforeAll' })
  expect(f.stop.mock.invocationCallOrder[0]).toBeLessThan(a.close.mock.invocationCallOrder[0])
})

test('closes a partially launched Electron app and preserves the startup error', async () => {
  const started = app()
  const startupError = new Error('Synthetic first window failure')
  f.launch.mockResolvedValueOnce({
    ...started,
    firstWindow: vi.fn().mockRejectedValue(startupError),
  })

  await expect(launchApp()).rejects.toBe(startupError)
  expect(started.close).toHaveBeenCalledTimes(1)
})
