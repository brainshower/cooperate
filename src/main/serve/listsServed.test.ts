// Always-On Server T-I-23.2.25 (REQ-026 AC1, AC6; run log Parked 30, option B): the
// server's Extensions and External tools lists reach a joined screen through its
// `lists` service, read only, with only what the lists show: never a tool's keys,
// headers, environment, command or sign-in client.
// Test Plan: always-on-server §4.7.1
import { describe, expect, it } from 'vitest'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { createListsService, type ServedLists } from './listsServed'

const lists: ServedLists = {
  extensions: async () => [
    { id: 'sticky-board', name: 'Sticky Board', icon: 'note', whenToUse: 'Loose notes.', removed: false, state: 'ready' },
    { id: 'gone', name: 'Gone', icon: null, whenToUse: '', removed: true, state: 'ready' },
    { id: 'checking', name: 'Checking', icon: null, whenToUse: '', removed: false, state: 'checking' },
  ],
  externalTools: async () => [
    { id: 'notion', name: 'Notion', enabled: true, addedBy: 'gallery', galleryId: 'notion',
      headers: { Authorization: { secret: 'sk-live-123' } }, env: { TOKEN: 'abc' }, command: 'npx notion', oauthClient: { clientId: 'cid', hasSecret: true } } as never,
    { id: 'off', name: 'Off tool', enabled: false },
  ],
}

describe('T-I-23.2.25 the server\'s Extensions and External tools for a joined screen', () => {
  it('lists the ready, installed extensions with only their name, icon and when to use', async () => {
    await expect(createListsService(lists).call('extensions', [])).resolves.toStrictEqual([
      { id: 'sticky-board', name: 'Sticky Board', icon: 'note', whenToUse: 'Loose notes.' },
    ])
  })

  it('lists the tools with their name and switch, and none of their keys or setup', async () => {
    const tools = await createListsService(lists).call('externalTools', [])
    expect(tools).toStrictEqual([
      { id: 'notion', name: 'Notion', enabled: true, addedBy: 'gallery', galleryId: 'notion' },
      { id: 'off', name: 'Off tool', enabled: false },
    ])
    expect(JSON.stringify(tools)).not.toMatch(/sk-live|abc|npx|cid/)
  })

  it('has no method that changes a list', async () => {
    await expect(createListsService(lists).call('setEnabled', ['notion', false])).rejects.toMatchObject({ code: 'unknown' })
  })

  it('a screen\'s services offer `lists` only when the server gives them, and answer through it', async () => {
    const screen = { screenId: 'laptop', slot: 1, name: 'Work Laptop', kind: 'computer' as const, folder: '/tmp/lists-folder' }
    const without = createScreenServices(screen, {} as ServedDeps)
    expect(without.lists).toBeUndefined()
    await expect(without.call('lists', 'extensions', [])).resolves.toMatchObject({ ok: false })
    const served = createScreenServices({ ...screen, slot: 2 }, { lists } as unknown as ServedDeps)
    expect(served.lists).toBe(true)
    await expect(served.call('lists', 'externalTools', [])).resolves.toMatchObject({ ok: true, value: [{ id: 'notion' }, { id: 'off' }] })
  })
})
