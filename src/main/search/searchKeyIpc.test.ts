import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { SEARCH_KEY_CLEAR, SEARCH_KEY_SET } from '../../shared/ipc-channels'
import { SEARCH_PROVIDER_IDS } from '../../shared/search/providers'
const fixture = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<unknown>>(),
  save: vi.fn(), broadcast: vi.fn(), reconcile: vi.fn(), remove: vi.fn(),
}))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<unknown>) => fixture.handlers.set(name, handler) } }))
vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: fixture.broadcast }))
vi.mock('../serviceChoice', () => ({ reconcileConnectionChoices: fixture.reconcile }))
vi.mock('./searchKeyStore', () => ({
  deleteSearchKey: fixture.remove, hasSearchKey: vi.fn(), saveSearchKey: fixture.save,
}))
import { registerSearchKeyHandlers } from './searchKeyIpc'
beforeEach(() => { vi.clearAllMocks(); fixture.save.mockReset().mockResolvedValue(undefined); registerSearchKeyHandlers() })
afterEach(() => vi.unstubAllGlobals())
test.each(SEARCH_PROVIDER_IDS)('phase17 T-I-132 %s returns each check result and stores only saved keys',
  async id => {
    const { cancelKeyCheck } = await import('../keyCheck')
    const save = fixture.handlers.get(SEARCH_KEY_SET)!
    const event = { sender: { id: 5 } }
    const set = (requestId: string, options: Record<string, unknown> = {}) =>
      save(event, { id, key: 'canary', requestId, ...options })
    for (const [status, result] of [[401, 'rejected'], [403, 'rejected'], [429, 'unreachable'],
      [500, 'unreachable'], [503, 'unreachable']] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
      await expect(set(`check-${status}`), `${status}`).resolves.toStrictEqual({ result })
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    await expect(set('offline')).resolves.toStrictEqual({ result: 'unreachable' })
    vi.stubGlobal('fetch', vi.fn((_url: string, options: RequestInit) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })))
    const pending = set('cancel-me')
    cancelKeyCheck(event.sender.id, 'cancel-me')
    await expect(pending).resolves.toStrictEqual({ result: 'cancelled' })
    expect(fixture.save).not.toHaveBeenCalled()
    expect(fixture.broadcast).not.toHaveBeenCalled()
    expect(fixture.reconcile).not.toHaveBeenCalled()

    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    await expect(set('accepted')).resolves.toStrictEqual({ result: 'saved' })
    expect(fixture.save).toHaveBeenCalledWith(id, 'canary')
    expect(fixture.broadcast).toHaveBeenCalledOnce()
    expect(fixture.reconcile).toHaveBeenCalledOnce()

    // Save anyway stores without running the check.
    fixture.save.mockClear()
    vi.stubGlobal('fetch', vi.fn())
    await expect(set('anyway', { skipCheck: true })).resolves.toStrictEqual({ result: 'saved' })
    expect(fetch).not.toHaveBeenCalled()
    expect(fixture.save).toHaveBeenCalledWith(id, 'canary')
  })
test('phase17 T-I-132 reports storage failures with a localized reference instead of a saved result', async () => {
  fixture.save.mockRejectedValueOnce(new Error('secure storage unavailable'))
  await expect(fixture.handlers.get(SEARCH_KEY_SET)!({ sender: { id: 5 } }, { id: SEARCH_PROVIDER_IDS[0], key: 'canary', requestId: 'failed', skipCheck: true })).resolves.toStrictEqual({ ok: false, code: 'write-failed', messageRef: { key: 'settings:connections.key.saveFailed' } })
  expect(fixture.broadcast).not.toHaveBeenCalled()
})
test('phase17 T-I-148 the choice rule runs after SEARCH_KEY_SET and SEARCH_KEY_CLEAR and at startup',
  async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    const event = { sender: { id: 5 } }
    for (const id of SEARCH_PROVIDER_IDS) {
      fixture.save.mockClear(); fixture.remove.mockClear(); fixture.reconcile.mockClear()
      await fixture.handlers.get(SEARCH_KEY_SET)!(event,
        { id, key: 'made-up-search-key', requestId: `rule-${id}` })
      await fixture.handlers.get(SEARCH_KEY_CLEAR)!(event, id)
      expect(fixture.remove).toHaveBeenCalledWith(id)
      const runs = fixture.reconcile.mock.invocationCallOrder
      expect(runs).toHaveLength(2)
      expect(runs[0]).toBeGreaterThan(fixture.save.mock.invocationCallOrder[0])
      expect(runs[1]).toBeGreaterThan(fixture.remove.mock.invocationCallOrder[0])
    }
    // Startup: the deferred handler registration runs the rule once the
    // search key handlers are registered.
    const source = readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8')
    const start = source.indexOf('function registerDeferredHandlers(): void {')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf('\n}\n', start))
    const registered = body.indexOf('registerSearchKeyHandlers()')
    expect(registered).toBeGreaterThan(-1)
    expect(body.indexOf('reconcileConnectionChoices()')).toBeGreaterThan(registered)
  })
