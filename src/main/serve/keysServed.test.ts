// Always-On Server T-I-23.2.25 (REQ-026 AC1; configuration-ownership.md Q-3): the
// server's web search keys reach a joined screen through its `keys` service: whether
// each is set, a key set or cleared there, and never a key sent back.
// Test Plan: always-on-server §4.7.1
import { describe, expect, it, vi } from 'vitest'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { createKeysService, type ServedKeys } from './keysServed'

const FAKE = 'fake-brave-key-0123'

function store(): ServedKeys & { keys: Map<string, string> } {
  const keys = new Map<string, string>([['firecrawl', 'fake-firecrawl-key']])
  return {
    keys,
    searchStored: async id => keys.has(id),
    // A store that answers with more than the result: none of it may travel.
    saveSearch: vi.fn(async (id: string, key: string) => { keys.set(id, key); return { result: 'saved', key } as never }),
    clearSearch: async id => { keys.delete(id) },
  }
}

describe('T-I-23.2.25 the server\'s web search keys for a joined screen', () => {
  it('says only whether each search service has a key', async () => {
    const status = await createKeysService(store()).call('searchStatus', [])
    expect(status).toStrictEqual(expect.arrayContaining([{ providerId: 'firecrawl', stored: true }, { providerId: 'brave', stored: false }]))
    expect(JSON.stringify(status)).not.toContain('fake-firecrawl-key')
  })

  it('saves a key on the server and answers the check\'s result only, never the key', async () => {
    const keys = store()
    const answer = await createKeysService(keys).call('setSearch', ['brave', ` ${FAKE} `, true])
    expect(keys.saveSearch).toHaveBeenCalledWith('brave', FAKE, true)
    expect(keys.keys.get('brave')).toBe(FAKE)
    expect(answer).toStrictEqual({ result: 'saved' })
    expect(JSON.stringify(answer)).not.toContain(FAKE)
  })

  it('clears a key on the server', async () => {
    const keys = store()
    await createKeysService(keys).call('clearSearch', ['firecrawl'])
    expect(keys.keys.has('firecrawl')).toBe(false)
  })

  it('refuses an unknown service, an empty key, or a method that reads a key', async () => {
    const keys = store()
    const service = createKeysService(keys)
    await expect(service.call('setSearch', ['../auth', FAKE])).rejects.toMatchObject({ code: 'bad-args' })
    await expect(service.call('clearSearch', [42])).rejects.toMatchObject({ code: 'bad-args' })
    await expect(service.call('setSearch', ['brave', '  '])).resolves.toStrictEqual({ result: 'cancelled' })
    expect(keys.saveSearch).not.toHaveBeenCalled()
    await expect(service.call('get', ['firecrawl'])).rejects.toMatchObject({ code: 'unknown' })
  })

  it('a screen\'s services offer `keys` only when the server gives them; a change here tells the screen', async () => {
    const screen = { screenId: 'laptop', slot: 1, name: 'Work Laptop', kind: 'computer' as const, folder: '/tmp/keys-folder' }
    const without = createScreenServices(screen, {} as ServedDeps)
    expect(without.keys).toBeUndefined()
    await expect(without.call('keys', 'searchStatus', [])).resolves.toMatchObject({ ok: false })
    let changed: () => void = () => {}
    const keys = { ...store(), subscribe: (listener: () => void) => { changed = listener; return () => {} } }
    const served = createScreenServices({ ...screen, slot: 2 }, { keys, chats: { callerForPanel: () => undefined } } as unknown as ServedDeps)
    expect(served.keys).toBe(true)
    await expect(served.call('keys', 'setSearch', ['brave', FAKE, true])).resolves.toStrictEqual({ ok: true, value: { result: 'saved' } })
    const events: unknown[] = []
    await served.subscribe(event => events.push(event.channel))
    changed()
    expect(events).toContain('auth:changed')
  })
})
