// Electron preload — renderer bridge, IPC calls and event forwarding.
// NO-TRACE: General bridge behaviour predates the panel links test plan.
// @vitest-environment jsdom
// Test Plan: panel-links §4.1
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ElectronAPI } from '../shared/electron-api'
import {
  AGENT_FILES_CHANGED,
  DIALOG_SAVE_FILE,
  DIALOG_TERMINAL_LINK_OPEN,
  FS_ALLOW_CLICKED_FILE,
  MENU_POPUP_BAR_ITEM,
  TERMINAL_DATA,
  TERMINAL_RESIZE,
} from '../shared/ipc-channels'

type IpcListener = (event: unknown, ...args: unknown[]) => void

const electron = vi.hoisted(() => {
  const listeners = new Map<string, Set<IpcListener>>()
  const on = vi.fn((channel: string, listener: IpcListener) => {
    const channelListeners = listeners.get(channel) ?? new Set<IpcListener>()
    channelListeners.add(listener)
    listeners.set(channel, channelListeners)
  })
  const removeListener = vi.fn((channel: string, listener: IpcListener) => {
    listeners.get(channel)?.delete(listener)
  })

  return {
    exposeInMainWorld: vi.fn(),
    getPathForFile: vi.fn(),
    invoke: vi.fn(),
    listeners,
    on,
    removeListener,
    send: vi.fn(),
    sendSync: vi.fn(),
    setZoomFactor: vi.fn(),
  }
})

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: {
    invoke: electron.invoke,
    on: electron.on,
    removeListener: electron.removeListener,
    send: electron.send,
    sendSync: electron.sendSync,
  },
  webFrame: { setZoomFactor: electron.setZoomFactor },
  webUtils: { getPathForFile: electron.getPathForFile },
}))

let api: ElectronAPI

function emit(channel: string, ...args: unknown[]): void {
  for (const listener of [...(electron.listeners.get(channel) ?? [])]) {
    listener({ sender: 'main' }, ...args)
  }
}

beforeAll(async () => {
  await import('./index')
  api = electron.exposeInMainWorld.mock.calls[0][1] as ElectronAPI
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('electronAPI preload bridge', () => {
  it('T-U-122 the bridge offers no catalog, catalog source, sideload, enable or catalog install call', () => {
    const keys = Object.keys(api)
    // What Settings → Extensions and the panels use is there.
    for (const kept of ['extensionList', 'extensionInstalled', 'extensionRemove', 'extensionApprovalAnswer', 'extensionProxyUrl']) expect(keys, kept).toContain(kept)
    for (const gone of ['extensionEnable', 'extensionDisable', 'extensionAddSideload', 'extensionRemoveSideload', 'extensionCatalogRefresh', 'extensionInstall', 'extensionUninstall',
      'extensionReinstall', 'extensionUpdate', 'extensionAddCatalogSource', 'extensionRemoveCatalogSource', 'extensionCatalogSources']) expect(keys, gone).not.toContain(gone)
    expect(keys.filter(key => key.startsWith('extension') && /catalog|sideload/i.test(key))).toStrictEqual([])
  })

  it('forwards invoke arguments and returns the original IPC promise', () => {
    const ipcResult = Promise.resolve('done')
    electron.invoke.mockReturnValueOnce(ipcResult)

    const result = api.terminalResize('terminal-1', 120, 40)

    expect(electron.invoke).toHaveBeenCalledWith(TERMINAL_RESIZE, 'terminal-1', 120, 40)
    expect(result).toBe(ipcResult)
  })

  it('T-U-028 a clicked link\'s file outside the workspace is sent as the user\'s click only during one', () => {
    // Panel Links REQ-008 (panel-links §4.1).
    const activation = { isActive: true }
    vi.stubGlobal('navigator', { userActivation: activation })
    try {
      void api.fsAllowClickedFile('/Volumes/Sites/a.md', 'ws')
      expect(electron.invoke).toHaveBeenLastCalledWith(FS_ALLOW_CLICKED_FILE, '/Volumes/Sites/a.md', 'ws', true)
      activation.isActive = false
      void api.fsAllowClickedFile('/Volumes/Sites/a.md', 'ws')
      expect(electron.invoke).toHaveBeenLastCalledWith(FS_ALLOW_CLICKED_FILE, '/Volumes/Sites/a.md', 'ws', false)
      vi.stubGlobal('navigator', {})
      void api.fsAllowClickedFile('/Volumes/Sites/a.md', 'ws')
      expect(electron.invoke).toHaveBeenLastCalledWith(FS_ALLOW_CLICKED_FILE, '/Volumes/Sites/a.md', 'ws', false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps transformed dialog and menu payloads on their wire contracts', () => {
    api.saveFileDialog()
    api.promptTerminalLinkOpen('https://example.test/docs')
    api.popupAppMenu(2, 18, 34)

    expect(electron.invoke.mock.calls).toStrictEqual([
      [DIALOG_SAVE_FILE, {}],
      [DIALOG_TERMINAL_LINK_OPEN, { url: 'https://example.test/docs' }],
      [MENU_POPUP_BAR_ITEM, { index: 2, x: 18, y: 34 }],
    ])
  })

  it('isolates subscriptions and removes only the listener being unsubscribed', () => {
    const first = vi.fn()
    const second = vi.fn()
    const unsubscribeFirst = api.onTerminalData(first)
    const unsubscribeSecond = api.onTerminalData(second)

    emit(TERMINAL_DATA, 'terminal-1', 'hello')
    expect(first).toHaveBeenCalledWith('terminal-1', 'hello')
    expect(second).toHaveBeenCalledWith('terminal-1', 'hello')

    unsubscribeFirst()
    emit(TERMINAL_DATA, 'terminal-1', ' again')

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenLastCalledWith('terminal-1', ' again')
    expect(electron.listeners.get(TERMINAL_DATA)).toHaveLength(1)

    unsubscribeSecond()
    expect(electron.listeners.get(TERMINAL_DATA)).toHaveLength(0)
  })

  it('forwards Pi file invalidations and removes their subscription', () => {
    const listener = vi.fn()
    const unsubscribe = api.onAgentFilesChanged(listener)
    const event = { workspaceId: 'ws', runtimeId: 'remote', paths: ['cooperate-runtime://remote/docs/notes.md'] }
    emit(AGENT_FILES_CHANGED, event)
    expect(listener).toHaveBeenCalledExactlyOnceWith(event)
    unsubscribe()
    emit(AGENT_FILES_CHANGED, event)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('delegates dropped-file path lookup to Electron webUtils', () => {
    const file = { name: 'notes.txt' } as File
    electron.getPathForFile.mockReturnValue('/tmp/notes.txt')

    expect(api.getPathForFile(file)).toBe('/tmp/notes.txt')
    expect(electron.getPathForFile).toHaveBeenCalledWith(file)
  })

  it.each([
    [0.25, 0.5],
    [1.25, 1.25],
    [3, 2],
    [Number.NaN, 1],
  ])('clamps UI scale %s to %s', (input, expected) => {
    api.setUiScale(input)

    expect(electron.setZoomFactor).toHaveBeenCalledWith(expected)
  })
})
