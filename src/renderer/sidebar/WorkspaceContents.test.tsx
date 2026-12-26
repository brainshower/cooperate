// @vitest-environment jsdom
// Navigation Consolidation, phase 3: Windows groups.
// "Other windows" (windows living in another OS window) is listed last; with
// only tabs (no canvas) the list is flat, with no Canvas or Tabs labels.
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    entries: () => [], ptyIdForPanel: () => null, panelIdForPty: () => null, workspaceIdForPty: () => undefined,
    dispose: vi.fn(), release: vi.fn(), disposeWorkspace: vi.fn(), has: () => false, getEntry: () => undefined,
  },
}))

import { WorkspaceContents } from './WorkspaceContents'
import { flushNavSave, useNavStore } from '../nav/navStore'
import { DEFAULT_NAV_SIDEBAR, normalizeNavSidebar } from '../../shared/navSidebar'
import { useAppStore } from '../stores/appStore'
import { useStatusStore } from '../stores/statusStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { createDockStore } from '../stores/dockStore'
import { registerWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { setActivePanel } from '../lib/activePanel'
import type { PanelState, WindowPanelInfo, WorkspaceState } from '../../shared/types'

const WS = 'ws-groups'
const panel = (id: string, type: PanelState['type']) => ({ id, type, title: id, isDirty: false }) as PanelState
const workspace = (panels: PanelState[]) => ({
  id: WS, name: 'Alpha', color: '', rootPath: '/tmp/proj', rootPathError: null, isRootPathPending: false, worktrees: [],
  panels: Object.fromEntries(panels.map(p => [p.id, p])),
}) as unknown as WorkspaceState
const detached = (panelId: string, type: WindowPanelInfo['type'], extra: Partial<WindowPanelInfo> = {}): WindowPanelInfo =>
  ({ panelId, type, title: panelId, workspaceId: WS, ownerWindowId: 7, ownerWindowType: 'dock', ...extra })
const initialApp = useAppStore.getState()
let host: HTMLDivElement
let root: Root

async function render(panels: PanelState[], docked: string[], worktrees: WorkspaceState['worktrees'] = []) {
  const dock = createDockStore(); registerWorkspaceDockStore(WS, dock)
  for (const id of docked) dock.getState().dockPanel(id, 'center')
  const ws = { ...workspace(panels), worktrees }
  useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: WS } as never)
  await act(async () => {
    root.render(<WorkspaceContents workspace={ws} onRename={() => {}} embedded />)
    await new Promise(r => setTimeout(r, 0))
  })
}
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-window-row]')].map(row => row.getAttribute('data-window-row'))

beforeEach(() => {
  setActivePanel(null)
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, byRoot: {} } })
  useStatusStore.setState({ workspaces: {} })
  useWindowPanelStore.setState({ panels: [] })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { isE2E: false, showContextMenu: vi.fn(async () => null), focusWindowPanel: vi.fn(async () => {}), closeWindowPanel: vi.fn(async () => {}) }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  flushNavSave() // A delayed save must not outlive the test.
  host.remove()
  releaseWorkspaceDockStore(WS)
  releaseCanvasStoreForPanel('cv')
  useWindowPanelStore.setState({ panels: [] })
  useAppStore.setState(initialApp, true)
})

describe('flat windows', () => {
  it('sorts local and detached windows by displayed name and shows canvas context', async () => {
    useNavStore.getState().setWindowGrouping('/tmp/proj', 'mixed')
    useWindowPanelStore.setState({ panels: [detached('remote-canvas', 'canvas', { title: 'Remote canvas' }), detached('remote-doc', 'document', { title: 'Apple.pdf', parentCanvasId: 'remote-canvas' }), detached('other', 'terminal', { workspaceId: 'someone-else' })] })
    await render([{ ...panel('z-editor', 'editor'), title: 'Zebra' }, { ...panel('a-editor', 'editor'), title: '', filePath: '/tmp/Banana.md' }], ['z-editor', 'a-editor'])
    expect(rows()).toEqual(['remote-doc', 'a-editor', 'remote-canvas', 'z-editor'])
    expect(host.querySelector('[data-window-row="remote-doc"] [data-window-canvas]')).toBeNull()
    act(() => useWindowPanelStore.setState(state => ({ panels: [...state.panels, detached('second-canvas', 'canvas', { title: 'Second canvas' })] })))
    expect(host.querySelector('[data-window-row="remote-doc"] [data-window-canvas]')?.textContent).toBe('Remote canvas')
    expect(host.textContent).not.toContain('other')
    act(() => useNavStore.getState().setWindowGrouping('/tmp/proj', 'kind'))
    const docs = host.querySelector('[data-workspace-kind="documents"]')!
    expect([...docs.querySelectorAll('[data-window-row]')].map(el => el.getAttribute('data-window-row'))).toEqual(['remote-doc', 'a-editor', 'z-editor'])
    expect(docs.querySelector('[data-window-row="remote-doc"] [data-window-canvas]')?.textContent).toBe('Remote canvas')
    act(() => useAppStore.setState(state => ({ workspaces: state.workspaces.map(ws => ws.id === WS
      ? { ...ws, panels: { ...ws.panels, 'z-editor': { ...ws.panels['z-editor'], title: 'Aardvark' } } } : ws) })))
    expect([...docs.querySelectorAll('[data-window-row]')].map(el => el.getAttribute('data-window-row'))).toEqual(['z-editor', 'remote-doc', 'a-editor'])
  })
})

describe('hover-only row actions also show on keyboard focus', () => {
  it("a waiting row's needs-input dot turns into its Dismiss button on focus, and back on blur", async () => {
    const { useInterruptStore } = await import('../interrupts/interruptStore')
    useInterruptStore.setState({ pending: [{ id: 'ask-t1', state: 'pending', workspaceId: WS, surfaceId: 't1' }] as never })
    try {
      await render([panel('t1', 'terminal'), panel('t2', 'terminal')], ['t1', 't2'])
      const row = host.querySelector<HTMLElement>('[data-window-row="t1"]')!
      expect(row.querySelector('[data-agent-status="needs-input"]')).not.toBeNull()
      expect(row.querySelector('[data-window-needs-dismiss]')).toBeNull()
      act(() => row.focus())
      expect(document.activeElement).toBe(row)
      expect(row.querySelector('[data-window-needs-dismiss]')).not.toBeNull()
      act(() => host.querySelector<HTMLElement>('[data-window-row="t2"]')!.focus())
      expect(row.querySelector('[data-window-needs-dismiss]')).toBeNull()
      expect(row.querySelector('[data-agent-status="needs-input"]')).not.toBeNull()
    } finally { useInterruptStore.setState({ pending: [] }) }
  })
})


describe('windows grouped by kind', () => {
  it('keeps local and detached titles in the primary navigation color across worktrees', async () => {
    setActivePanel('local')
    useWindowPanelStore.setState({ panels: [detached('other', 'terminal', { worktreeId: 'feature' })] })
    await render([panel('local', 'terminal')], ['local'], [
      { id: 'main', path: '/tmp/proj', color: '#982fea' },
      { id: 'feature', path: '/tmp/feature', color: '#ff8800' },
    ])
    for (const id of ['local', 'other']) {
      const row = host.querySelector<HTMLElement>(`[data-window-row="${id}"]`)!
      expect(row.hasAttribute('aria-current')).toBe(id === 'local')
      expect(row.classList.contains('text-primary')).toBe(true)
      const title = [...row.querySelectorAll('span')].find(span => span.textContent === id)!
      expect(title.style.color).toBe('')
    }
  })

  it('groups local and detached windows with Canvases first by default and can switch to the flat list', async () => {
    useWindowPanelStore.setState({ panels: [detached('remote-canvas', 'canvas'), detached('remote-doc', 'document'), detached('remote-terminal', 'terminal')] })
    await render([panel('editor', 'editor'), panel('artifact', 'artifact'), panel('terminal', 'terminal')], ['editor', 'artifact', 'terminal'])
    const kinds = [...host.querySelectorAll<HTMLElement>('[data-workspace-kind]')]
    expect(kinds.map(el => el.dataset.workspaceKind)).toEqual(['canvas', 'documents', 'artifacts', 'terminal'])
    expect([...kinds[1].querySelectorAll('[data-window-row]')].map(el => el.getAttribute('data-window-row'))).toEqual(['editor', 'remote-doc'])
    expect([...kinds[3].querySelectorAll('[data-window-row]')].map(el => el.getAttribute('data-window-row'))).toEqual(['remote-terminal', 'terminal'])
    act(() => useNavStore.getState().setWindowGrouping('/tmp/proj', 'mixed'))
    expect(rows()).toEqual(['artifact', 'editor', 'remote-canvas', 'remote-doc', 'remote-terminal', 'terminal'])
  })

  it('reorders headings globally and keeps their rows and absent kinds in place', async () => {
    await render([panel('doc1', 'editor'), panel('doc2', 'document'), panel('agent', 'cateAgent'), panel('term', 'terminal')], ['doc1', 'doc2', 'agent', 'term'])
    act(() => useNavStore.getState().setWindowGrouping('/tmp/proj', 'kind'))
    const kinds = () => [...host.querySelectorAll<HTMLElement>('[data-workspace-kind]')].map(el => el.dataset.workspaceKind)
    const up = host.querySelector<HTMLButtonElement>('[aria-label="Move Agents up"]')!
    act(() => up.click())
    expect(kinds()).toEqual(['cateAgent', 'documents', 'terminal'])
    expect(rows().slice(1, 3)).toEqual(['doc1', 'doc2'])
    const saved = normalizeNavSidebar(useNavStore.getState().nav)
    expect(saved.windowKindOrder?.indexOf('cateAgent')).toBeLessThan(saved.windowKindOrder!.indexOf('documents'))
    act(() => useNavStore.getState().setWindowGrouping('/tmp/proj', 'mixed'))
    act(() => useNavStore.getState().setWindowGrouping('/tmp/proj', 'kind'))
    expect(kinds()[0]).toBe('cateAgent')
    expect(normalizeNavSidebar({ windowKindOrder: ['cateAgent', 'invalid', 'cateAgent', 'documents'] }).windowKindOrder).toEqual(['cateAgent', 'documents'])
    act(() => useNavStore.getState().resetLayout('/tmp/proj'))
    expect(useNavStore.getState().nav.windowKindOrder).toBeUndefined()
  })

  it('drags a heading to a new position', async () => {
    await render([panel('doc', 'editor'), panel('agent', 'cateAgent'), panel('term', 'terminal')], ['doc', 'agent', 'term'])
    act(() => useNavStore.getState().setWindowGrouping('/tmp/proj', 'kind'))
    const agent = host.querySelector<HTMLElement>('[data-workspace-kind="cateAgent"] [draggable]')!
    const documents = host.querySelector<HTMLElement>('[data-workspace-kind="documents"]')!
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    const drag = (element: HTMLElement, type: string) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: -1 })
      Object.defineProperty(event, 'dataTransfer', { value: transfer })
      act(() => element.dispatchEvent(event))
    }
    drag(agent, 'dragstart')
    drag(documents, 'dragover')
    drag(documents, 'drop')
    expect([...host.querySelectorAll<HTMLElement>('[data-workspace-kind]')].map(el => el.dataset.workspaceKind)).toEqual(['cateAgent', 'documents', 'terminal'])
  })

})
