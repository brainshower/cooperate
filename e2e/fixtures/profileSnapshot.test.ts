import { afterEach, expect, vi, test } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { snapshot } from './profileSnapshot'
const dirs: string[] = []
afterEach(() => { vi.useRealTimers(); dirs.forEach(d => rmSync(d, { recursive: true, force: true })) })
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'profile-snapshot-test-')); dirs.push(dir)
  const session = Object.assign(new EventEmitter(), { send: vi.fn<() => Promise<void>>(), detach: vi.fn(async () => {}) })
  return { session, file: path.join(dir, 'first.heapsnapshot') }
}
test('removes its chunk listener and detaches on deadline even if CDP never settles', async () => {
  vi.useFakeTimers(); const { session, file } = fixture()
  session.send.mockReturnValue(new Promise(() => {}))
  const result = snapshot(session as any, file, {}, 100).catch(error => error)
  session.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: 'partial' })
  await vi.advanceTimersByTimeAsync(101)
  await expect(result).resolves.toBeInstanceOf(Error)
  expect(session.listenerCount('HeapProfiler.addHeapSnapshotChunk')).toBe(0)
  expect(session.detach).toHaveBeenCalledExactlyOnceWith()
  session.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: 'unrelated later snapshot' })
  expect(readFileSync(file, 'utf8')).toBe('partial')
  expect(existsSync(`${file}.env.json`)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
test('writes chunks and environment, removing listener without detaching on success', async () => {
  const { session, file } = fixture()
  session.send.mockImplementation(async () => { session.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: '{"snapshot":1}' }) })
  await expect(snapshot(session as any, file, { machineTag: 'test' }, 100)).resolves.toBe(file)
  expect(readFileSync(file, 'utf8')).toBe('{"snapshot":1}')
  expect(JSON.parse(readFileSync(`${file}.env.json`, 'utf8')).env.machineTag).toBe('test')
  expect(session.listenerCount('HeapProfiler.addHeapSnapshotChunk')).toBe(0)
  expect(session.detach).not.toHaveBeenCalled()
})
