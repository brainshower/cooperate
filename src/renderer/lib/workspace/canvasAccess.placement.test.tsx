// =============================================================================
// placementForActivePanel — multi-canvas routing regression.
//
// Bug: when the active panel was a canvas, placementForActivePanel returned
// `undefined` ("default canvas placement"), and the default routes to the
// workspace's PRIMARY canvas (the first canvas tab in the center zone). With a
// SECONDARY canvas tab active, every keyboard-created panel therefore landed on
// a hidden canvas — to the user, panel creation silently stopped working.
// The fix pins the placement to the active canvas explicitly.
// =============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import {
  placementForActivePanel,
  placementForBackgroundPanel,
  getActiveCanvasPanelId,
  getPreferredWorkspaceCanvasPanelId,
} from './canvasAccess'
import { setActivePanel } from '../activePanel'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from './dockRegistry'

const PRIMARY = 'canvas-primary'
const SECONDARY = 'canvas-secondary'
const SOURCE = 'terminal-source'

afterEach(() => {
  releaseCanvasStoreForPanel(PRIMARY)
  releaseCanvasStoreForPanel(SECONDARY)
  releaseWorkspaceDockStore('ws-active')
  setActivePanel(null)
  useAppStore.setState({ selectedWorkspaceId: '', workspaces: [] })
})

describe('placementForActivePanel with multiple canvases', () => {
  it('remembers the last active canvas when a dock tab covers it', () => {
    useAppStore.setState({
      selectedWorkspaceId: 'ws-active',
      workspaces: [{ id: 'ws-active', panels: {
        [PRIMARY]: { id: PRIMARY, type: 'canvas' },
        [SECONDARY]: { id: SECONDARY, type: 'canvas' },
        editor: { id: 'editor', type: 'editor' },
      } }],
    } as any)
    const dock = getOrCreateWorkspaceDockStore('ws-active')
    dock.getState().dockPanel(PRIMARY, 'center')
    dock.getState().dockPanel(SECONDARY, 'center')
    dock.getState().dockPanel('editor', 'center')
    setActivePanel(SECONDARY)
    setActivePanel('editor')

    expect(getPreferredWorkspaceCanvasPanelId('ws-active')).toBe(SECONDARY)
    useAppStore.setState({
      workspaces: [{ id: 'ws-active', panels: {
        [PRIMARY]: { id: PRIMARY, type: 'canvas' },
        editor: { id: 'editor', type: 'editor' },
      } }],
    } as any)
    expect(getPreferredWorkspaceCanvasPanelId('ws-active')).toBe(PRIMARY)
  })

  it('pins the placement to the ACTIVE canvas, not the primary one', () => {
    getOrCreateCanvasStoreForPanel(PRIMARY)
    getOrCreateCanvasStoreForPanel(SECONDARY)
    setActivePanel(SECONDARY)

    expect(placementForActivePanel()).toStrictEqual({
      target: 'canvas',
      canvasPanelId: SECONDARY,
    })
  })

  it('pins to the primary canvas when that one is active', () => {
    getOrCreateCanvasStoreForPanel(PRIMARY)
    getOrCreateCanvasStoreForPanel(SECONDARY)
    setActivePanel(PRIMARY)

    expect(placementForActivePanel()).toStrictEqual({
      target: 'canvas',
      canvasPanelId: PRIMARY,
    })
  })

  it('returns undefined when nothing is active', () => {
    expect(placementForActivePanel()).toBeUndefined()
  })

  it('getActiveCanvasPanelId resolves the active secondary canvas', () => {
    getOrCreateCanvasStoreForPanel(PRIMARY)
    getOrCreateCanvasStoreForPanel(SECONDARY)
    setActivePanel(SECONDARY)

    expect(getActiveCanvasPanelId()).toBe(SECONDARY)
  })

  it('background placement pins the active canvas without requesting focus', () => {
    getOrCreateCanvasStoreForPanel(PRIMARY)
    getOrCreateCanvasStoreForPanel(SECONDARY)
    setActivePanel(SECONDARY)
    useAppStore.setState({ selectedWorkspaceId: 'ws-active' })

    expect(placementForBackgroundPanel('ws-active')).toStrictEqual({
      target: 'canvas',
      canvasPanelId: SECONDARY,
      focus: false,
    })
  })

  it('does not pin a visible canvas that belongs to another workspace', () => {
    getOrCreateCanvasStoreForPanel(SECONDARY)
    setActivePanel(SECONDARY)
    useAppStore.setState({ selectedWorkspaceId: 'ws-visible' })

    expect(placementForBackgroundPanel('ws-background')).toStrictEqual({
      target: 'canvas',
      focus: false,
    })
  })

  it('pins a new group to the canvas containing its source panel id', () => {
    const canvas = getOrCreateCanvasStoreForPanel(PRIMARY)
    canvas.setState({
      nodes: {
        'source-node': {
          id: 'source-node',
          origin: { x: 100, y: 100 },
          size: { width: 640, height: 400 },
          zOrder: 0,
          creationIndex: 0,
          dockLayout: { id: 'source-tabs', type: 'tabs', panelIds: [SOURCE], activeIndex: 0 },
        },
      },
    })
    useAppStore.setState({
      selectedWorkspaceId: 'another-workspace',
      workspaces: [{
        id: 'ws-source',
        panels: {
          [PRIMARY]: { id: PRIMARY, type: 'canvas', title: 'Canvas', isDirty: false },
          [SOURCE]: { id: SOURCE, type: 'terminal', title: 'Terminal', isDirty: false },
        },
      }],
    } as any)

    expect(placementForBackgroundPanel('ws-source', SOURCE)).toStrictEqual({
      target: 'canvas',
      canvasPanelId: PRIMARY,
      focus: false,
      placementGroupId: SOURCE,
    })
  })

  it('prefers the actual agent panel over an earlier member of its placement group', () => {
    const first = getOrCreateCanvasStoreForPanel(PRIMARY)
    const second = getOrCreateCanvasStoreForPanel(SECONDARY)
    const node = (id: string, panelId: string) => ({
      id, origin: { x: 0, y: 0 }, size: { width: 640, height: 400 }, zOrder: 0, creationIndex: 0,
      dockLayout: { id: `${id}-tabs`, type: 'tabs' as const, panelIds: [panelId], activeIndex: 0 },
    })
    first.setState({ nodes: { parent: node('parent', 'parent') } })
    second.setState({ nodes: { worker: node('worker', 'worker') } })
    useAppStore.setState({ selectedWorkspaceId: 'ws-active', workspaces: [{ id: 'ws-active', panels: {
      [PRIMARY]: { id: PRIMARY, type: 'canvas' }, [SECONDARY]: { id: SECONDARY, type: 'canvas' },
      parent: { id: 'parent', type: 'terminal', placementGroupId: 'worker' },
      worker: { id: 'worker', type: 'terminal' },
    } }] } as any)
    expect(placementForBackgroundPanel('ws-active', 'worker')).toMatchObject({ canvasPanelId: SECONDARY, placementGroupId: 'worker' })
  })
})
