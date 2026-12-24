// Phase 13 REQ-016 — the MRU slice, and INV-06 (never serialised).
// Test Plan: canvas-keyboard-navigation §4.5.2
import { expect, vi, test } from 'vitest'

// canvasAccess reaches the terminal registry (and xterm's WebGL addon, which
// needs a browser global) through appStore; stub it as the other node tests do.
vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import { createCanvasStore, getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../canvasStore'
import { captureCanvasPanel, getCanvasSnapshotForPanel } from '../../lib/workspace/canvasAccess'

test('T-U-052 touchItem fronts, removeItems drops, pruneTo keeps only existing keys; mru is absent from the canvas serialisation', () => {
  const store = createCanvasStore()
  expect(store.getState().mru).toStrictEqual([])
  store.getState().touchItem('p:a')
  store.getState().touchItem('p:b')
  store.getState().touchItem('b:w:t1')
  expect(store.getState().mru).toStrictEqual(['b:w:t1', 'p:b', 'p:a'])
  // Touching an existing key moves it to the front, once.
  store.getState().touchItem('p:a')
  expect(store.getState().mru).toStrictEqual(['p:a', 'b:w:t1', 'p:b'])
  // Touching the front is a no-op (same array reference).
  const before = store.getState().mru
  store.getState().touchItem('p:a')
  expect(store.getState().mru).toBe(before)

  store.getState().removeItems(['p:b', 'nope'])
  expect(store.getState().mru).toStrictEqual(['p:a', 'b:w:t1'])
  store.getState().removeItems([])
  expect(store.getState().mru).toStrictEqual(['p:a', 'b:w:t1'])

  store.getState().touchItem('p:gone')
  store.getState().pruneTo(['p:a', 'b:w:t1', 'p:other'])
  expect(store.getState().mru).toStrictEqual(['p:a', 'b:w:t1'])

  // INV-06: the snapshot and the lossless capture carry no mru.
  const registered = getOrCreateCanvasStoreForPanel('mru-canvas')
  try {
    registered.getState().addNode('p-1', 'editor', { x: 0, y: 0 }, { width: 100, height: 100 })
    registered.getState().touchItem('p:p-1')
    const snapshot = getCanvasSnapshotForPanel('mru-canvas')!
    expect(Object.keys(snapshot).sort()).toStrictEqual(['nodes', 'sections', 'viewportOffset', 'zoomLevel'])
    expect(JSON.stringify(snapshot)).not.toContain('mru')
    const captured = captureCanvasPanel('mru-canvas')
    expect(Object.keys(captured).sort()).toStrictEqual(['nodes', 'panelIds', 'sections', 'viewportOffset', 'zoomLevel'])
    expect(JSON.stringify(captured)).not.toContain('"mru"')
  } finally {
    releaseCanvasStoreForPanel('mru-canvas')
  }
})
