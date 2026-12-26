// @vitest-environment jsdom
// Navigation Consolidation, phase 2: ⇧⌘X through runAction.
// It opens Files when collapsed, collapses it when open, and shows the
// sidebar (and the section, if hidden) first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn(), disposeWorkspace: vi.fn() },
}))
vi.mock('../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import { DEFAULT_NAV_SIDEBAR, sectionsForRoot } from '../../shared/navSidebar'
import { runAction } from '../lib/runAction'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { flushNavSave, useNavStore } from './navStore'

const ROOT = '/repo-x'
const filesOpen = (root = ROOT) => sectionsForRoot(useNavStore.getState().nav, root, useSettingsStore.getState().showFileExplorerOnLaunch).files.open

// A delayed save must not outlive the test.
afterEach(flushNavSave)

beforeEach(() => {
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI,
    navSidebarSet: vi.fn(async () => {}),
  }
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'ws', color: '', rootPath: ROOT, panels: {} }, { id: 'other', name: 'other', color: '', rootPath: '/other-x', panels: {} }] } as never)
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: {} }, loaded: true })
  useUIStore.setState({ leftSidebarHidden: false })
  useSettingsStore.setState({ showFileExplorerOnLaunch: false })
})

describe('⇧⌘X (toggleFileExplorer)', () => {
  it('opens Files when it is collapsed', async () => {
    expect(filesOpen()).toBe(false)
    await runAction('toggleFileExplorer')
    expect(filesOpen()).toBe(true)
    expect(useUIStore.getState().leftSidebarHidden).toBe(false)
  })

  it('collapses Files when it is open and in view, and opens it again on the next press', async () => {
    useNavStore.getState().setSectionOpen(ROOT, 'files', true)
    await runAction('toggleFileExplorer')
    expect(filesOpen()).toBe(false)
    await runAction('toggleFileExplorer')
    expect(filesOpen()).toBe(true)
  })

  it('with the sidebar hidden, shows it and opens Files (even if Files was already open)', async () => {
    useNavStore.getState().setSectionOpen(ROOT, 'files', true)
    useUIStore.setState({ leftSidebarHidden: true })
    await runAction('toggleFileExplorer')
    expect(useUIStore.getState().leftSidebarHidden).toBe(false)
    // Out of view, so it is not a "collapse" press.
    expect(filesOpen()).toBe(true)
  })

  it('with the sidebar hidden and Files collapsed, shows the sidebar with Files open', async () => {
    useUIStore.setState({ leftSidebarHidden: true })
    await runAction('toggleFileExplorer')
    expect(useUIStore.getState().leftSidebarHidden).toBe(false)
    expect(filesOpen()).toBe(true)
  })

  it('brings back a hidden Files section and opens it', async () => {
    useNavStore.getState().setSectionOpen(ROOT, 'files', true)
    useNavStore.getState().setHidden('files', true)
    await runAction('toggleFileExplorer')
    expect(useNavStore.getState().nav.hidden).not.toContain('files')
    expect(filesOpen()).toBe(true)
  })

  it('acts on the selected workspace only', async () => {
    await runAction('toggleFileExplorer')
    expect(filesOpen(ROOT)).toBe(true)
    expect(filesOpen('/other-x')).toBe(false)
  })

  it('with "show files on launch" on, a new workspace counts as open, so the press collapses it', async () => {
    useSettingsStore.setState({ showFileExplorerOnLaunch: true })
    expect(filesOpen()).toBe(true)
    await runAction('toggleFileExplorer')
    expect(filesOpen()).toBe(false)
  })

  it('a workspace with no folder still toggles without throwing', async () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', name: 'ws', color: '', rootPath: '', panels: {} }] } as never)
    await expect(runAction('toggleFileExplorer')).resolves.toBeUndefined()
    expect(filesOpen('')).toBe(true)
  })
})
