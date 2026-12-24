// @vitest-environment jsdom
// Workspace badges — titles and colors in the sidebar list.
// NO-TRACE: Workspace badge appearance in the sidebar workspace list.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    entries: () => [], ptyIdForPanel: () => null, panelIdForPty: () => null, workspaceIdForPty: () => undefined,
    dispose: vi.fn(), release: vi.fn(), disposeWorkspace: vi.fn(), has: () => false, getEntry: () => undefined,
  },
}))

import type { WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { usePauseStore } from '../stores/pauseStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { WindowWorkspaces } from './WindowWorkspaces'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initialApp = useAppStore.getState()
let host: HTMLDivElement
let root: Root
const workspace = (id: string, extra: Partial<WorkspaceState> = {}) => ({
  id, name: id, color: '', rootPath: `/tmp/${id}`, rootPathError: null, isRootPathPending: false, worktrees: [], panels: {}, ...extra,
}) as unknown as WorkspaceState
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const badge = (id: string) => $(`[data-nav-workspace-id="${id}"] [data-workspace-badge]`)!

async function open(workspaces: WorkspaceState[], selected = workspaces[0].id) {
  useAppStore.setState({ workspaces, selectedWorkspaceId: selected } as never)
  await act(async () => {
    function Header() {
      const workspace = useAppStore(state => state.workspaces.find(item => item.id === selected))
      return <WindowWorkspaces workspace={workspace} navigator={false} />
    }
    root.render(<Header />)
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.setItem('nav.workspaces.expanded', 'true')
  useWindowPanelStore.setState({ panels: [] })
  usePauseStore.setState({ workspaces: {} })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    isE2E: false, showContextMenu: vi.fn(async () => null),
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  sessionStorage.removeItem('nav.workspaces.expanded')
  useAppStore.setState(initialApp, true)
})

describe('color badge', () => {
  it("shows each workspace's own color and the first letter of its name", async () => {
    await open([workspace('alpha', { color: '#ff0000' }), workspace('beta', { color: '#00ff00' })])
    expect(badge('alpha').style.background).toBe('rgb(255, 0, 0)')
    expect(badge('beta').style.background).toBe('rgb(0, 255, 0)')
    expect(badge('alpha').textContent).toBe('A')
    expect(badge('beta').textContent).toBe('B')
  })

  it('a workspace with no color gets the neutral badge', async () => {
    await open([workspace('plain')])
    expect(badge('plain').style.background).toBe('var(--surface-5)')
  })

  it('the current row is tinted with its color; other rows are not', async () => {
    await open([workspace('alpha', { color: '#ff0000' }), workspace('beta', { color: '#00ff00' })])
    expect($('[data-nav-workspace-id="alpha"]')!.parentElement!.style.background).toContain('rgb(255, 0, 0)')
    expect($('[data-nav-workspace-id="beta"]')!.parentElement!.style.background).toBe('')
  })

  it('a color change shows on the badge right away', async () => {
    await open([workspace('alpha', { color: '#ff0000' })])
    act(() => useAppStore.setState({ workspaces: [workspace('alpha', { color: '#0000ff' })] } as never))
    expect(badge('alpha').style.background).toBe('rgb(0, 0, 255)')
  })
})
