// The chooser at launch — Phase 23.4 (Remote Works Like Local REQ-021 AC3 to AC6)
// Test Plan: remote-works-like-local §4.5.1
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { windowStart, type ChooserData } from '../shared/workspaceChooser'
import { launchChooserShowing, noteClosedAtChooser, setLaunchChooserShowing, takeClosedAtChooser } from '../main/lifecycle/launchChooser'
import { decideAllWindowsClosed } from '../main/lifecycle/keepRunning'
import { ChooserHost } from './chooser/ChooserSurface'
import { useChooserStore } from './chooser/chooserStore'
import { useAppStore } from './stores/appStore'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const EMPTY: ChooserData = { history: [], sessions: [], servers: [], open: [] }

let host: HTMLDivElement
let root: Root
let launchShowing: ReturnType<typeof vi.fn>

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  launchShowing = vi.fn()
  Object.assign(window, {
    electronAPI: {
      ...(window as unknown as { electronAPI?: object }).electronAPI,
      chooserData: vi.fn(async () => EMPTY),
      chooserRefreshServers: vi.fn(async () => {}),
      onChooserServerList: vi.fn(() => () => {}),
      chooserLaunchShowing: launchShowing,
      workspacesOpen: vi.fn(async () => ({ plan: null, newWindows: 0, failures: [] })),
      getAppMenuBarItems: vi.fn(async () => []),
      onFullscreenChange: vi.fn(() => () => {}),
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useChooserStore.setState({ mode: null })
})

describe('the chooser at launch', () => {
  it('T-I-23.4.17 a window that starts the session shows the chooser and never an untitled workspace (AC6)', () => {
    expect(windowStart({ restoreAll: true, hasPlan: false, launch: 'chooser', workspacesHeld: 0 })).toBe('chooser')
  })

  it('T-I-23.4.17 a copy still holding workspaces with no window brings them back; a window made for a plan opens that', () => {
    expect(windowStart({ restoreAll: true, hasPlan: false, launch: 'chooser', workspacesHeld: 2 })).toBeUndefined()
    expect(windowStart({ restoreAll: true, hasPlan: true, launch: 'chooser', workspacesHeld: 0 })).toBeUndefined()
    expect(windowStart({ restoreAll: false, hasPlan: false, launch: 'chooser', workspacesHeld: 0 })).toBeUndefined()
  })

  it('T-I-23.4.17 closing the launch chooser leaves CoOperate running with no window (AC4); otherwise the last window\'s close still quits', () => {
    setLaunchChooserShowing(7, true)
    expect(launchChooserShowing(7)).toBe(true)
    noteClosedAtChooser(7)
    expect(launchChooserShowing(7)).toBe(false)
    // window-all-closed: kept running though nothing asked to keep it.
    expect(takeClosedAtChooser()).toBe(true)
    // Read once: a later close of a workspace window quits as before.
    expect(takeClosedAtChooser()).toBe(false)
    expect(decideAllWindowsClosed({ keepAppWithoutWindows: false })).toBe('quit')
  })

  it('T-I-23.4.17 a window that opened what it chose no longer counts as the launch chooser', () => {
    setLaunchChooserShowing(8, true)
    setLaunchChooserShowing(8, false)
    expect(launchChooserShowing(8)).toBe(false)
  })

  // Requirement: REQ-021: When history is empty, the chooser shall offer New workspace, Open existing workspace and Add a server without creating a workspace.
  it('T-I-23.4.17 first launch shows with no workspace made (AC3, INV-09), and tells main the window shows the launch chooser', async () => {
    const before = useAppStore.getState().workspaces.length
    await act(async () => {
      root.render(<ChooserHost />)
      useChooserStore.getState().show('launch')
    })
    await act(async () => { await Promise.resolve() })
    const page = document.querySelector('[data-chooser-step="first-launch"]')
    expect(page).not.toBeNull()
    expect(page!.textContent).toContain('Open a workspace')
    expect([...page!.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual([
      'New workspace…',
      'Open existing workspace…',
      'Add a server…',
    ])
    expect(useAppStore.getState().workspaces).toHaveLength(before)
    expect(launchShowing).toHaveBeenCalledWith(true)
    // Esc at launch does nothing.
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(document.querySelector('[data-chooser-step="first-launch"]')).not.toBeNull()
  })
})
