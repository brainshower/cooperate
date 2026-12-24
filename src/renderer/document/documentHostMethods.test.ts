// Test Plan: pptx-presentations §4.4.2
import { afterEach, describe, expect, it, vi } from 'vitest'
import { documentReloaderFor, handleDocumentMethod, registerDocumentReloader } from './documentHostMethods'

const deps = { chatIdForActor: vi.fn((_ws: string, actorId: unknown) => actorId === 'agent:chat-7' ? 'chat-7' : undefined) }
const unregister: Array<() => void> = []
function register(panelId: string, reload: (page?: number) => Promise<boolean>, filePath?: string, workspaceId = 'ws') {
  const fn = vi.fn(reload)
  unregister.push(registerDocumentReloader(panelId, fn, filePath ? { workspaceId, filePath } : undefined))
  return fn
}
afterEach(() => { while (unregister.length) unregister.pop()!() })

describe('documentHostMethods — cate.document.reload (REQ-016)', () => {
  it('T-I-006 by path, reloads the panels of this workspace that show the file, even before main\'s panel list has them', async () => {
    const a = register('doc-a', async () => true, '/ws/decks/deck.pdf')
    const b = register('doc-b', async () => true, '/ws/decks/other.pdf')
    // A remote workspace's panels carry the locator; the workspace fixes the runtime.
    const c = register('doc-c', async () => true, 'cooperate-runtime://srv_1/ws/decks/deck.pdf')
    // The same bare path in another workspace (another runtime) is not this call's.
    const d = register('doc-d', async () => true, 'cooperate-runtime://srv_2/ws/decks/deck.pdf', 'ws-other')
    const outcome = await handleDocumentMethod('ws', 'cate.document.reload', { panelIds: [], path: '/ws/decks/deck.pdf', page: 2 }, deps)
    expect(outcome).toStrictEqual({ ok: true, result: { reloaded: 2 } })
    expect(a).toHaveBeenCalledWith(2)
    expect(c).toHaveBeenCalledWith(2)
    expect(b).not.toHaveBeenCalled()
    expect(d).not.toHaveBeenCalled()
    // A panel named and matched by path reloads once; an unregistered panel no longer matches.
    await handleDocumentMethod('ws', 'cate.document.reload', { panelIds: ['doc-a'], path: '/ws/decks/deck.pdf' }, deps)
    expect(a).toHaveBeenCalledTimes(2)
    const first = unregister.shift()!
    first()
    await expect(handleDocumentMethod('ws', 'cate.document.reload', { panelIds: [], path: '/ws/decks/deck.pdf' }, deps)).resolves.toStrictEqual({ ok: true, result: { reloaded: 1 } })
  })

  it('T-I-006 reloads every listed panel with the page and counts the ones that reloaded', async () => {
    const a = register('doc-a', async () => true)
    const b = register('doc-b', async () => true)
    const outcome = await handleDocumentMethod('ws', 'cate.document.reload', { panelIds: ['doc-a', 'doc-b'], page: 3 }, deps)
    expect(outcome).toStrictEqual({ ok: true, result: { reloaded: 2 } })
    expect(a).toHaveBeenCalledWith(3)
    expect(b).toHaveBeenCalledWith(3)
  })

  it('T-I-006 with no page, or a page that is not a positive whole number, each panel keeps its own page', async () => {
    const a = register('doc-a', async () => true)
    for (const page of [undefined, 0, -2, 1.5, '4']) {
      await handleDocumentMethod('ws', 'cate.document.reload', { panelIds: ['doc-a'], page }, deps)
      expect(a).toHaveBeenLastCalledWith(undefined)
    }
  })

  it('T-I-006 unknown panels, a reloader that fails and one that rejects count 0', async () => {
    register('doc-false', async () => false)
    register('doc-throws', async () => { throw new Error('read failed') })
    const ok = register('doc-ok', async () => true)
    await expect(handleDocumentMethod('ws', 'cate.document.reload', { panelIds: ['nope'] }, deps)).resolves.toStrictEqual({ ok: true, result: { reloaded: 0 } })
    await expect(handleDocumentMethod('ws', 'cate.document.reload', { panelIds: [] }, deps)).resolves.toStrictEqual({ ok: true, result: { reloaded: 0 } })
    await expect(handleDocumentMethod('ws', 'cate.document.reload', {}, deps)).resolves.toStrictEqual({ ok: true, result: { reloaded: 0 } })
    await expect(handleDocumentMethod('ws', 'cate.document.reload', { panelIds: ['doc-false', 'doc-throws', 'nope', 42, 'doc-ok'] }, deps))
      .resolves.toStrictEqual({ ok: true, result: { reloaded: 1 } })
    expect(ok).toHaveBeenCalledTimes(1)
  })

  it('T-I-006 an unregistered panel is no longer reloaded; a newer registration is not removed by an older one', async () => {
    const first = vi.fn(async () => true)
    const stop = registerDocumentReloader('doc-a', first)
    const second = register('doc-a', async () => true)
    stop() // the older registration's cleanup must not remove the newer one
    expect(documentReloaderFor('doc-a')).toBe(second)
    await handleDocumentMethod('ws', 'cate.document.reload', { panelIds: ['doc-a'] }, deps)
    expect(first).not.toHaveBeenCalled()
    unregister.pop()!()
    expect(documentReloaderFor('doc-a')).toBeUndefined()
    await expect(handleDocumentMethod('ws', 'cate.document.reload', { panelIds: ['doc-a'] }, deps)).resolves.toStrictEqual({ ok: true, result: { reloaded: 0 } })
  })

  it('T-I-006 an unknown document method is an error', async () => {
    await expect(handleDocumentMethod('ws', 'cate.document.close', {}, deps)).resolves.toStrictEqual({ ok: false, error: 'unknown method cate.document.close' })
  })
})

describe('documentHostMethods — cate.pptx.chatOf (REQ-008 AC4)', () => {
  it('T-I-006 returns the calling chat, or null when the actor has none', async () => {
    await expect(handleDocumentMethod('ws', 'cate.pptx.chatOf', { actorId: 'agent:chat-7' }, deps)).resolves.toStrictEqual({ ok: true, result: { chatId: 'chat-7' } })
    expect(deps.chatIdForActor).toHaveBeenCalledWith('ws', 'agent:chat-7')
    await expect(handleDocumentMethod('ws', 'cate.pptx.chatOf', { actorId: 'human:one' }, deps)).resolves.toStrictEqual({ ok: true, result: { chatId: null } })
    await expect(handleDocumentMethod('ws', 'cate.pptx.chatOf', {}, deps)).resolves.toStrictEqual({ ok: true, result: { chatId: null } })
  })
})
