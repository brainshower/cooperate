import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getAppMetrics: vi.fn() }, BrowserWindow: { getAllWindows: () => [] } }))
import { app } from 'electron'
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
test('returns fresh timestamped cumulative CPU without waiting for the rolling monitor', async () => {
  vi.stubEnv('CATE_PERF', '1'); vi.resetModules()
  const { samplePerfCpu } = await import('./perfMonitor')
  vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(500)
  vi.mocked(app.getAppMetrics).mockReturnValueOnce([{ pid: 7, type: 'GPU', cpu: { cumulativeCPUUsage: 1.2 } }] as any)
    .mockReturnValueOnce([{ pid: 7, type: 'GPU', cpu: { cumulativeCPUUsage: 1.3 } }] as any)
  expect(samplePerfCpu()).toStrictEqual({ sampledAt: 100, procs: [{ pid: 7, type: 'GPU', seconds: 1.2 }] })
  expect(samplePerfCpu()).toStrictEqual({ sampledAt: 500, procs: [{ pid: 7, type: 'GPU', seconds: 1.3 }] })
})
test('does not query process metrics with perf disabled', async () => {
  vi.stubEnv('CATE_PERF', '0'); vi.resetModules()
  const { samplePerfCpu } = await import('./perfMonitor')
  vi.mocked(app.getAppMetrics).mockClear()
  expect(samplePerfCpu()).toBeNull()
  expect(app.getAppMetrics).not.toHaveBeenCalled()
})
