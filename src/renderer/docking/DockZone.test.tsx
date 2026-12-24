// @vitest-environment jsdom
// PPTX Presentations REQ-013: a deck dropped on a dock zone opens in the default
// app and makes no tab; other dropped files still open as tabs in that zone.
// The real DockZone is mounted (empty center zone) and a drop event is
// dispatched on it.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ openDeck: vi.fn(async () => {}), openAsPanel: vi.fn(() => 'file-panel') }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/fs/fileRouting', () => ({ openFileAsPanel: h.openAsPanel }))
vi.mock('../lib/fs/presentationFiles', async (original) => ({ ...await original<typeof import('../lib/fs/presentationFiles')>(), openPresentationFile: h.openDeck }))

import DockZone from './DockZone'
import { DockStoreProvider } from '../stores/DockStoreContext'
import { createDockStore } from '../stores/dockStore'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { CHAT_DRAG_MIME } from '../drag/fileDragPayload'
import { findStackContainingPanelAcrossZones } from '../stores/dockTreeUtils'
import type { PanelState } from '../../shared/types'
import { useDragStore } from '../drag'
import { INITIAL_DRAG_STATE } from '../drag/types'

let host: HTMLDivElement, root: Root

beforeEach(() => {
  h.openDeck.mockClear(); h.openAsPanel.mockClear()
  window.electronAPI = { ...(window.electronAPI ?? {}), fsStat: vi.fn(async () => ({ isDirectory: false })) } as never
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(
    <DockStoreProvider store={createDockStore()}>
      <DockZone position="center" workspaceId="ws" renderPanel={() => null} getPanelTitle={() => ''} />
    </DockStoreProvider>,
  ))
})

it('T-I-035 dropping on an agent tab appends a new tab in its split stack', async () => {
  const initial = useAppStore.getState()
  const initialChats = useChatsStore.getState()
  const dock = createDockStore()
  const ws = 'chat-dock'
  const path = '/chat-dock'
  const first = { id: 'existing', type: 'cateAgent', title: 'Existing', isDirty: false, owner: null, creatorActorId: 'human:test' } as const
  const other = { ...first, id: 'other', type: 'editor' } as const
  window.electronAPI.projectChatsSave = vi.fn(async () => {})
  useAppStore.setState({ workspaces: [{ id: ws, rootPath: path, color: '', name: 'Chat dock', panels: { existing: first, other } }] })
  useChatsStore.setState({ chatsByRoot: { [path]: [
    { id: 'live', title: 'Live', hostPanelId: first.id, createdAt: 1, updatedAt: 1 },
    { id: 'dragged', title: 'Dragged', createdAt: 2, updatedAt: 2 },
  ] }, loadedRoots: { [path]: true } })
  try {
    dock.getState().dockPanel(first.id, 'center')
    const stack = findStackContainingPanelAcrossZones(dock.getState().zones, first.id)!
    dock.getState().dockPanel(other.id, 'center', { type: 'split', stackId: stack.id, edge: 'right' })
    await act(async () => root.render(<DockStoreProvider store={dock}>
      <DockZone position="center" workspaceId={ws} renderPanel={id => <div>{id}</div>}
        getPanelTitle={id => id} getPanel={id => useAppStore.getState().getWorkspace(ws)?.panels[id]} />
    </DockStoreProvider>))
    const dropOn = host.querySelector('[data-dock-panel-id="existing"]')!
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { getData: (type: string) => type === CHAT_DRAG_MIME
      ? JSON.stringify({ chatId: 'dragged', rootPath: path }) : '', types: [CHAT_DRAG_MIME] } })
    await act(async () => { dropOn.dispatchEvent(event) })
    const opened = useChatsStore.getState().getChat(path, 'dragged')?.hostPanelId
    expect(opened).toBeTruthy()
    expect(findStackContainingPanelAcrossZones(dock.getState().zones, first.id)).toMatchObject({
      id: stack.id, panelIds: [first.id, opened], activeIndex: 1,
    })
    expect(useChatsStore.getState().getChat(path, 'live')?.hostPanelId).toBe(first.id)
  } finally {
    await act(async () => root.render(null))
    useAppStore.setState(initial, true)
    useChatsStore.setState(initialChats, true)
  }
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('the main window center dock', () => {
  const panels: Record<string, PanelState> = {
    canvas: { id: 'canvas', type: 'canvas', title: 'Canvas', isDirty: false, owner: null, creatorActorId: 'human:test' },
    second: { id: 'second', type: 'canvas', title: 'Second canvas', isDirty: false, owner: null, creatorActorId: 'human:test' },
    editor: { id: 'editor', type: 'editor', title: 'Notes', isDirty: false, owner: null, creatorActorId: 'human:test' },
  }
  const dragInsets = { left: 108, right: 40 }
  const mount = (dock: ReturnType<typeof createDockStore>) => {
    act(() => root.render(<DockStoreProvider store={dock}>
      <DockZone position="center" workspaceId="ws" singleCanvasChrome={{ dragInsets }}
        getPanel={id => panels[id]} getPanelTitle={id => panels[id].title}
        renderPanel={id => <div data-content={id} />} />
    </DockStoreProvider>))
  }
  const tabBar = () => host.querySelector('.dock-tab-bar')
  const dragRegion = () => host.querySelector<HTMLElement>('.titlebar-drag')

  it('shows tabs only while the canvas shares the root stack, keeping its content mounted', () => {
    const dock = createDockStore()
    dock.getState().dockPanel('canvas', 'center')
    mount(dock)
    const canvas = host.querySelector('[data-content="canvas"]')
    expect(canvas).not.toBeNull()
    expect(tabBar()).toBeNull()
    expect(dragRegion()?.style.left).toBe('108px')
    expect(dragRegion()?.style.right).toBe('40px')

    for (const other of ['second', 'editor']) {
      act(() => dock.getState().dockPanel(other, 'center', undefined, false))
      expect(tabBar()?.querySelectorAll('[data-tab-panel-id]')).toHaveLength(2)
      expect(dragRegion()).toBeNull()
      expect(host.querySelector('[data-content="canvas"]')).toBe(canvas)

      act(() => dock.getState().undockPanel(other))
      expect(tabBar()).toBeNull()
      expect(host.querySelector('[data-content="canvas"]')).toBe(canvas)
    }

    const stackId = findStackContainingPanelAcrossZones(dock.getState().zones, 'canvas')!.id
    act(() => dock.getState().dockPanel('editor', 'center', { type: 'split', edge: 'right', stackId }))
    expect(host.querySelector('[data-window-title="canvas"]')).not.toBeNull()
    expect(host.querySelector('[data-window-title="editor"]')).not.toBeNull()

    act(() => dock.getState().undockPanel('canvas'))
    expect(host.querySelector('[data-window-title="editor"]')).not.toBeNull()
    expect(dragRegion()).toBeNull()
  })

  it('shows a drop highlight over the hidden tab area during a tab drop', () => {
    const dock = createDockStore()
    dock.getState().dockPanel('canvas', 'center')
    const stackId = findStackContainingPanelAcrossZones(dock.getState().zones, 'canvas')!.id
    mount(dock)
    try {
      act(() => useDragStore.getState().applyDragState({
        ...INITIAL_DRAG_STATE, isDragging: true, target: { kind: 'dock-tab', stackId, dockStoreApi: dock },
      }))
      expect(host.querySelector('.dock-tab-bar-floating.drop-active')).not.toBeNull()
      expect(tabBar()).toBeNull()
      expect(dragRegion()).toBeNull()
    } finally {
      act(() => useDragStore.getState().applyDragState(INITIAL_DRAG_STATE))
    }
    expect(host.querySelector('.drop-active')).toBeNull()
    expect(dragRegion()).not.toBeNull()
  })
})

async function drop(paths: string[]) {
  const data: Record<string, string> = { 'application/cate-files': JSON.stringify(paths) }
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { getData: (type: string) => data[type] ?? '', types: Object.keys(data), files: [] } })
  await act(async () => { host.querySelector<HTMLElement>('[data-dock-zone="center"]')!.dispatchEvent(event) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

describe('DockZone — dropping a deck (PPTX Presentations REQ-013)', () => {
  it('T-I-001 a dropped deck opens in the default app and creates no tab', async () => {
    await drop(['/repo/Deck.pptx'])
    expect(h.openDeck).toHaveBeenCalledExactlyOnceWith('/repo/Deck.pptx', 'ws')
    expect(h.openAsPanel).not.toHaveBeenCalled()
  })

  it('T-I-001 a mixed drop sends the deck to the default app and the other file to a tab in this zone', async () => {
    await drop(['/repo/notes.md', '/repo/old.PPT'])
    expect(h.openDeck).toHaveBeenCalledExactlyOnceWith('/repo/old.PPT', 'ws')
    expect(h.openAsPanel).toHaveBeenCalledExactlyOnceWith('ws', '/repo/notes.md', undefined, { target: 'dock', zone: 'center' }, undefined, { thisComputer: true })
  })
})
