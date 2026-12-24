// T-U-23.4.32 — the saved website sign-ins of a joined workspace are its server's (Remote Works
// Like Local REQ-038 AC1–AC3): with a joined workspace in front, the password page's list, import,
// remove and clear go to the server's `browserSignIns` service; a fill on a page running on the
// server uses the server's store there; this computer's store is neither shown nor changed.
// Test Plan: remote-works-like-local §4.6.1
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageError } from '../../shared/i18n/messageError'
import { createBrowserSignInsService, type ServedBrowserSignIns, type SignInRow } from './browserSignInsServed'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  picked: [] as string[],
  route: 'joined' as 'joined' | 'older' | 'local',
  inControl: true,
  // This computer's own store: must stay untouched for a joined workspace.
  local: {
    list: vi.fn(async () => [{ id: 'here-1', origin: 'https://here.example', username: 'me-here' }]),
    profiles: vi.fn(async () => ({ directImportSupported: true, secureStorageAvailable: true, profiles: [{ id: 'Default', name: 'Person 1' }], importedCount: 1 })),
    remove: vi.fn(async () => {}),
    clear: vi.fn(async () => {}),
    importCsv: vi.fn(async () => ({ imported: 1, skipped: 0, total: 1 })),
    importProfile: vi.fn(async () => ({ imported: 1, skipped: 0, total: 1 })),
    suggestions: vi.fn(async () => []),
    forFill: vi.fn(async () => null),
  },
  ask: null as null | ((method: string, args: unknown[]) => Promise<unknown>),
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => h.handlers.set(channel, handler) },
  dialog: { showOpenDialog: async () => ({ canceled: !h.picked.length, filePaths: h.picked }) },
}))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../ipc/browserControl', () => ({ resolveBrowserGuest: () => ({ id: 7, getURL: () => 'https://here.example/login' }) }))
vi.mock('../browser/agentBrowser', () => ({ agentBrowserService: { fillCredential: vi.fn(async () => ({ ok: true })) } }))
vi.mock('../browser/browserCredentials', () => ({
  getBrowserCredentials: h.local.list,
  getBrowserCredentialProfiles: h.local.profiles,
  removeBrowserCredential: h.local.remove,
  clearBrowserCredentials: h.local.clear,
  importChromePasswordCsv: h.local.importCsv,
  importChromePasswords: h.local.importProfile,
  getCredentialSuggestions: h.local.suggestions,
  getCredentialForFill: h.local.forFill,
  // What this computer holds, read to be kept on the server.
  readChromePasswordCsv: async () => ({ rows: [{ origin: 'https://mail.example', signonRealm: '', username: 'sam', usernameElement: '', passwordElement: '', password: 'made-up-pass-1' }], skipped: 1 }),
  readChromeProfilePasswords: async () => ({ rows: [{ origin: 'https://shop.example', signonRealm: '', username: 'sam', usernameElement: 'user', passwordElement: 'pass', password: 'made-up-pass-2' }], skipped: 0 }),
}))
vi.mock('./workspaceDataRoute', () => ({
  servedAsk: (workspaceId: string) => {
    if (workspaceId !== 'ws-joined' || h.route === 'local') return null
    if (h.route === 'older') return async () => { throw new MessageError({ key: 'main:serve.workspaceData.signInsNeedUpdate', params: { server: 'home-mac.local' } }, 'server-older') }
    return h.ask
  },
}))

const { BROWSER_CREDENTIAL_CLEAR, BROWSER_CREDENTIAL_FILL, BROWSER_CREDENTIAL_IMPORT, BROWSER_CREDENTIAL_IMPORT_FILE, BROWSER_CREDENTIAL_LIST, BROWSER_CREDENTIAL_PROFILES, BROWSER_CREDENTIAL_REMOVE, BROWSER_CREDENTIAL_SUGGESTIONS } = await import('../../shared/ipc-channels')
const { registerBrowserCredentialHandlers } = await import('../ipc/browserCredentials')
registerBrowserCredentialHandlers()
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)!({ sender: {} }, ...args)

/** The server's store, behind its real service (passwords kept server-side only). */
function serverStore() {
  const saved: Array<SignInRow & { id: string }> = [{ id: 'srv-1', origin: 'https://mail.example', signonRealm: '', username: 'sam', usernameElement: '', passwordElement: '', password: 'made-up-server-pass' }]
  const fills: unknown[] = []
  const signIns: ServedBrowserSignIns = {
    async list() { return saved.map(({ id, origin, username }) => ({ id, origin, username })) },
    async status() { return { secureStorageAvailable: true, importedCount: saved.length } },
    async importRows(rows, skipped) { for (const row of rows) saved.push({ ...row, id: `srv-${saved.length + 1}` }); return { imported: rows.length, skipped, total: saved.length } },
    async remove(id) { saved.splice(saved.findIndex(row => row.id === id), 1) },
    async clear() { saved.length = 0 },
    async suggestions(url) { return saved.filter(row => url.startsWith(row.origin)).map(({ id, origin, username }) => ({ id, origin, username })) },
    async fill(contentsId, url, credentialId, targetId) {
      const row = saved.find(entry => entry.id === credentialId && url.startsWith(entry.origin))
      if (!row) return { error: 'credential-not-found' }
      fills.push({ contentsId, targetId, password: row.password })
      return { ok: true }
    },
  }
  const service = createBrowserSignInsService({
    signIns,
    mayChange: () => h.inControl,
    page: panelId => panelId === 'browser-1' ? { contentsId: 42, url: 'https://mail.example/login' } : null,
  })
  return { saved, fills, ask: (method: string, args: unknown[]) => service.call(method, args) }
}

let server: ReturnType<typeof serverStore>
beforeEach(() => {
  server = serverStore()
  h.ask = server.ask
  h.route = 'joined'
  h.inControl = true
  for (const fn of Object.values(h.local)) fn.mockClear()
})

function localUntouched(): void {
  for (const fn of Object.values(h.local)) expect(fn).not.toHaveBeenCalled()
}

describe('T-U-23.4.32 saved website sign-ins with a joined workspace in front', () => {
  it('lists the server\'s sign-ins with its count; this computer\'s Chrome profiles are offered to import from (AC1)', async () => {
    await expect(call(BROWSER_CREDENTIAL_LIST, 'ws-joined')).resolves.toStrictEqual([{ id: 'srv-1', origin: 'https://mail.example', username: 'sam' }])
    const profiles = await call(BROWSER_CREDENTIAL_PROFILES, 'ws-joined') as { importedCount: number; profiles: unknown[] }
    expect(profiles.importedCount).toBe(1)
    expect(profiles.profiles).toStrictEqual([{ id: 'Default', name: 'Person 1' }])
    expect(h.local.list).not.toHaveBeenCalled()
    // The local profiles are read for the import choice; nothing of this computer's store is.
    expect(h.local.profiles).toHaveBeenCalledTimes(1)
  })

  it('import, remove and clear act on the server\'s store (AC1); this computer\'s is untouched (AC3)', async () => {
    h.picked = ['/tmp/made-up-export.csv']
    await expect(call(BROWSER_CREDENTIAL_IMPORT_FILE, 'ws-joined')).resolves.toStrictEqual({ canceled: false, imported: 1, skipped: 1, total: 2 })
    await expect(call(BROWSER_CREDENTIAL_IMPORT, 'Default', 'ws-joined')).resolves.toStrictEqual({ imported: 1, skipped: 0, total: 3 })
    expect(server.saved.map(row => row.origin)).toStrictEqual(['https://mail.example', 'https://mail.example', 'https://shop.example'])
    await call(BROWSER_CREDENTIAL_REMOVE, 'srv-1', 'ws-joined')
    expect(server.saved.map(row => row.id)).not.toContain('srv-1')
    await call(BROWSER_CREDENTIAL_CLEAR, 'ws-joined')
    expect(server.saved).toStrictEqual([])
    localUntouched()
  })

  it('a page running on the server is filled there from the server\'s store; the password never comes back (AC2)', async () => {
    const offered = await call(BROWSER_CREDENTIAL_SUGGESTIONS, -1, { workspaceId: 'ws-joined', panelId: 'browser-1' })
    expect(offered).toStrictEqual({ suggestions: [{ id: 'srv-1', origin: 'https://mail.example', username: 'sam' }] })
    const filled = await call(BROWSER_CREDENTIAL_FILL, { webContentsId: -1, credentialId: 'srv-1', targetId: 't1', workspaceId: 'ws-joined', panelId: 'browser-1' })
    expect(filled).toStrictEqual({ ok: true })
    expect(JSON.stringify(filled)).not.toContain('made-up-server-pass')
    expect(server.fills).toStrictEqual([{ contentsId: 42, targetId: 't1', password: 'made-up-server-pass' }])
    localUntouched()
  })

  it('a watching screen can\'t fill a page; a panel not open on the server gets nothing', async () => {
    h.inControl = false
    await expect(call(BROWSER_CREDENTIAL_FILL, { webContentsId: -1, credentialId: 'srv-1', targetId: 't1', workspaceId: 'ws-joined', panelId: 'browser-1' })).resolves.toStrictEqual({ error: 'not-in-control' })
    expect(server.fills).toStrictEqual([])
    await expect(call(BROWSER_CREDENTIAL_SUGGESTIONS, -1, { workspaceId: 'ws-joined', panelId: 'gone' })).resolves.toStrictEqual({ suggestions: [] })
    localUntouched()
  })

  it('a server whose CoOperate is older says so; this computer\'s store is never shown in its place (AC3)', async () => {
    h.route = 'older'
    await expect(call(BROWSER_CREDENTIAL_LIST, 'ws-joined')).rejects.toThrow(/Update CoOperate on home-mac.local/)
    await expect(call(BROWSER_CREDENTIAL_CLEAR, 'ws-joined')).rejects.toThrow(/Update CoOperate/)
    localUntouched()
  })

  it('a workspace of this computer keeps this computer\'s store', async () => {
    await expect(call(BROWSER_CREDENTIAL_LIST, 'ws-local')).resolves.toStrictEqual([{ id: 'here-1', origin: 'https://here.example', username: 'me-here' }])
    await call(BROWSER_CREDENTIAL_CLEAR)
    expect(h.local.clear).toHaveBeenCalledTimes(1)
    expect(server.saved).toHaveLength(1)
  })
})
