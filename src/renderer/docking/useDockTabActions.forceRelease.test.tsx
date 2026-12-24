// =============================================================================
// REQ-045 criterion 5 requires the human's force-release to
// be reachable "via a UI menu affordance on the panel". It originally lived
// only on the canvas grab strip, which CanvasNode.tsx:693 does NOT render when
// the node roots a tab layout — and every panel `cooperate browser open` creates
// does. The affordance was therefore unreachable on exactly the panels an agent
// claims.
//
// These cases drive the real tab context menu rather than calling
// actorForceReleasePanel directly. That distinction is the whole point: the
// Phase 2.5 E2E case (T-E-2.5.02) invoked the IPC through the test harness, so
// it proved the operation worked while asserting nothing about whether a human
// could find it. Assert on the menu.
// =============================================================================
// Test Plan: phase-2-actors-and-ownership §4.5

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { NativeContextMenuItem } from '../../shared/electron-api'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    entries: () => [], panelIdForPty: () => null, ptyIdForPanel: () => null, has: () => false,
    getEntry: () => undefined, dispose: vi.fn(), release: vi.fn(), disposeWorkspace: vi.fn(),
    resetRendering: vi.fn(),
  },
}))

import { useDockTabActions } from './useDockTabActions'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { useAppStore } from '../stores/appStore'
import { createDockStore } from '../stores/dockStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import type { DockTabStack, PanelState } from '../../shared/types'

const STACK: DockTabStack = { type: 'tabs', id: 'stack-1', panelIds: ['browser-1'], activeIndex: 0 }

type Actions = ReturnType<typeof useDockTabActions>
const api: { current: Actions | null } = { current: null }
const dockStore = createDockStore()

/** Swapped per-test so one harness covers the claimed and unclaimed cases. */
let panel: PanelState

const Harness: React.FC = () => {
  api.current = useDockTabActions({
    stack: STACK,
    zone: 'center',
    dockStoreApi: dockStore,
    workspaceId: 'ws-1',
    getPanelProp: () => panel,
  })
  return null
}

let host: HTMLDivElement
let root: Root
const initialAppState = useAppStore.getState()
const actorForceReleasePanel = vi.fn(async () => ({ ok: true }))

/** Captures the menu the hook builds and picks `choose` from it — but only if
 *  the menu actually offered it. Returning `choose` unconditionally would make
 *  the selection case pass even with the item missing, which is the exact
 *  hollowness that once let a missing menu item pass: a test that drives the operation without
 *  proving the affordance is there. The user can only click what is rendered. */
function armMenu(choose: string | null) {
  const seen: { items: NativeContextMenuItem[] } = { items: [] }
  const showContextMenu = vi.fn(async (items: NativeContextMenuItem[]) => {
    seen.items = items
    if (choose === null) return null
    const offered = items.some((i) => (i as { id?: string }).id === choose)
    return offered ? choose : null
  })
  Object.defineProperty(window.electronAPI, 'showContextMenu', {
    value: showContextMenu, configurable: true, writable: true,
  })
  Object.defineProperty(window.electronAPI, 'actorForceReleasePanel', {
    value: actorForceReleasePanel, configurable: true, writable: true,
  })
  return seen
}

const evt = () => ({ preventDefault: vi.fn(), stopPropagation: vi.fn() }) as unknown as React.MouseEvent

beforeEach(() => {
  actorForceReleasePanel.mockClear()
  panel = {
    id: 'browser-1', type: 'browser', title: 'Example Domain',
    owner: 'agent:codex:a',
  } as unknown as PanelState
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => {
    root.render(
      <CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('force-release-harness-cv')}>
        <Harness />
      </CanvasStoreProvider>,
    )
  })
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  releaseCanvasStoreForPanel('force-release-harness-cv')
  useAppStore.setState(initialAppState, true)
  api.current = null
})

describe('useDockTabActions — force-release affordance (REQ-045 criterion 5)', () => {
  it('AUX-2.5.07 offers Force Release Claim on a claimed panel tab', async () => {
    const seen = armMenu(null)

    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'browser-1') })

    expect(seen.items).toContainEqual({ id: 'force-release', label: 'Force Release Claim' })
  })

  it('AUX-2.5.07 omits Force Release Claim when the panel is unclaimed', async () => {
    panel = { id: 'browser-1', type: 'browser', title: 'Example Domain', owner: null } as unknown as PanelState
    const seen = armMenu(null)

    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'browser-1') })

    expect(seen.items.map((i) => (i as { id?: string }).id)).not.toContain('force-release')
  })

  it('AUX-2.5.07 choosing it releases that exact panel through the human-only IPC', async () => {
    armMenu('force-release')

    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'browser-1') })

    expect(actorForceReleasePanel).toHaveBeenCalledTimes(1)
    expect(actorForceReleasePanel).toHaveBeenCalledWith('ws-1', 'browser-1')
  })

  // A canvas window's tab stack passes no workspace (CanvasNode renders it `localOnly`), and
  // agent-opened windows on the canvas are exactly the ones claimed.
  it('AUX-2.5.07 on a canvas window, whose tabs pass no workspace, the item is still offered and releases in the selected workspace', async () => {
    useAppStore.setState({ selectedWorkspaceId: 'ws-canvas' })
    const canvasApi: { current: Actions | null } = { current: null }
    const CanvasHarness: React.FC = () => {
      canvasApi.current = useDockTabActions({ stack: STACK, zone: 'center', dockStoreApi: dockStore, getPanelProp: () => panel, localOnly: true })
      return null
    }
    act(() => {
      root.render(
        <CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('force-release-harness-cv')}>
          <CanvasHarness />
        </CanvasStoreProvider>,
      )
    })
    const seen = armMenu('force-release')

    await act(async () => { await canvasApi.current!.handleTabContextMenu(evt(), 'browser-1') })

    expect(seen.items).toContainEqual({ id: 'force-release', label: 'Force Release Claim' })
    expect(actorForceReleasePanel).toHaveBeenCalledWith('ws-canvas', 'browser-1')
  })

  // The tab bar's empty strip is where the workspace owner right-clicked twice
  // while hunting for this item, so it has to be offered here too — putting it
  // only on the tab pill left the affordance almost as hard to find as before.
  // `handleTabBarContextMenu` fires only when the event target IS the strip,
  // hence the self-referential target below.
  const barEvt = () => {
    const el = document.createElement('div')
    return { target: el, currentTarget: el, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as React.MouseEvent
  }

  it('AUX-2.5.07 offers Force Release Claim from the tab bar strip on a claimed panel', async () => {
    const seen = armMenu(null)

    await act(async () => { await api.current!.handleTabBarContextMenu(barEvt(), []) })

    expect(seen.items).toContainEqual({ id: 'force-release', label: 'Force Release Claim' })
  })

  it('AUX-2.5.07 omits it from the tab bar strip when the panel is unclaimed', async () => {
    panel = { id: 'browser-1', type: 'browser', title: 'Example Domain', owner: null } as unknown as PanelState
    const seen = armMenu(null)

    await act(async () => { await api.current!.handleTabBarContextMenu(barEvt(), []) })

    expect(seen.items.map((i) => (i as { id?: string }).id)).not.toContain('force-release')
  })

  it('AUX-2.5.07 releasing from the tab bar strip targets the stack active panel', async () => {
    armMenu('force-release')

    await act(async () => { await api.current!.handleTabBarContextMenu(barEvt(), []) })

    expect(actorForceReleasePanel).toHaveBeenCalledTimes(1)
    expect(actorForceReleasePanel).toHaveBeenCalledWith('ws-1', 'browser-1')
  })
})
