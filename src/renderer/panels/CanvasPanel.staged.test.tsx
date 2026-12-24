// @vitest-environment jsdom
// REQ-022 (UF-6): staged node mounting — newly visible nodes join six per frame;
// staging limits additions only (the correction to upstream's slice(0, limit)).
// Test Plan: ui-performance §4.5.7
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { useStagedVisibleNodeIds, NODE_MOUNT_BATCH, type NodesInView } from './useStagedVisibleNodeIds'
import { __resetLoadQueueForTest, trackLoad, QUIET_MS } from '../lib/loading/loadQueue'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
const frames: FrameRequestCallback[] = []
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); frames.length = 0; vi.unstubAllGlobals() })
const frame = () => { const pending = frames.splice(0); act(() => { for (const cb of pending) cb(16) }) }
const mounted = () => (host.firstElementChild?.getAttribute('data-ids') ?? '').split(',').filter(Boolean)
const EVERYTHING: NodesInView = { ids: () => new Set(ids(40).concat(ids(40, 'z'), ['chat', 'viewer', 'editor', 'new'])), subscribe: () => () => {} }
const Probe = ({ visible, inView }: { visible: string[]; inView: NodesInView }) => { const mountedIds = useStagedVisibleNodeIds(visible, inView); return <div data-ids={mountedIds.join(',')} /> }
const ids = (n: number, prefix = 'n') => Array.from({ length: n }, (_, i) => `${prefix}${i}`)
const render = (visible: string[], inView: NodesInView = EVERYTHING) => act(() => root.render(<Probe visible={visible} inView={inView} />))
/** A view that shows `shown`, and can change. */
const view = (shown: string[] | null) => { const listeners = new Set<() => void>(); let now = shown && new Set(shown); return { ids: () => now, subscribe: (on: () => void) => { listeners.add(on); return () => { listeners.delete(on) } }, show: (next: string[]) => act(() => { now = new Set(next); listeners.forEach(on => on()) }) } }
const wait = (ms = QUIET_MS) => act(() => vi.advanceTimersByTimeAsync(ms))

test('T-U-063 a cold open of n = 20 mounts min(6k, n) after frame k and everything within ceil(n/6) frames', () => {
  const all = ids(20)
  render(all)
  expect(mounted()).toStrictEqual(all.slice(0, NODE_MOUNT_BATCH))
  for (let k = 2; k <= Math.ceil(20 / NODE_MOUNT_BATCH); k++) { frame(); expect(mounted()).toStrictEqual(all.slice(0, Math.min(NODE_MOUNT_BATCH * k, 20))) }
  expect(mounted()).toStrictEqual(all)
  frame(); expect(mounted()).toStrictEqual(all)
})

test('T-U-064 a new visible node sorting before an already-mounted node never unmounts it', () => {
  const all = ids(8)
  render(all); frame(); expect(mounted()).toStrictEqual(all)
  // Seven new nodes are inserted at the front of the z-order: with slice(0, limit)
  // the tail of the mounted set would fall off. Staging must keep every mounted
  // node and add the newcomers over frames.
  const inserted = ids(7, 'z'); const next = [...inserted, ...all]
  render(next)
  for (const id of all) expect(mounted()).toContain(id)
  expect(mounted().filter(id => inserted.includes(id))).toHaveLength(NODE_MOUNT_BATCH)
  frame()
  // Mounted nodes keep their place; the newcomers follow in the order they were admitted.
  expect(mounted()).toStrictEqual([...all, ...inserted])
})

test('T-U-065 a node that is no longer visible is removed immediately', () => {
  const all = ids(4)
  render(all); expect(mounted()).toStrictEqual(all)
  render(all.filter(id => id !== 'n1'))
  expect(mounted()).toStrictEqual(['n0', 'n2', 'n3'])
})

test('T-U-066 at open the nodes in view mount first, whatever their place in the z-order; the others one at a time once nothing is loading', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); __resetLoadQueueForTest()
  const loadEnded = trackLoad()
  render(ids(20), view(['n17', 'n18']))
  expect(mounted()).toStrictEqual(['n17', 'n18'])
  frame(); await wait(5_000)
  expect(mounted()).toStrictEqual(['n17', 'n18'])
  loadEnded(); await wait()
  expect(mounted()).toStrictEqual(['n17', 'n18', 'n0'])
  const next = trackLoad()
  await wait(1_000); expect(mounted()).toHaveLength(3)
  next(); await wait()
  expect(mounted()).toStrictEqual(['n17', 'n18', 'n0', 'n1'])
  for (let i = 0; i < 20; i++) await wait()
  expect(mounted()).toHaveLength(20)
  vi.useRealTimers(); __resetLoadQueueForTest()
})

test('a waiting node that comes into view mounts at once, one made after the canvas opened does not wait, and one that leaves is forgotten', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); __resetLoadQueueForTest()
  const loadEnded = trackLoad()
  const camera = view(['n0'])
  render(['n0', 'n1', 'n2', 'n3'], camera); expect(mounted()).toStrictEqual(['n0'])
  camera.show(['n0', 'n2']); expect(mounted()).toStrictEqual(['n0', 'n2'])
  render(['n0', 'n1', 'n2', 'n3', 'made'], camera); expect(mounted()).toStrictEqual(['n0', 'n2', 'made'])
  render(['n0', 'n2', 'n3', 'made'], camera); render(['n0', 'n1', 'n2', 'n3', 'made'], camera)
  expect(mounted()).toStrictEqual(['n0', 'n2', 'made', 'n1'])
  loadEnded(); await wait(); expect(mounted()).toStrictEqual(['n0', 'n2', 'made', 'n1', 'n3'])
  vi.useRealTimers(); __resetLoadQueueForTest()
})

test('nothing mounts before the canvas knows its size; one that never gets a size mounts its nodes all the same', () => {
  let shown: ReadonlySet<string> | null = null
  const sizing: NodesInView = { ids: () => shown, subscribe: () => () => {} }
  render(ids(3), sizing); frame(); expect(mounted()).toStrictEqual([])
  shown = new Set(['n1']); frame(); expect(mounted()).toStrictEqual(['n1'])
  act(() => root.unmount()); root = createRoot(host)
  render(ids(3), view(null)); for (let i = 0; i < 40; i++) frame()
  expect(mounted()).toStrictEqual(['n0', 'n1', 'n2'])
})

test('T-U-061 a node raised in z-order moves no mounted node: the order stays the mount order (Artifacts REQ-030)', () => {
  // A <webview> whose element moves in the DOM reloads its guest, so a focus
  // (the node goes last in z-order) must leave the rendered order alone.
  render(['chat', 'viewer', 'editor'])
  expect(mounted()).toStrictEqual(['chat', 'viewer', 'editor'])
  render(['viewer', 'editor', 'chat'])
  expect(mounted()).toStrictEqual(['chat', 'viewer', 'editor'])
  render(['editor', 'chat', 'viewer'])
  expect(mounted()).toStrictEqual(['chat', 'viewer', 'editor'])
  // A node that leaves and one that joins move none of the others either.
  render(['chat', 'new', 'viewer'])
  expect(mounted()).toStrictEqual(['chat', 'viewer', 'new'])
  // One that comes back is a fresh mount, at the end.
  render(['editor', 'chat', 'new', 'viewer'])
  expect(mounted()).toStrictEqual(['chat', 'viewer', 'new', 'editor'])
})
