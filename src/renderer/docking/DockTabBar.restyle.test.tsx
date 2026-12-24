// Test Plans: phase-2-actors-and-ownership §4.6, pi-agent-panel §4.1.25
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, ptyIdForPanel: () => null, has: () => false, getEntry: () => undefined, dispose: vi.fn(), release: vi.fn(), disposeWorkspace: vi.fn() },
}))

const agentFixture = vi.hoisted(() => ({ info: {} as Record<string, { state: string }> }))
vi.mock('../hooks/useAgentPanelInfo', () => ({ useAgentInfoByPanel: () => agentFixture.info }))
import { DockTabBar } from './DockTabBar'
import DockTabStackView from './DockTabStack'
import { DockStoreProvider } from '../stores/DockStoreContext'
import { createDockStore } from '../stores/dockStore'
import { PANEL_REGISTRY } from '../panels/registry'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import type { DockTabStack, PanelState, PanelType } from '../../shared/types'

const STACK: DockTabStack = { type: 'tabs', id: 'stack-1', panelIds: ['p1', 'p2'], activeIndex: 0 }
const PANELS: Record<string, PanelState> = {
  p1: { id: 'p1', type: 'terminal', title: 'zsh', x: 0, y: 0, width: 400, height: 300 } as unknown as PanelState,
  p2: {
    id: 'p2', type: 'browser', name: 'competitor-research', title: 'google.com/results',
    x: 0, y: 0, width: 400, height: 300,
  } as unknown as PanelState,
}

const noop = () => {}
const renameInputRef = { current: null } as React.MutableRefObject<HTMLInputElement | null>
const springLoadTimer = { current: null } as React.MutableRefObject<number | null>

function renderBar(host: HTMLDivElement, onClosePanel?: (id: string) => void, panels = PANELS) {
  const root = createRoot(host)
  act(() => {
    root.render(
      <DockTabBar
        stack={{ ...STACK, panelIds: Object.keys(panels) }}
        getPanel={(id) => panels[id]}
        getPanelTitle={(id) => {
          const panel = panels[id]
          return panel?.type === 'browser' && panel.name
            ? `${panel.name} · ${panel.title}`
            : panel?.title ?? id
        }}
        onClosePanel={onClosePanel}
        onTabClick={noop}
        onTabMouseDown={noop}
        onTabContextMenu={noop}
        renameId={null}
        renameValue=""
        renameInputRef={renameInputRef}
        setRenameValue={noop}
        setRenameId={noop}
        commitRename={noop}
        springLoadTimer={springLoadTimer}
        setActiveTab={noop}
        showTabPlaceholder={false}
      />,
    )
  })
  return root
}

let host: HTMLDivElement
let root: Root
const initialAppState = useAppStore.getState()
const initialChatsState = useChatsStore.getState()

beforeEach(() => {
  agentFixture.info = {}
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: undefined } as never)
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAppStore.setState(initialAppState, true)
  useChatsStore.setState(initialChatsState, true)
})

describe('DockTabBar restyle', () => {
  it.each(['cateAgent', 'terminal'] as const)('keeps %s window titles in the theme color across worktrees', type => {
    const panels = { p1: { ...PANELS.p1, type } }
    useAppStore.setState({ workspaces: [{
      id: 'ws', rootPath: '/project', panels,
      worktrees: [
        { id: 'main', path: '/project', color: '#8115bc' },
        { id: 'feature', path: '/feature', color: '#437b45' },
      ],
    } as never] })
    root = renderBar(host, noop, panels)
    const title = host.querySelector<HTMLElement>('[data-window-title="p1"]')!
    expect(title.classList.contains('text-primary')).toBe(true)
    expect(title.querySelector<HTMLElement>('.truncate')!.style.color).toBe('')
  })

  it.each(Object.keys(PANEL_REGISTRY) as PanelType[])('preserves the full %s name in a plain title', (type) => {
    const title = 'A very long window title with no lost information. '.repeat(30)
    const panel = { ...PANELS.p1, type, title }
    // A chat tab is titled by its chat's goal alone, not the panel title.
    if (type === 'cateAgent') useChatsStore.setState({ chatsByRoot: { '': [{ id: 'c1', title: 'Chat', hostPanelId: 'p1', goal: title } as never] } })
    const expected = title
    root = renderBar(host, noop, { p1: panel })
    const titleBox = host.querySelector<HTMLElement>('[data-window-title="p1"]')!
    expect(titleBox.textContent).toContain(expected)
    expect(host.querySelector('[data-tab-panel-id], [data-tab-close]')).toBeNull()
  })

  it('renders rounded tabs with the Phase 9 C-5 active surface', () => {
    root = renderBar(host)
    const pills = host.querySelectorAll<HTMLElement>('[data-tab-panel-id]')
    expect(pills).toHaveLength(2)
    for (const pill of pills) expect(pill.className).toContain('rounded-[10px]')
    const active = host.querySelector<HTMLElement>('[data-tab-panel-id="p1"]')!
    expect(active.className).toContain('bg-surface-1')
    // Inactive tabs get the hover-fill treatment, not the solid active fill.
    const inactive = host.querySelector<HTMLElement>('[data-tab-panel-id="p2"]')!
    expect(inactive.className).toContain('hover:bg-hover')
    expect(inactive.className).not.toContain('bg-surface-1')
  })

  it('renders a close affordance only when onClosePanel is supplied', () => {
    root = renderBar(host, noop)
    const active = host.querySelector<HTMLElement>('[data-tab-panel-id="p1"]')!
    // The close X carries the red-on-hover accent from the reference look.
    const closeEl = active.querySelector('.hover\\:text-red-400')
    expect(closeEl).not.toBeNull()
  })

  it('AUX-2.6.03 keeps a named browser panel name and page title independently readable', () => {
    root = renderBar(host)
    const browserTab = host.querySelector<HTMLElement>('[data-tab-panel-id="p2"]')!

    expect(browserTab.querySelector('[data-panel-name]')?.textContent).toBe('competitor-research')
    expect(browserTab.querySelector('[data-panel-page-title]')?.textContent).toBe('google.com/results')
  })
})

test('T-U-060 Pi and terminal tabs use the shared dot in every active state with no shimmer', () => {
  for (const type of ['terminal', 'cateAgent'] as const) {
    for (const [state, status] of [['running', 'working'], ['waitingForInput', 'needs-input'], ['waitingOnSubAgents', 'waiting-on-sub-agents'], ['failed', 'failed']] as const) {
      agentFixture.info = { p1: { state } }
      root = renderBar(host, noop, { p1: { ...PANELS.p1, type } as PanelState })
      expect(host.querySelector(`[data-agent-status="${status}"]`)).not.toBeNull()
      expect(host.querySelector('.cate-notif-pulse')).toBeNull()
      act(() => root.unmount())
    }
  }
  root = renderBar(host)
})

test('renders the dock before a workspace is selected with no Quick Chat reveal request', () => {
  root = createRoot(host)

  act(() => root.render(
    <DockStoreProvider store={createDockStore()}>
      <DockTabStackView
        stack={{ ...STACK, panelIds: ['p1'] }}
        zone="center"
        getPanel={id => PANELS[id]}
        getPanelTitle={id => PANELS[id].title}
        renderPanel={() => <div>Docked terminal</div>}
      />
    </DockStoreProvider>,
  ))

  expect(host.querySelector('[data-dock-stack-id="stack-1"]')?.textContent).toContain('Docked terminal')
})

test('T-U-060 recolours the needs-input outline on the DockTabStack and its tab to the needs-input token', () => {
  const outline = (element: HTMLElement | null) => element?.style.outline ?? ''
  const renderStack = () => {
    const stackRoot = createRoot(host)
    act(() => stackRoot.render(<DockStoreProvider store={createDockStore()}><DockTabStackView stack={{ ...STACK, panelIds: ['p1'] }} zone="center" getPanel={id => PANELS[id]} getPanelTitle={id => PANELS[id].title} renderPanel={() => <div>Body</div>} /></DockStoreProvider>))
    return stackRoot
  }
  root = renderStack()
  expect(outline(host.querySelector<HTMLElement>('[data-dock-stack-id="stack-1"]'))).toBe('')
  act(() => root.unmount())
  agentFixture.info = { p1: { state: 'waitingForInput' } }
  root = renderStack()
  expect(outline(host.querySelector<HTMLElement>('[data-dock-stack-id="stack-1"]'))).toBe('2px solid var(--status-needs-input)')
  expect(host.querySelector<HTMLElement>('[data-window-title="p1"]')?.style.boxShadow).toBe('inset 0 0 0 2px var(--status-needs-input)')
})

describe('an artifact viewer whose artifact is gone (REQ-006.4)', () => {
  const viewers = {
    gone: { id: 'gone', type: 'artifact', title: 'Vendor comparison', x: 0, y: 0, width: 400, height: 300 } as unknown as PanelState,
    other: { id: 'other', type: 'artifact', title: 'Launch checklist', x: 0, y: 0, width: 400, height: 300 } as unknown as PanelState,
  }
  const glyph = (panelId: string) => host.querySelector<HTMLElement>(`[data-tab-panel-id="${panelId}"] span.shrink-0`)!
  afterEach(async () => { (await import('../artifacts/missingPanels')).useMissingArtifactPanels.setState({ ids: {} }) })

  it('T-U-018 the active tab of a deleted artifact has a muted glyph, not the artifact colour; it gets the colour back once found', async () => {
    const { useMissingArtifactPanels } = await import('../artifacts/missingPanels')
    expect(PANEL_REGISTRY.artifact.tintClass).not.toBe('text-muted')
    root = renderBar(host, noop, viewers)
    // Present: the active tab carries the artifact colour.
    expect(glyph('gone').className).toContain(PANEL_REGISTRY.artifact.tintClass)
    act(() => { useMissingArtifactPanels.getState().set('gone', true) })
    expect(glyph('gone').className).toContain('text-muted')
    expect(glyph('gone').className).not.toContain(PANEL_REGISTRY.artifact.tintClass)
    act(() => { useMissingArtifactPanels.getState().set('gone', false) })
    expect(glyph('gone').className).toContain(PANEL_REGISTRY.artifact.tintClass)
  })
})
