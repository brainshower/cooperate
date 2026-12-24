import { beforeEach, describe, expect, vi, it } from 'vitest'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  sendToWindow: vi.fn(),
  source: { id: 42 },
  main: { id: 7 },
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => unknown) => h.handlers.set(channel, handler)),
    on: vi.fn(),
  },
}))
vi.mock('../windowRegistry', () => ({
  windowFromEvent: () => h.source,
  getWindowWorkspaceId: (id: number) => id === 42 ? 'workspace-from-registry' : undefined,
  getMainWindowForWorkspace: (id: string) => id === 'workspace-from-registry' ? h.main : undefined,
  sendToWindow: h.sendToWindow,
  closeWindowsForWorkspace: vi.fn(),
}))
vi.mock('../windows/fullscreen', () => ({ anyWindowFullscreen: () => false }))

import { registerWindowControlHandlers } from './windowControls'

beforeEach(() => {
  h.handlers.clear()
  h.sendToWindow.mockClear()
})

describe('detached workspace-search pin routing', () => {
  it('stamps the sender registry workspace and forwards to its main window', async () => {
    registerWindowControlHandlers()
    const handler = h.handlers.get('workspaceSearch:pinToMain')
    expect(handler).toBeTypeOf('function')

    await handler?.({ sender: {} }, { query: 'renewal' })

    expect(h.sendToWindow).toHaveBeenCalledWith(7, 'workspaceSearch:pinFromDock', {
      workspaceId: 'workspace-from-registry',
      query: 'renewal',
    })
  })

  it('forwards the submitted mode and filters with the results, and nothing the renderer did not send', async () => {
    registerWindowControlHandlers()
    const handler = h.handlers.get('workspaceSearch:pinToMain')!
    const results = { hits: [{ path: '/ws/notes.txt', section: 'l1', sectionLabel: 'L1', snippet: 'negotiation exactneedle', line: 1 }], stats: { indexed: 1, total: 1, failed: 0, failures: [] } }
    await handler({ sender: {} }, {
      query: 'exactneedle', results, mode: 'text', includes: ['*.txt'], excludes: [], isRegex: false, matchCase: true, wholeWord: false, respectIgnore: false,
      unknownField: 'dropped',
    })
    expect(h.sendToWindow).toHaveBeenLastCalledWith(7, 'workspaceSearch:pinFromDock', {
      workspaceId: 'workspace-from-registry',
      query: 'exactneedle', results, mode: 'text', includes: ['*.txt'], excludes: [], isRegex: false, matchCase: true, wholeWord: false, respectIgnore: false,
    })
    // A ranked pin with no filters forwards the mode alone.
    await handler({ sender: {} }, { query: 'renewal', mode: 'ranked' })
    expect(h.sendToWindow).toHaveBeenLastCalledWith(7, 'workspaceSearch:pinFromDock', { workspaceId: 'workspace-from-registry', query: 'renewal', mode: 'ranked' })
  })
})
