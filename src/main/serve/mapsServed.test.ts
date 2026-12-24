// The maps of a joined screen's workspace, served by the server's CoOperate
// (Remote Works Like Local, phase 23 sub-phase 4, REQ-002 AC4–AC6; Spec §7.2).
// Test Plan: remote-works-like-local §4.1.2
//
// T-U-23.4.03: the `maps` service with a hand-made map source: each of the six calls
// answers for the screen's own workspace, with its paths and chat ids in the server's
// terms; a change from a screen not in control is refused and reaches nothing while reads
// still answer; the change event goes to the screens of that workspace only; and the read
// marks every screen sees are the server's one set.
import { describe, expect, it } from 'vitest'
import { createMapsService, MAP_READ_OPERATIONS, type ServedMaps } from './mapsServed'

const OWN = { id: 'ws-server', rootPath: '/home/sam/website-redesign' }

function source(marks: Record<string, number> = {}): ServedMaps & { calls: Array<[string, ...unknown[]]>; emit(state: { workspaceId: string }): void } {
  const calls: Array<[string, ...unknown[]]> = []
  const listeners = new Set<(state: { workspaceId: string }) => void>()
  return {
    calls,
    emit: value => { for (const listener of listeners) listener(value) },
    state: async (workspaceId, mapId) => { calls.push(['state', workspaceId, mapId]); return { workspaceId } },
    operation: async (workspaceId, operation, args) => { calls.push(['operation', workspaceId, operation, args]); return { ok: true } },
    open: async (workspaceId, folder) => { calls.push(['open', workspaceId, folder]); return { mapId: 'map_aaaaaa' } },
    readMarks: async (workspaceId, mapId) => { calls.push(['readMarks', workspaceId, mapId]); return marks },
    markRead: async (workspaceId, request) => { calls.push(['markRead', workspaceId, request]) },
    dismissHandoff: async (workspaceId, request) => { calls.push(['dismissHandoff', workspaceId, request]) },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

describe('T-U-23.4.03 the served map service', () => {
  it('answers each of the six calls for the screen\'s own workspace, with its paths and chat ids put in the server\'s terms', async () => {
    const maps = source()
    const service = createMapsService({ maps, here: async () => OWN, mayChange: () => true, screenFolder: '~/website-redesign' })
    await service.call('state', ['map_aaaaaa'])
    await service.call('readMarks', ['map_aaaaaa'])
    await service.call('op', ['add', { workspaceId: 'ws-screen', map: 'map_aaaaaa', parent: 'root', title: 'Suppliers', assign: 'cate-agent:ws-screen:cate-direct:chat-1' }])
    await service.call('open', ['~/website-redesign/research'])
    await service.call('markRead', [{ mapId: 'map_aaaaaa', node: 'nod_000001', index: 2 }])
    await service.call('dismissHandoff', [{ mapId: 'map_aaaaaa', cursor: 'c-1' }])
    expect(maps.calls).toStrictEqual([
      ['state', OWN.id, 'map_aaaaaa'],
      ['readMarks', OWN.id, 'map_aaaaaa'],
      ['operation', OWN.id, 'add', { workspaceId: OWN.id, map: 'map_aaaaaa', parent: 'root', title: 'Suppliers', assign: `cate-agent:${OWN.id}:cate-direct:chat-1` }],
      ['open', OWN.id, `${OWN.rootPath}/research`],
      ['markRead', OWN.id, { mapId: 'map_aaaaaa', node: 'nod_000001', index: 2 }],
      ['dismissHandoff', OWN.id, { mapId: 'map_aaaaaa', cursor: 'c-1' }],
    ])
  })

  it('puts a new map\'s folder (`at`) in the server\'s terms too', async () => {
    const maps = source()
    const service = createMapsService({ maps, here: async () => OWN, mayChange: () => true, screenFolder: '~/website-redesign' })
    await service.call('op', ['create', { name: 'Research', at: '~/website-redesign/.cooperate/maps/research' }])
    expect(maps.calls).toStrictEqual([['operation', OWN.id, 'create', { name: 'Research', at: `${OWN.rootPath}/.cooperate/maps/research` }]])
  })

  it('refuses every change from a screen not in control, and nothing reaches the maps; reads still answer', async () => {
    const maps = source()
    const service = createMapsService({ maps, here: async () => OWN, mayChange: () => false, screenFolder: OWN.rootPath })
    for (const [method, args] of [
      ['op', ['add', { map: 'map_aaaaaa', parent: 'root', title: 'x' }]], ['open', ['/home/sam/website-redesign/research']],
      ['markRead', [{ mapId: 'm', node: 'n', index: 0 }]], ['dismissHandoff', [{ mapId: 'm', cursor: 'c' }]],
    ] as const) {
      await expect(service.call(method, [...args])).rejects.toMatchObject({ code: 'not-in-control' })
    }
    expect(maps.calls).toStrictEqual([])
    await service.call('state', [])
    await service.call('readMarks', ['map_aaaaaa'])
    for (const operation of MAP_READ_OPERATIONS) await service.call('op', [operation, { map: 'map_aaaaaa' }])
    expect(maps.calls.map(call => call[0])).toStrictEqual(['state', 'readMarks', ...[...MAP_READ_OPERATIONS].map(() => 'operation')])
  })

  it('refuses a method it doesn\'t know', async () => {
    const service = createMapsService({ maps: source(), here: async () => OWN, mayChange: () => true, screenFolder: OWN.rootPath })
    await expect(service.call('deleteEverything', [])).rejects.toMatchObject({ code: 'unknown' })
  })

  it('sends the change event to the screens of the workspace only, and stops when the screen leaves', async () => {
    const maps = source()
    const mine: unknown[] = []
    const other: unknown[] = []
    const stop = createMapsService({ maps, here: async () => OWN, mayChange: () => true, screenFolder: OWN.rootPath }).subscribe(value => mine.push(value))
    createMapsService({ maps, here: async () => ({ id: 'ws-elsewhere', rootPath: '/srv/other' }), mayChange: () => true, screenFolder: '/srv/other' }).subscribe(value => other.push(value))
    await Promise.resolve()
    maps.emit({ workspaceId: OWN.id })
    maps.emit({ workspaceId: 'ws-elsewhere' })
    expect(mine).toStrictEqual([{ workspaceId: OWN.id }])
    expect(other).toStrictEqual([{ workspaceId: 'ws-elsewhere' }])
    stop()
    maps.emit({ workspaceId: OWN.id })
    expect(mine).toHaveLength(1)
  })

  it('gives every screen of the folder the server\'s one set of read marks', async () => {
    const maps = source({ nod_000001: 3 })
    const first = createMapsService({ maps, here: async () => OWN, mayChange: () => true, screenFolder: '~/website-redesign' })
    const second = createMapsService({ maps, here: async () => OWN, mayChange: () => false, screenFolder: '/Volumes/Work/website-redesign' })
    await expect(first.call('readMarks', ['map_aaaaaa'])).resolves.toStrictEqual({ nod_000001: 3 })
    await expect(second.call('readMarks', ['map_aaaaaa'])).resolves.toStrictEqual({ nod_000001: 3 })
    expect(maps.calls).toStrictEqual([['readMarks', OWN.id, 'map_aaaaaa'], ['readMarks', OWN.id, 'map_aaaaaa']])
  })
})
