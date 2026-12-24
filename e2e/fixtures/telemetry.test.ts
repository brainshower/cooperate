import { afterEach, expect, vi, test } from 'vitest'
import { startTelemetry } from './telemetry'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
const dirs: string[] = []
afterEach(() => { vi.useRealTimers(); dirs.forEach(d => rmSync(d, { recursive: true, force: true })) })
function fixture(fail = false) {
  const session = { send: vi.fn(async (method: string) => method === 'Runtime.getHeapUsage' ? { usedSize: 100, totalSize: 200 } : { documents: 1, nodes: 4, jsEventListeners: 2 }), detach: vi.fn(async () => {}) }
  const attach = vi.fn(async () => { if (fail) throw new Error('broken CDP'); return session })
  const page = { isClosed: () => false, url: () => 'file:///app', context: () => ({ newCDPSession: attach }), evaluate: vi.fn(async () => ({ nodes: 1, panelsByType: { canvas: 1 } })) }
  const pages = [page]
  const app = { on: vi.fn(), off: vi.fn(), windows: () => pages, process: () => ({ pid: 1 }), evaluate: vi.fn(async () => ({ electron: [], windows: [], electronVersion: '41', displays: [] })) }
  const out = mkdtempSync(path.join(tmpdir(), 'telemetry-unit-')); dirs.push(out)
  return { app, pages, page, session, attach, out }
}
test('disabled means no collector calls, files, CDP sessions, or timers', async () => {
  vi.useFakeTimers(); const f = fixture()
  await expect(startTelemetry(f.app as any, { enabled: false, out: f.out })).resolves.toBeUndefined()
  expect(f.app.evaluate).not.toHaveBeenCalled(); expect(f.attach).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
})
test('samples new pages, closes sessions, finalizes once and clears timers', async () => {
  vi.useFakeTimers(); const f = fixture()
  const c = await startTelemetry(f.app as any, { enabled: true, out: f.out, metadata: {}, processTable: async () => [] })
  f.pages.push({ ...f.page }); await c!.sample('manual')
  expect(f.attach).toHaveBeenCalledTimes(2)
  await c!.stop(); await c!.stop()
  expect(f.session.detach).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
  const a = JSON.parse(readFileSync(c!.file, 'utf8'))
  expect(a.complete).toBe(true); expect(a.samples.at(-1).pages).toHaveLength(2)
})
test('broken CDP cannot fail collection and warns only once', async () => {
  const f = fixture(true), warn = vi.fn()
  const c = await startTelemetry(f.app as any, { enabled: true, out: f.out, metadata: {}, processTable: async () => [], warn })
  await c!.sample('manual'); await c!.stop()
  expect(warn).toHaveBeenCalledTimes(1)
  expect(JSON.parse(readFileSync(c!.file, 'utf8')).samples[0].pages[0].heap).toBeNull()
})
test('removes closed-page sessions and records writer failures without rejecting', async () => {
  const f = fixture(), warn = vi.fn()
  const c = await startTelemetry(f.app as any, { enabled: true, out: '/dev/null/cannot-create', metadata: {}, processTable: async () => [], warn })
  f.page.isClosed = () => true
  f.pages.length = 0
  await c!.sample(); await c!.stop()
  expect(f.session.detach).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledTimes(1)
})
test('bounds a failed source and clears deadline timers', async () => {
  vi.useFakeTimers(); const f = fixture(), warn = vi.fn()
  const pending = startTelemetry(f.app as any, { enabled: true, out: f.out, metadata: {}, processTable: () => new Promise(() => {}), warn })
  await vi.advanceTimersByTimeAsync(1100)
  const c = await pending
  const stopping = c!.stop()
  await vi.advanceTimersByTimeAsync(1100); await stopping
  expect(warn).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
