// Going to an open workspace from the chooser — Phase 23.4 (Remote Works Like Local REQ-026 AC5)
// Test Plan: remote-works-like-local §4.5.6
// An "Open now" row chosen: the chooser goes; one open here is selected here; one open in
// another window is named alone in the open request, and main has that window show it and
// brings it forward. The selection and main's answer are stood in for; main's bringing
// forward is T-U-23.4.36 and T-E-23.4.15.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChooserRowModel } from './chooserModel'

const owned = vi.hoisted(() => new Set<string>())
vi.mock(import('../lib/workspace/mainWorkspaceOwnership'), () => ({
  ownsMainWorkspace: (id: string) => owned.has(id),
  ownMainWorkspace: (id: string) => owned.add(id),
  forgetMainWorkspace: (id: string) => owned.delete(id),
}))

const { goToOpen } = await import('./ChooserSurface')
const { useChooserStore } = await import('./chooserStore')
const { useAppStore } = await import('../stores/appStore')

const row = (rootPath: string, openHere = false): ChooserRowModel => ({
  key: rootPath, kind: 'local', name: rootPath.split('/').pop()!, canvases: [], open: true, ...(openHere ? { openHere } : {}),
  entry: { kind: 'history', rootPath }, remove: { kind: 'history', rootPath }, rootPath,
})

let selectWorkspace: ReturnType<typeof vi.fn>
let launchShowing: ReturnType<typeof vi.fn>
let workspacesOpen: ReturnType<typeof vi.fn>
const initial = useAppStore.getState()

beforeEach(() => {
  owned.clear()
  selectWorkspace = vi.fn(async () => {})
  launchShowing = vi.fn()
  workspacesOpen = vi.fn(async () => ({ plan: null, newWindows: 0, failures: [] }))
  useAppStore.setState({
    workspaces: [
      { id: 'ws-here', name: 'here', rootPath: '/work/here', panels: {} },
      { id: 'ws-there', name: 'there', rootPath: '/work/there', panels: {} },
    ] as unknown as ReturnType<typeof useAppStore.getState>['workspaces'],
    selectWorkspace: selectWorkspace as unknown as ReturnType<typeof useAppStore.getState>['selectWorkspace'],
  })
  Object.assign(window, {
    electronAPI: {
      ...(window as unknown as { electronAPI?: object }).electronAPI,
      chooserLaunchShowing: launchShowing,
      workspacesOpen,
    },
  })
})

afterEach(() => {
  useAppStore.setState(initial, true)
  useChooserStore.setState({ mode: null, step: 'list' })
})

describe('T-I-23.4.32 going to an open workspace', () => {
  it('open in this window: the chooser closes and it shows here; nothing is opened', async () => {
    useChooserStore.getState().show('mid-session')
    await goToOpen(row('/work/here', true), 'mid-session')
    expect(useChooserStore.getState().mode).toBeNull()
    expect(selectWorkspace).toHaveBeenCalledWith('ws-here')
    expect(workspacesOpen).not.toHaveBeenCalled()
  })

  it('open in another window: the chooser closes and main is asked for it alone; this window selects nothing', async () => {
    useChooserStore.getState().show('mid-session')
    await goToOpen(row('/work/there'), 'mid-session')
    expect(useChooserStore.getState().mode).toBeNull()
    expect(workspacesOpen).toHaveBeenCalledWith({ entries: [{ kind: 'history', rootPath: '/work/there' }], target: 'this-window' })
    expect(selectWorkspace).not.toHaveBeenCalled()
  })

  it('at launch, its window came forward: this window, still with nothing, shows its chooser again', async () => {
    useChooserStore.getState().show('launch')
    launchShowing.mockClear()
    await goToOpen(row('/work/there'), 'launch')
    expect(workspacesOpen).toHaveBeenCalledWith({ entries: [{ kind: 'history', rootPath: '/work/there' }], target: 'launch' })
    expect(useChooserStore.getState().mode).toBe('launch')
    expect(launchShowing).not.toHaveBeenCalledWith(false)
  })

  it('at launch, its window had closed meanwhile so it opened here: the chooser stays gone', async () => {
    useChooserStore.getState().show('launch')
    workspacesOpen.mockImplementation(async () => { owned.add('ws-there'); return { plan: null, newWindows: 0, failures: [] } })
    await goToOpen(row('/work/there'), 'launch')
    expect(useChooserStore.getState().mode).toBeNull()
    expect(launchShowing).toHaveBeenLastCalledWith(false)
  })
})
