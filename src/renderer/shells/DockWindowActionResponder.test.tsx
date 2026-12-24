// Test Plans: phase-2-actors-and-ownership §4.6, phase-3-attribution §4.5
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockWindowInitPayload } from '../../shared/types'
import { createDockStore } from '../stores/dockStore'
import { DockStoreProvider } from '../stores/DockStoreContext'
import DockWindowActionResponder from './DockWindowActionResponder'
import DockWindowShell from './DockWindowShell'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ revealPanel: vi.fn(async () => true) }))
const browserDriver = vi.hoisted(() => ({
  handleBrowserMethod: vi.fn(async () => ({ ok: true as const, result: { clicked: true } })),
}))

vi.mock(import('../lib/workspace/panelReveal'), () => ({ revealPanel: h.revealPanel }))
vi.mock(import('../lib/browser/browserDriver'), () => ({ handleBrowserMethod: browserDriver.handleBrowserMethod }))
vi.mock('../lib/logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('../stores/appStore', () => ({
  useAppStore: Object.assign(
    (selector: (state: { workspaces: Array<{ id: string; rootPath: string; panels: Record<string, unknown> }> }) => unknown) => selector({
      workspaces: [{ id: 'ws-1', rootPath: '/workspace', panels: {
        'dock-panel': { id: 'dock-panel', type: 'browser', title: 'Docked' },
        'app-only-panel': { id: 'app-only-panel', type: 'browser', title: 'Stale app record' },
      } }],
    }),
    {
      getState: () => ({ workspaces: [{ id: 'ws-1', rootPath: '/workspace', panels: {
        'dock-panel': { id: 'dock-panel', type: 'browser', title: 'Docked' },
        'app-only-panel': { id: 'app-only-panel', type: 'browser', title: 'Stale app record' },
      } }] }),
      subscribe: () => () => {},
    },
  ),
}))
vi.mock(import('../lib/hooks/useWindowRuntime'), () => ({ useWindowRuntime: vi.fn() }))
vi.mock(import('../lib/useWindowFullscreen'), () => ({ useWindowFullscreen: () => false }))
vi.mock(import('../drag'), () => ({ setupCrossWindowDragListeners: () => () => {} }))
vi.mock(import('../drag/fileDropTarget'), () => ({ useFileDropTracker: vi.fn(), FileDropOverlay: () => null }))
vi.mock(import('../drag/crossWindow'), () => ({ createRemoteDropHandler: () => vi.fn() }))
vi.mock(import('../lib/workspace/dockRegistry'), () => ({ registerWorkspaceDockStore: vi.fn() }))
vi.mock(import('../lib/canvas/applyCanvasChildPanels'), () => ({ ensurePanelsInAppStore: vi.fn() }))
vi.mock(import('../lib/panelTransfer'), () => ({ hydrateReceivedPanel: vi.fn(), hydrateCanvasState: vi.fn() }))
vi.mock(import('./dockWindowSyncScrollback'), () => ({
  captureTerminalScrollbacks: vi.fn(async () => ({ terminalCwds: {}, savePromises: [] })),
}))
vi.mock(import('../docking/DockZone'), () => ({ default: () => null }))
vi.mock('../panels/PanelHost', () => ({ PanelHost: () => null }))
vi.mock(import('./WindowControls'), () => ({ default: () => null }))
vi.mock('./WindowChrome', () => ({ default: () => null }))
vi.mock(import('../workspaceSearch/SearchOverlayHost'), () => ({
  SearchOverlayHost: ({ workspaceId }: { workspaceId: string }) => (
    <div data-testid="detached-search-overlay-host" data-workspace-id={workspaceId} />
  ),
}))

let callback: ((payload: unknown) => Promise<void>) | undefined
let dockWindowInit: ((payload: DockWindowInitPayload) => void) | undefined
const replies: unknown[] = []
let container: HTMLDivElement
let root: Root
const dockStore = createDockStore()

async function fire(panelId: string): Promise<void> {
  await act(async () => {
    await callback?.({
      requestId: `focus-${panelId}`,
      workspaceId: 'ws-1',
      panelId: 'agent-panel',
      extensionId: 'cate-agent',
      method: 'cate.panel.focus',
      args: { panelId },
    })
  })
}

async function fireBrowserClick(panelId: string): Promise<void> {
  await act(async () => {
    await callback?.({
      requestId: `click-${panelId}`,
      workspaceId: 'ws-1',
      panelId: 'agent-panel',
      extensionId: 'cate-agent',
      method: 'cate.browser.click',
      args: { panelId, selector: '#submit' },
    })
  })
}

async function fireAttributedBrowserClick(panelId: string): Promise<void> {
  await act(async () => {
    await callback?.({
      requestId: `attributed-click-${panelId}`,
      workspaceId: 'ws-1',
      panelId: 'agent-panel',
      extensionId: 'cate-agent',
      method: 'cate.browser.click',
      args: { panelId, selector: '#submit' },
      actor: {
        id: 'agent:detached',
        displayName: 'Detached Agent',
        kind: 'agent',
        color: '#d05c5c',
      },
    })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  replies.length = 0
  callback = undefined
  dockWindowInit = undefined
  dockStore.setState(createDockStore().getState(), true)
  dockStore.getState().dockPanel('dock-panel', 'center')
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onCateHostAction: (next: (payload: unknown) => Promise<void>) => {
      callback = next
      return () => { callback = undefined }
    },
    cateHostActionReply: (reply: unknown) => { replies.push(reply) },
    onDockWindowInit: (next: (payload: DockWindowInitPayload) => void) => {
      dockWindowInit = next
      return () => { dockWindowInit = undefined }
    },
    onPanelReceive: () => () => {},
    onDockWindowFlushSync: () => () => {},
    dockWindowSyncState: vi.fn(),
    dockWindowFlushSyncDone: vi.fn(),
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root.render(
      <DockStoreProvider store={dockStore}>
        <DockWindowActionResponder />
      </DockStoreProvider>,
    )
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe(DockWindowActionResponder, () => {
  it('T-U-2.6.01 mounts the Cate host action responder in a dock-window component tree', () => {
    act(() => {
      root.render(<DockWindowShell workspaceId="ws-1" />)
    })
    expect(dockWindowInit).toBeTypeOf('function')
    act(() => {
      dockWindowInit?.({
        workspaceId: 'ws-1',
        panels: {},
        dockState: createDockStore().getState().zones,
      })
    })
    expect(callback).toBeTypeOf('function')
  })

  it('mounts the workspace-search overlay host in the detached shortcut-owning shell', () => {
    act(() => {
      root.render(<DockWindowShell workspaceId="ws-1" />)
    })
    act(() => {
      dockWindowInit?.({
        workspaceId: 'ws-1',
        panels: {},
        dockState: createDockStore().getState().zones,
      })
    })

    const overlayHost = container.querySelector<HTMLElement>('[data-testid="detached-search-overlay-host"]')
    expect(overlayHost?.dataset.workspaceId).toBe('ws-1')
  })

  it('T-U-2.6.02 resolves targets against the dock store rather than stale app-store membership', async () => {
    const getPanelLocation = vi.spyOn(dockStore.getState(), 'getPanelLocation')

    await fire('app-only-panel')
    expect(h.revealPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({
      requestId: 'focus-app-only-panel', ok: false, error: 'panel-not-in-window',
    })

    await fire('dock-panel')
    expect(h.revealPanel).toHaveBeenCalledWith('ws-1', 'dock-panel')
    expect(getPanelLocation).toHaveBeenCalledWith('app-only-panel')
    expect(getPanelLocation).toHaveBeenCalledWith('dock-panel')
  })

  it('T-I-2.6.02 routes an explicit agent browser click to a claimed detached panel responder', async () => {
    await fireBrowserClick('dock-panel')

    expect(browserDriver.handleBrowserMethod).toHaveBeenCalledWith(
      'ws-1', 'cate.browser.click', { panelId: 'dock-panel', selector: '#submit' },
    )
    expect(replies).toContainEqual({
      requestId: 'click-dock-panel', ok: true, result: { clicked: true },
    })
  })

  it('T-U-3.5.01 passes the actor through the dock window responder to the browser driver', async () => {
    await fireAttributedBrowserClick('dock-panel')

    expect(browserDriver.handleBrowserMethod).toHaveBeenCalledWith(
      'ws-1',
      'cate.browser.click',
      { panelId: 'dock-panel', selector: '#submit' },
      {
        id: 'agent:detached',
        displayName: 'Detached Agent',
        kind: 'agent',
        color: '#d05c5c',
      },
    )
    expect(replies).toContainEqual({
      requestId: 'attributed-click-dock-panel', ok: true, result: { clicked: true },
    })
  })
})
