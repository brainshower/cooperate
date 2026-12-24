import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import DockTabStack from './DockTabStack'
import type { Actor, PanelState, WorkspaceState } from '../../shared/types'
import { PanelTitleControls } from '../panels/panelChrome'
import { PanelZoomContext } from '../panelHeader/PanelZoomContext'
import { HeaderSegmented } from '../panelHeader/HeaderSegmented'
import { usePanelMenus } from '../panels/panelMenu'
import { t } from '../../shared/i18n'
import { useAppStore } from '../stores/appStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useTeamStore } from '../stores/teamStore'
import { useChatsStore } from '../stores/chatsStore'
import { nativeActorId } from '../../shared/nativeActorId'
import { Moon } from '@phosphor-icons/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useSettingsStore } from '../stores/settingsStore'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import type { DockStore } from '../stores/dockStore'
import type { StoreApi } from 'zustand'
vi.mock('../stores/DockStoreContext', async original => ({
  ...await original<typeof import('../stores/DockStoreContext')>(),
  useDockStoreApi: () => ui.dock ?? { getState: () => ({}) },
}))
const ui = vi.hoisted(() => ({
  drag: { isDragging: false, target: null as unknown, source: null },
  status: {} as Record<string, { state: string }>,
  click: vi.fn(), contextMenu: vi.fn(), rename: vi.fn(), close: vi.fn(),
  dock: null as StoreApi<DockStore> | null,
}))
vi.mock('../drag', () => ({
  registerDropZone: () => () => {},
  useDragStore: (selector: (s: unknown) => unknown) => selector(ui.drag),
  useTabSourceVisibility: () => ({ hidden: false }),
}))
vi.mock('../hooks/useAgentPanelInfo', () => ({ useAgentInfoByPanel: () => ui.status }))
vi.mock('./useDockTabActions', async original => {
  const actual = await original<typeof import('./useDockTabActions')>()
  return {
    useDockTabActions: (params: Parameters<typeof actual.useDockTabActions>[0]) => ui.dock
      ? actual.useDockTabActions(params)
      : { renameId: null, handleTabClick: ui.click, handleTabContextMenu: (event: React.MouseEvent, id: string) => { event.stopPropagation(); ui.contextMenu(event, id) }, beginRename: ui.rename },
    useAcceptsPanelType: () => () => true,
  }
})
vi.mock('./useDockTabDrag', () => ({ useDockTabDrag: () => ({ handleTabMouseDown: vi.fn() }) }))
vi.mock('./DockTabContextMenu', () => ({ DockTabContextMenu: () => null, SPLIT_MENU_ITEMS: [] }))
vi.mock('../canvas/WorktreePill', () => ({ WorktreePill: () => <span data-worktree-pill /> }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
test('T-I-040 the browser window’s plus inherits settings and opens the configured homepage', async () => {
  const app = useAppStore.getState()
  const settings = useSettingsStore.getState()
  const ws = 'browser-tab-workspace'
  const dock = getOrCreateWorkspaceDockStore(ws)
  ui.dock = dock
  const original = {
    id: 'source', type: 'browser', title: 'Source', isDirty: false, owner: null, creatorActorId: 'human:test',
    browserJar: 'research', proxyUrl: 'socks5://proxy.example:1080',
  } satisfies PanelState
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    useSettingsStore.setState({ browserNewTabBehavior: 'homepage', browserHomepage: 'https://home.example/' })
    useAppStore.setState({ workspaces: [{ id: ws, rootPath: '/browser-tab', name: 'Browser tabs', color: '', panels: { source: original } }] })
    dock.getState().dockPanel(original.id, 'center')
    const stack = dock.getState().zones.center.layout!
    if (stack.type !== 'tabs') throw new Error('Expected a tab stack')
    await act(async () => root.render(<DockTabStack
      stack={stack} zone="center" workspaceId={ws} getPanel={() => original}
      getPanelTitle={() => original.title} renderPanel={() => <div />}
    />))
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="New Browser"]')!.click() })
    const tabs = dock.getState().zones.center.layout
    if (tabs?.type !== 'tabs') throw new Error('Expected a tab stack')
    const [first, second] = tabs.panelIds
    expect(tabs.id).toBe(stack.id)
    expect(first).toBe(original.id)
    expect(tabs.activeIndex).toBe(1)
    expect(useAppStore.getState().workspaces[0].panels[second]).toMatchObject({
      type: 'browser', browserJar: original.browserJar, proxyUrl: original.proxyUrl,
      tabs: [{ url: 'https://home.example/' }],
    })
  } finally {
    act(() => root.unmount())
    ui.dock = null
    releaseWorkspaceDockStore(ws)
    useAppStore.setState(app, true)
    useSettingsStore.setState(settings, true)
  }
})

test('T-I-057 a rendered Terminal dock stack has no WorktreePill overlay over the title strip', () => {
  const host = document.createElement('div'); const root = createRoot(host)
  const panel = { id: 'terminal-1', type: 'terminal', title: 'Terminal' } as PanelState
  act(() => root.render(<DockTabStack stack={{ type: 'tabs', id: 'stack', panelIds: [panel.id], activeIndex: 0 }} zone="center" workspaceId="ws" getPanel={() => panel} getPanelTitle={() => panel.title} renderPanel={() => <div />} />))
  expect(host.querySelector('[data-window-title]')).not.toBeNull()
  expect(host.querySelector('[data-worktree-pill]')).toBeNull()
  act(() => root.unmount())
})

describe('the ⋯ button of the active panel’s own menu', () => {
  const panel = { id: 'artifact-1', type: 'artifact', title: 'Vendor comparison' } as PanelState
  const terminal = { id: 'terminal-1', type: 'terminal', title: 'Terminal' } as PanelState
  const byId: Record<string, PanelState> = { [panel.id]: panel, [terminal.id]: terminal }
  const showContextMenu = vi.fn<(items: unknown[]) => Promise<string | null>>()
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const more = () => host.querySelector<HTMLButtonElement>('[data-panel-more]')
  const show = (activeIndex: number) => act(() => root.render(<DockTabStack stack={{ type: 'tabs', id: 'stack', panelIds: [panel.id, terminal.id], activeIndex }} zone="center" workspaceId="ws" getPanel={id => byId[id]} getPanelTitle={id => byId[id].title} renderPanel={() => <div />} />))
  beforeEach(() => {
    host = document.createElement('div'); root = createRoot(host)
    showContextMenu.mockReset()
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { ...(window as unknown as { electronAPI?: object }).electronAPI, showContextMenu }
    usePanelMenus.setState({ menus: {} })
  })
  afterEach(() => { act(() => root.unmount()) })

  it('shows, named, only while the active panel offers a menu', () => {
    show(0)
    expect(more()).toBeNull()
    act(() => usePanelMenus.setState({ menus: { [panel.id]: { items: () => [{ id: 'reload', label: 'Reload' }], run: vi.fn() } } }))
    expect(more()!.getAttribute('aria-label')).toBe(t('canvas:docking.moreActions'))
    expect(more()!.getAttribute('data-panel-more')).toBe(panel.id)
    show(1)
    expect(more()).toBeNull()
  })

  it('opens the panel’s menu, reads pressed while it is open, and runs the item picked', async () => {
    const run = vi.fn()
    usePanelMenus.setState({ menus: { [panel.id]: { items: () => [{ id: 'reload', label: 'Reload' }], run } } })
    show(0)
    let release: (choice: string | null) => void = () => {}
    showContextMenu.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    await act(async () => { more()!.click() })
    expect(showContextMenu).toHaveBeenCalledWith([{ id: 'reload', label: 'Reload' }])
    expect(more()!.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { release('reload') })
    expect(run).toHaveBeenCalledWith('reload')
    expect(more()!.getAttribute('aria-pressed')).toBeNull()
  })
})

describe('the shared window title strip', () => {
  const first: PanelState = { id: 'first', type: 'terminal', title: 'A very long window title '.repeat(8) } as PanelState
  const second: PanelState = { id: 'second', type: 'editor', title: 'Notes' } as PanelState
  const panels = { first, second }
  const initialAppState = useAppStore.getState()
  const initialExtensions = useExtensionsStore.getState()
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const show = (ids = ['first'], { compact = true, showLockMark = false } = {}) => act(() => {
    root.render(<DockTabStack
      stack={{ type: 'tabs', id: 'stack', panelIds: ids, activeIndex: 0 }} zone="center"
      compact={compact} showLockMark={showLockMark} workspaceId="ws-title"
      getPanel={id => panels[id as keyof typeof panels]}
      getPanelTitle={id => panels[id as keyof typeof panels].title}
      onClosePanel={ui.close} renderPanel={() => <div />}
    />)
  })
  const title = () => host.querySelector<HTMLElement>('[data-window-title="first"]')!
  const pills = () => [...host.querySelectorAll<HTMLElement>('[data-tab-panel-id]')]

  beforeEach(() => {
    vi.clearAllMocks()
    ui.drag = { isDragging: false, target: null, source: null }
    ui.status = {}
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    useAppStore.setState(initialAppState, true)
    useExtensionsStore.setState(initialExtensions, true)
    usePanelMenus.setState({ menus: {} })
    first.type = 'terminal'
    delete first.extensionId
    delete first.worktreeId
    first.owner = null
    second.owner = null
    vi.useRealTimers()
  })

  it('T-I-010 shows the one-panel title and keeps the window controls', () => {
    usePanelMenus.setState({ menus: { first: { items: () => [{ id: 'reload', label: 'Reload' }], run: vi.fn() } } })
    show()
    expect(title().textContent).toBe(first.title)
    expect(title().querySelector('svg')).not.toBeNull()
    expect(pills()).toHaveLength(0)
    expect(host.querySelector('[data-tab-close]')).toBeNull()
    expect([...host.querySelectorAll('[data-window-button]')].map(e => e.getAttribute('aria-label'))).toStrictEqual([
      t('canvas:docking.newTab.terminal'), t('canvas:docking.split.tooltip'), t('canvas:docking.moreActions'),
    ])
  })

  it.each([true, false])('T-I-011 truncates with the full tooltip and keeps the pill height in compact=%s', compact => {
    vi.useFakeTimers()
    show(['first'], { compact })
    const label = title().querySelector('.truncate')!
    act(() => label.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    act(() => vi.advanceTimersByTime(250))
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(first.title)
    expect(title().className).toContain('whitespace-nowrap')
    expect(title().className).toContain('h-[32.6px]')
    show(['first', 'second'], { compact })
    expect(pills()[0].className).toContain('h-[32.6px]')
  })

  it('T-I-043 shows the full agent goal in the tooltip and its owner before the truncated title', () => {
    const previousChats = useChatsStore.getState()
    const previousTeam = useTeamStore.getState()
    const ws = 'ws-title'
    const rootPath = '/agent-title'
    const goal = 'Collect all of the citations for the rubric before reviewing and scoring the research proposals'
    const chat = { id: 'goal-chat', title: 'Notes', goal, hostPanelId: first.id, createdAt: 1, updatedAt: 1 }
    const actor = { id: nativeActorId(ws, chat), displayName: 'Researcher', kind: 'agent', color: '#146aff', createdAt: '' } as const
    first.type = 'cateAgent'
    first.owner = actor.id
    useAppStore.setState({ workspaces: [{ id: ws, rootPath, name: 'Repo', color: '', panels }] })
    useChatsStore.setState({ chatsByRoot: { [rootPath]: [chat] }, loadedRoots: { [rootPath]: true } })
    useTeamStore.setState({ workspaces: { [ws]: { roots: [], ownerActors: [actor] } } })
    vi.useFakeTimers()
    try {
      show()
      const label = title().querySelector('.truncate')!
      const owner = title().querySelector('[data-owner-dot]')!
      expect(label.textContent).toBe(goal)
      expect(title().classList.contains('whitespace-nowrap')).toBe(true)
      expect(owner.getAttribute('aria-label')).toBe('Owner: Researcher')
      expect(owner.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      act(() => label.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
      act(() => vi.advanceTimersByTime(250))
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(goal)
    } finally {
      act(() => {
        useChatsStore.setState(previousChats, true)
        useTeamStore.setState(previousTeam, true)
      })
    }
  })

  it('T-I-012 keeps the plain title in the theme color across worktrees and shows the installed extension icon', () => {
    first.worktreeId = 'feature'
    useAppStore.setState({ workspaces: [{ id: 'ws-title', rootPath: '/repo', panels,
      worktrees: [{ id: 'main', path: '/repo' }, { id: 'feature', path: '/repo/feature', color: '#517cd8' }],
    } as unknown as WorkspaceState] })
    show()
    const label = title().querySelector<HTMLElement>('.truncate')!
    expect(title().classList.contains('text-primary')).toBe(true)
    expect(label.style.color).toBe('')

    first.type = 'extension'
    first.extensionId = 'example'
    useExtensionsStore.setState({ installed: [{ id: 'example', name: 'Example', icon: 'moon', removed: false } as never] })
    show()
    const expected = document.createElement('div')
    expected.innerHTML = renderToStaticMarkup(<Moon />)
    expect(title().querySelector('svg')?.innerHTML).toBe(expected.firstElementChild?.innerHTML)
  })

  it('T-I-013 keeps a drop placeholder beside the title until the tab lands', () => {
    ui.drag = { isDragging: true, target: { kind: 'dock-tab', stackId: 'stack' }, source: null }
    show()
    expect(title()).not.toBeNull()
    expect(host.querySelector('[data-tab-placeholder]')).not.toBeNull()
    ui.drag = { isDragging: false, target: null, source: null }
    show(['first', 'second'])
    expect(pills()).toHaveLength(2)
    expect(host.querySelector('[data-tab-placeholder]')).toBeNull()
  })

  it('T-I-014 focuses on click, renames on double-click, opens the menu on right-click and ignores middle-click', () => {
    show()
    const mouse = (type: string, button = 0) => act(() => title().dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button })))
    mouse('click')
    expect(ui.click).toHaveBeenCalledWith(0)
    expect(ui.contextMenu).not.toHaveBeenCalled()
    mouse('dblclick')
    expect(ui.rename).toHaveBeenCalledWith('first', first.title)
    mouse('contextmenu', 2)
    expect(ui.contextMenu).toHaveBeenCalledWith(expect.anything(), 'first')
    mouse('auxclick', 1)
    expect(ui.close).not.toHaveBeenCalled()
  })

  it('T-I-016 swaps between two independently closeable pills and a single plain title', () => {
    show()
    expect(title()).not.toBeNull()
    show(['first', 'second'])
    expect(title()).toBeNull()
    expect(pills().map(pill => !!pill.querySelector('[data-tab-close]'))).toStrictEqual([true, true])
    act(() => pills()[1].querySelector<HTMLElement>('[data-tab-close]')!.click())
    expect(ui.close).toHaveBeenCalledWith('second')
    show()
    expect(title()).not.toBeNull()
    expect(host.querySelector('[data-tab-close]')).toBeNull()
  })

  it('T-I-019 places the decorative lock mark in the plain title only when requested', () => {
    show(['first'], { showLockMark: true })
    const lock = title().querySelector('[data-window-lock]')!
    expect(lock.tagName).toBe('SPAN')
    expect(lock.querySelector('svg')?.getAttribute('width')).toBe('11')
    show()
    expect(title().querySelector('[data-window-lock]')).toBeNull()
  })

  it('T-I-017 shows each pill owner before the type icon and the status after the name', () => {
    first.owner = 'agent-a'
    second.owner = 'agent-b'
    const ownerActors = [first.owner, second.owner].map(id => ({ id, kind: 'agent', displayName: id } as Actor))
    useTeamStore.getState().setState('ws-title', { roots: [], ownerActors })
    useAppStore.setState({ workspaces: [{ id: 'ws-title', rootPath: '/repo', name: 'Repo', color: '#abcdef', panels }] })
    ui.status = { first: { state: 'failed' }, second: { state: 'waitingForInput' } }
    show(['first', 'second'])
    for (const pill of pills()) {
      const owner = pill.querySelector<HTMLElement>('[data-owner-mark]')!
      expect(owner.style.width).toBe('10px')
      expect(owner.compareDocumentPosition(pill.querySelector('.truncate')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      expect(pill.querySelector('.truncate')!.compareDocumentPosition(pill.querySelector('[data-agent-status]')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      expect(pill.textContent).toContain(panels[pill.dataset.tabPanelId as keyof typeof panels].title)
    }
  })
})

describe('detached PDF thumbnails', () => {
  it.each(['document', 'canvas'] as const)('keeps the inactive %s tab mounted until the thumbnails dock back', (type) => {
    const ws = 'pdf-tabs'
    const base = { isDirty: false, owner: null, creatorActorId: 'human:test' } as const
    const pdf: PanelState = { ...base, id: 'pdf', type: 'document', title: 'Slides', documentType: 'pdf', pdfThumbnails: 'popped' }
    const canvas: PanelState = { ...base, id: 'pdf-canvas', type: 'canvas', title: 'Presentation canvas' }
    const editor: PanelState = { ...base, id: 'notes', type: 'editor', title: 'Notes' }
    const panels = { [pdf.id]: pdf, [canvas.id]: canvas, [editor.id]: editor }
    const previous = useAppStore.getState().workspaces
    const host = document.createElement('div')
    const root = createRoot(host)
    const shown = type === 'canvas' ? canvas.id : pdf.id
    const body = () => host.querySelector(`[data-test-panel="${shown}"]`)
    const render = (activeIndex: number) => act(() => root.render(
      <DockTabStack stack={{ type: 'tabs', id: 'pdf-stack', panelIds: [shown, editor.id], activeIndex }}
        workspaceId={ws} zone="center" getPanelTitle={id => panels[id].title}
        renderPanel={id => <div data-test-panel={id} />}
      />,
    ))
    try {
      useAppStore.setState({ workspaces: [{ id: ws, name: 'PDF tabs', color: '', rootPath: '/pdf-tabs', panels }] })
      if (type === 'canvas') getOrCreateCanvasStoreForPanel(canvas.id).getState().addNode(pdf.id, 'document', { x: 0, y: 0 }, { width: 100, height: 100 })
      render(0)
      const original = body()
      expect(original).not.toBeNull()
      render(1)
      expect(body()).toBe(original)
      expect(original?.parentElement?.getAttribute('aria-hidden')).toBe('true')
      act(() => useAppStore.getState().setPanelPdfThumbnails(ws, pdf.id, { pdfThumbnails: 'docked' }))
      expect(body()).toBeNull()
    } finally {
      act(() => root.unmount())
      releaseCanvasStoreForPanel(canvas.id)
      useAppStore.setState({ workspaces: previous })
    }
  })
})

describe('active panel title controls', () => {
  const editor: PanelState = { id: 'editor', type: 'editor', title: 'Notes', filePath: '/work/docs/notes.md' } as PanelState
  const extension: PanelState = { id: 'extension', type: 'extension', title: 'Extension' } as PanelState
  const board: PanelState = { id: 'board', type: 'kanban', title: 'Research' } as PanelState
  const panels = { editor, extension, board }
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const showContextMenu = vi.fn<NonNullable<typeof window.electronAPI>['showContextMenu']>()
  const archived = vi.fn()
  const pick = vi.fn()
  const reset = vi.fn()

  const render = (ids: (keyof typeof panels)[], activeIndex = 0, zoom = 1) => act(() => root.render(
    <DockTabStack stack={{ type: 'tabs', id: 'stack', panelIds: ids, activeIndex }} workspaceId="ws" zone="center"
      getPanel={id => panels[id as keyof typeof panels]} getPanelTitle={id => panels[id as keyof typeof panels].title}
      renderPanel={id => <div data-test-panel={id}>
        <PanelZoomContext.Provider value={{ zoom, reset }}>
          <PanelTitleControls>
            {id === 'board' ? <>
              <HeaderSegmented label="Layout" value="columns" options={[{ value: 'columns', label: 'Columns' }, { value: 'lanes', label: 'Swimlanes' }]} onChange={pick} />
              <button type="button" aria-pressed="true" onClick={archived}>Archived</button>
            </> : <button type="button">{id === 'editor' ? 'Outline' : 'Extension tool'}</button>}
          </PanelTitleControls>
        </PanelZoomContext.Provider>
      </div>}
    />,
  ))

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    showContextMenu.mockReset().mockResolvedValue(null)
    window.electronAPI = { showContextMenu } as never
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('T-I-025 switches controls while the inactive extension remains mounted', () => {
    render(['editor', 'extension'], 1)
    const controls = host.querySelector('[data-title-controls]')!
    expect(controls.textContent).toBe('Extension tool')
    const extensionBody = host.querySelector('[data-test-panel="extension"]')
    expect(extensionBody).not.toBeNull()
    render(['editor', 'extension'])
    expect(controls.textContent).toBe('Outline')
    expect(host.querySelector('[data-test-panel="extension"]')).toBe(extensionBody)
  })

  it('T-I-026 shows the zoom badge before the tools only above or below 100%', () => {
    render(['editor'], 0, 1.25)
    const badge = host.querySelector<HTMLButtonElement>('[data-title-controls] [data-panel-zoom]')!
    expect(badge.textContent).toBe('125%')
    expect(badge.parentElement?.firstElementChild).toBe(badge)
    act(() => badge.click())
    expect(reset).toHaveBeenCalledOnce()
    render(['editor'])
    expect(host.querySelector('[data-panel-zoom]')).toBeNull()
  })

  it('T-I-031 menu choices mirror checked and radio state and invoke the original action', async () => {
    render(['board'])
    const more = host.querySelector<HTMLButtonElement>('[data-title-overflow]')!
    expect(more).not.toBeNull()
    showContextMenu.mockResolvedValueOnce('1')
    await act(async () => more.click())
    expect(showContextMenu).toHaveBeenCalledWith([
      { label: 'Layout', submenu: [
        { id: '0', label: 'Columns', type: 'radio', enabled: true, checked: true },
        { id: '1', label: 'Swimlanes', type: 'radio', enabled: true, checked: false },
      ] },
      { id: '2', label: 'Archived', type: 'checkbox', enabled: true, checked: true },
    ])
    expect(pick).toHaveBeenCalledWith('lanes')
    showContextMenu.mockResolvedValueOnce('2')
    await act(async () => more.click())
    expect(archived).toHaveBeenCalledOnce()
  })

  it.each(['darwin', 'linux'] as const)('T-I-032 %s opens the path menu only on a modified file-title click', async platform => {
    const previous = window.location.href
    window.history.replaceState(null, '', `?platform=${platform}`)
    try {
      render(['editor'])
      const title = host.querySelector<HTMLElement>('[data-window-title="editor"]')!
      const click = (element: HTMLElement, modifiers: MouseEventInit = {}) => act(async () => {
        element.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ...modifiers }))
      })
      await click(title)
      expect(showContextMenu).not.toHaveBeenCalled()
      const modifiers = platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
      await click(title, modifiers)
      expect(showContextMenu).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 'path:copy' })]))
      showContextMenu.mockClear()
      render(['board'])
      await click(host.querySelector('[data-window-title="board"]')!, modifiers)
      expect(showContextMenu).not.toHaveBeenCalled()
    } finally { window.history.replaceState(null, '', previous) }
  })
})
