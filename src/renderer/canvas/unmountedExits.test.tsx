// Canvas close of a node out of view (Always-On Server Fixes, GAP-040): a removed node that
// isn't mounted has no CanvasNode to play its exit, so it must go at once; a mounted one
// still plays its exit and goes when that ends.
// Test Plan: always-on-server-fixes §4.6.7
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { StoreApi } from 'zustand'
import { createCanvasStore } from '../stores/canvasStore'
import type { CanvasStore } from '../stores/canvas/storeTypes'
import { finalizeUnmountedExits, useFinalizeUnmountedExits } from './unmountedExits'

const tabs = (id: string) => ({ type: 'tabs' as const, id: `stack-${id}`, panelIds: [id], activeIndex: 0 })
function seeded(): StoreApi<CanvasStore> {
  const store = createCanvasStore()
  store.setState({
    nodes: Object.fromEntries(['on', 'off-1', 'off-2'].map((id, index) => [id, {
      id, origin: { x: 0, y: index * 3000 }, size: { width: 400, height: 300 }, zOrder: index + 1, creationIndex: index + 1,
      animationState: 'idle', dockLayout: tabs(`p-${id}`),
    }])) as never,
  })
  return store
}

function Host({ store, mounted }: { store: StoreApi<CanvasStore>; mounted: string[] }): null {
  useFinalizeUnmountedExits(store, mounted)
  return null
}

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('T-I-23.3.33 a closed node out of view leaves at once; one in view plays its exit', () => {
  it('nodes removed while only "on" is mounted: the two out of view are gone at once, "on" is left exiting for its CanvasNode', () => {
    const store = seeded()
    act(() => { root.render(<Host store={store} mounted={['on']} />) })
    act(() => { for (const id of ['on', 'off-1', 'off-2']) store.getState().removeNode(id) })
    expect(Object.keys(store.getState().nodes)).toStrictEqual(['on'])
    expect(store.getState().nodes.on.animationState).toBe('exiting')
  })

  it('a node culled out of view while it was leaving goes when it leaves the mounted set', () => {
    const store = seeded()
    act(() => { root.render(<Host store={store} mounted={['on', 'off-1']} />) })
    act(() => { store.getState().removeNode('off-1') })
    expect(store.getState().nodes['off-1']?.animationState, 'mounted: its exit plays').toBe('exiting')
    act(() => { root.render(<Host store={store} mounted={['on']} />) })
    expect(store.getState().nodes['off-1']).toBeUndefined()
    expect(Object.keys(store.getState().nodes).sort()).toStrictEqual(['off-2', 'on'])
  })

  it('finalizeUnmountedExits touches only exiting nodes not mounted', () => {
    const store = seeded()
    store.setState({ nodes: { ...store.getState().nodes, 'off-1': { ...store.getState().nodes['off-1'], animationState: 'exiting' } } })
    finalizeUnmountedExits(store, new Set(['on']))
    expect(Object.keys(store.getState().nodes).sort()).toStrictEqual(['off-2', 'on'])
  })
})
