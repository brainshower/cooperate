// PPTX Presentations REQ-002 AC4: a remote workspace's decks are read and written
// through its runtime's file API, never the local disk. Test Plan §4.1.2 (T-U-009).
import { describe, expect, it, vi } from 'vitest'

const remoteFile = vi.hoisted(() => ({
  readBinary: vi.fn(async (_path: string, _access: unknown) => Buffer.from('deck bytes')),
  writeBinary: vi.fn(async (_path: string, _data: Buffer, _access: unknown) => undefined),
  stat: vi.fn(async (path: string) => { if (path.endsWith('missing.pptx')) throw new Error('ENOENT'); return {} }),
  mkdir: vi.fn(async (_path: string, _access: unknown) => undefined),
}))

vi.mock('../workspaceManager', () => ({
  getWorkspaceInfo: (id: string) => id === 'ws-remote' ? { rootPath: 'cooperate-runtime://srv_1/home/me/ws' } : null,
}))
vi.mock('../runtime/runtimeManager', () => ({
  resolveLocator: (locator: string) => {
    if (!locator.startsWith('cooperate-runtime://srv_1')) throw new Error('only the remote runtime in this test')
    return { runtime: { file: remoteFile }, path: locator.replace('cooperate-runtime://srv_1', ''), runtimeId: 'srv_1' }
  },
}))
const windows = vi.hoisted(() => ({
  panels: [] as Array<{ panelId: string; type: string; workspaceId: string; filePath?: string; ownerWindowId: number }>,
  list: [] as Array<{ id: number; type: string; webContents: { id: number }; isDestroyed: () => boolean }>,
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => windows.panels }))
vi.mock('../windowRegistry', () => ({
  getWindow: (id: number) => windows.list.find(w => w.id === id) ?? null,
  listWindows: () => windows.list,
  getWindowType: (id: number) => windows.list.find(w => w.id === id)?.type,
}))

const { workspaceEnv, runPptxMethod, reloadDocumentPanels } = await import('./pptxHost')

describe('remote workspace files (REQ-002 AC4)', () => {
  it('T-U-009 reads, checks, writes and makes folders through the remote runtime, scoped to the workspace', async () => {
    const env = workspaceEnv('ws-remote')!
    expect(env.root).toBe('/home/me/ws')
    expect(new TextDecoder().decode(await env.files.readBinary('/home/me/ws/decks/a.pptx'))).toBe('deck bytes')
    expect(remoteFile.readBinary).toHaveBeenCalledWith('/home/me/ws/decks/a.pptx', { scopeId: 'ws-remote' })
    await expect(env.files.exists('/home/me/ws/decks/a.pptx')).resolves.toBe(true)
    await expect(env.files.exists('/home/me/ws/decks/missing.pptx')).resolves.toBe(false)
    await env.files.writeBinary('/home/me/ws/decks/b.pptx', new Uint8Array([1, 2]))
    expect(remoteFile.writeBinary).toHaveBeenCalledWith('/home/me/ws/decks/b.pptx', Buffer.from([1, 2]), { scopeId: 'ws-remote' })
    await env.files.mkdir('/home/me/ws/.cooperate/slides')
    expect(remoteFile.mkdir).toHaveBeenCalledWith('/home/me/ws/.cooperate/slides', { scopeId: 'ws-remote' })
  })

  it('T-U-009 paths go back to the agent as locators of the remote runtime, and other runtimes\' locators are not this workspace\'s', () => {
    const env = workspaceEnv('ws-remote')!
    expect(env.toLocator('/home/me/ws/decks/a.pdf')).toBe('cooperate-runtime://srv_1/home/me/ws/decks/a.pdf')
    expect(env.fromLocator('cooperate-runtime://srv_1/home/me/ws/decks/a.pdf')).toBe('/home/me/ws/decks/a.pdf')
    expect(env.fromLocator('/Users/me/local.pptx')).toBeNull()
  })

  it('a call for a workspace that is not open is refused, not run against the local disk', async () => {
    const result = await runPptxMethod('cate.pptx.outline', { path: 'a.pptx' }, { workspaceId: 'gone', actorId: null, caller: 'cli', invoke: vi.fn(), forwardToMain: vi.fn() })
    expect(result).toMatchObject({ ok: false, code: 'pptx/outside-workspace' })
  })
})

describe('cate.document.reload by path (REQ-016 AC2)', () => {
  const win = (id: number, type: string) => ({ id, type, webContents: { id: id * 10 }, isDestroyed: () => false })

  it('panels in main\'s list are reloaded by id; a just-opened panel not in it yet is found by asking the windows by path', async () => {
    windows.list = [win(1, 'main'), win(2, 'dock'), win(3, 'navigator')]
    windows.panels = [{ panelId: 'p1', type: 'document', workspaceId: 'ws', filePath: '/ws/deck.pdf', ownerWindowId: 1 }]
    const forward = vi.fn(async (_wc: unknown, args: Record<string, unknown>) => ({ reloaded: Array.isArray(args.panelIds) && args.panelIds.length ? args.panelIds.length : 1 }))
    await expect(reloadDocumentPanels('ws', { path: '/ws/deck.pdf', page: 2 }, forward)).resolves.toStrictEqual({ reloaded: 1 })
    expect(forward).toHaveBeenCalledTimes(1)
    expect(forward).toHaveBeenCalledWith({ id: 10 }, { panelIds: ['p1'], page: 2 })

    // Not in the list yet: each main and dock window is asked by path; the navigator is not.
    windows.panels = []
    forward.mockClear()
    await expect(reloadDocumentPanels('ws', { path: '/ws/deck.pdf' }, forward)).resolves.toStrictEqual({ reloaded: 2 })
    expect(forward.mock.calls.map(([wc, args]) => [(wc as { id: number }).id, args])).toStrictEqual([[10, { panelIds: [], path: '/ws/deck.pdf' }], [20, { panelIds: [], path: '/ws/deck.pdf' }]])

    // By panel id, there is no path fallback.
    forward.mockClear()
    await expect(reloadDocumentPanels('ws', { panelId: 'gone' }, forward)).resolves.toStrictEqual({ reloaded: 0 })
    expect(forward).not.toHaveBeenCalled()
  })
})

