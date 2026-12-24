// @vitest-environment jsdom
// The workspace's extension items, kept current for Files and Changes.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionItemsChanged, ExtensionItemView } from '../../shared/extensionData'
import { ITEM_REFRESH_DELAY_MS, resetExtensionItemLists, useExtensionItems } from './extensionItemList'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const view = (id: string, name: string): ExtensionItemView => ({ id, name, kind: 'board', extension: 'sticky-notes', savedIn: 'workspace',
  path: `.cooperate/extensions/sticky-notes/${id}`, archived: false, missing: false, readOnly: null })
let lists: Record<string, ExtensionItemView[]>
const listeners = new Set<(payload: ExtensionItemsChanged) => void>()
const extensionItems = vi.fn(async (workspaceId: string) => lists[workspaceId] ?? [])
const onExtensionItemsChanged = vi.fn((callback: (payload: ExtensionItemsChanged) => void) => { listeners.add(callback); return () => { listeners.delete(callback) } })
const announce = (workspaceId: string, kind: ExtensionItemsChanged['kind'] = 'changed') => act(async () => {
  for (const listener of listeners) listener({ workspaceId, itemId: 'itm_000001', kind })
})
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(ITEM_REFRESH_DELAY_MS + 1) })

function Probe({ workspaceId, name }: { workspaceId: string; name: string }) {
  const { items, loaded } = useExtensionItems(workspaceId)
  return <p data-probe={name}>{loaded ? items.map(item => item.name).join(',') : 'loading'}</p>
}
const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const text = (name: string) => host.querySelector(`[data-probe="${name}"]`)?.textContent

beforeEach(() => {
  vi.useFakeTimers()
  lists = { ws: [view('itm_000001', 'Q4 planning')] }
  listeners.clear(); extensionItems.mockClear(); onExtensionItemsChanged.mockClear()
  resetExtensionItemLists()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { extensionItems, onExtensionItemsChanged }
})
afterEach(() => {
  act(() => root.unmount()); root = createRoot(host)
  vi.useRealTimers()
})

describe('the extension item list', () => {
  it('loads once for every reader of a workspace, through one listener', async () => {
    await act(async () => { root.render(<><Probe workspaceId="ws" name="a" /><Probe workspaceId="ws" name="b" /></>) })
    expect([text('a'), text('b')]).toStrictEqual(['Q4 planning', 'Q4 planning'])
    expect(extensionItems).toHaveBeenCalledTimes(1)
    expect(onExtensionItemsChanged).toHaveBeenCalledTimes(1)
  })

  it('a burst of item events refetches once, and only for workspaces someone is reading', async () => {
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    lists = { ws: [view('itm_000001', 'Renamed'), view('itm_000002', 'Launch wall')], other: [view('itm_000009', 'Elsewhere')] }
    await announce('other')
    await settle()
    expect(extensionItems).toHaveBeenCalledTimes(1)
    await announce('ws'); await announce('ws'); await announce('ws')
    expect(text('a')).toBe('Q4 planning')
    await settle()
    expect(extensionItems).toHaveBeenCalledTimes(2)
    expect(text('a')).toBe('Renamed,Launch wall')
  })

  it('what the agent has not seen yet (pending) refetches nothing', async () => {
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    await announce('ws', 'pending')
    await settle()
    expect(extensionItems).toHaveBeenCalledTimes(1)
  })

  it('a read that fails keeps what was known, and a first read that fails is not "loaded with nothing"', async () => {
    extensionItems.mockRejectedValueOnce(new Error('ipc down'))
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    expect(text('a')).toBe('loading')
    await announce('ws'); await settle()
    expect(text('a')).toBe('Q4 planning')
    extensionItems.mockRejectedValueOnce(new Error('ipc down'))
    await announce('ws'); await settle()
    expect(text('a')).toBe('Q4 planning')
  })

  it('a workspace with no folder (no id) reads nothing', async () => {
    await act(async () => { root.render(<Probe workspaceId="" name="a" />) })
    expect(extensionItems).not.toHaveBeenCalled()
  })

  it('stops listening when the last reader goes, and a pending refetch is dropped', async () => {
    await act(async () => { root.render(<Probe workspaceId="ws" name="a" />) })
    await announce('ws')
    act(() => root.render(<></>))
    expect(listeners.size).toBe(0)
    await settle()
    expect(extensionItems).toHaveBeenCalledTimes(1)
  })
})
