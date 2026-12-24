// @vitest-environment jsdom
// Saved layouts follow the workspace in front and its join (Always-On Server Phase B,
// REQ-022 AC1, Parked 27 A). Test Plan §4.6, T-U-23.2.20 (saved layouts part):
// always-on-server
//
// A window lists its saved layouts again (so its dialog, empty canvas and the Layouts
// menu show the right list) when the workspace in front changes, when the join of a
// workspace already in front comes up or drops, and when its server's list changes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installSavedLayoutsFollower } from './layouts'
import { useAppStore } from '../stores/appStore'
import { setServedSettings } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'

let changed: (() => void) | null = null
let stop: () => void = () => {}

beforeEach(() => {
  changed = null
  setServedSettings(null)
  useAppStore.setState({ selectedWorkspaceId: 'ws-joined' })
  Object.assign(window, { electronAPI: {
    layoutList: vi.fn(async () => []),
    onSavedLayoutsChanged: vi.fn((callback: () => void) => { changed = callback; return () => { changed = null } }),
  } })
  stop = installSavedLayoutsFollower()
})
afterEach(() => { stop(); setServedSettings(null) })

const view = (reachable: boolean) => ({ workspaceId: 'ws-joined', serverId: 'srv_home', serverName: 'home-mac', values: {}, overrides: {}, reachable })

describe('T-U-23.2.20 saved layouts follow the front workspace and its join', () => {
  it('the join of the workspace in front coming up, then dropping, lists again (its server\'s list)', () => {
    const before = useUIStore.getState().layoutsVersion
    setServedSettings(view(true))
    expect(window.electronAPI.layoutList).toHaveBeenLastCalledWith('ws-joined')
    setServedSettings(view(false))
    expect(window.electronAPI.layoutList).toHaveBeenCalledTimes(2)
    // The same view again changes nothing.
    setServedSettings(view(false))
    expect(window.electronAPI.layoutList).toHaveBeenCalledTimes(2)
    expect(useUIStore.getState().layoutsVersion).toBe(before + 2)
  })

  it('another workspace in front, or the server\'s list changing, lists again; after stop nothing does', () => {
    useAppStore.setState({ selectedWorkspaceId: 'ws-local' })
    expect(window.electronAPI.layoutList).toHaveBeenLastCalledWith('ws-local')
    changed!()
    expect(window.electronAPI.layoutList).toHaveBeenCalledTimes(2)
    stop()
    stop = () => {}
    useAppStore.setState({ selectedWorkspaceId: 'ws-joined' })
    expect(window.electronAPI.layoutList).toHaveBeenCalledTimes(2)
  })
})
