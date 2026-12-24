// T-U-23.2.05, T-U-23.2.06 — a remote workspace is known by its server's
// identity and folder, with a list of addresses (Always-On Server REQ-004 AC2–AC5).
// Test Plan: always-on-server §4.1.4, always-on-server §4.5.2
import { describe, expect, it } from 'vitest'
import {
  connectionAddresses, findSameServerWorkspace, firstAnswering, joinRecordChanged, mergeWorkspaceEntries, recordJoin, sameWorkspace,
  withAddressAdded, withAddressWorked, type ServerConnection,
} from './workspaceEntry'

const HOME = { host: '192.168.1.20', user: 'fixture-user' }
const TAILNET = { host: 'home-mac.tail1234.ts.net', user: 'fixture-user' }

function entry(fields: Partial<ServerConnection> = {}): ServerConnection {
  return { kind: 'server', runtimeId: 'srv_aaaaaaaaaa', host: HOME.host, user: HOME.user, remotePath: '/fixture/local-account/work', ...fields }
}

interface Saved { locator: string; connection: ServerConnection }
const merge = (list: Saved[]) => mergeWorkspaceEntries(list, item => item.connection, (item, connection) => ({ ...item, connection }))

describe('T-U-23.2.05 one entry per server identity and folder', () => {
  it('two addresses, the same identity and folder: one entry with both addresses (AC2)', () => {
    const byHome = entry({ serverId: 'id-home', addresses: [HOME] })
    const byTailnet = entry({ runtimeId: 'srv_bbbbbbbbbb', host: TAILNET.host, serverId: 'id-home', addresses: [TAILNET] })
    expect(sameWorkspace(byHome, byTailnet)).toBe(true)
    const merged = merge([{ locator: 'a', connection: byHome }, { locator: 'b', connection: byTailnet }])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.locator).toBe('a')
    expect(connectionAddresses(merged[0]!.connection)).toStrictEqual([HOME, TAILNET])
  })

  it('the same address and folder, two identities: two servers, never merged (AC4)', () => {
    const atHome = entry({ serverId: 'id-home' })
    const atOffice = entry({ runtimeId: 'srv_cccccccccc', serverId: 'id-office' })
    expect(sameWorkspace(atHome, atOffice)).toBe(false)
    expect(merge([{ locator: 'a', connection: atHome }, { locator: 'b', connection: atOffice }])).toHaveLength(2)
    expect(findSameServerWorkspace(atOffice, [atHome], c => c)).toBeUndefined()
  })

  it('the same identity, another folder: two workspaces', () => {
    const work = entry({ serverId: 'id-home' })
    const notes = entry({ runtimeId: 'srv_dddddddddd', serverId: 'id-home', remotePath: '/fixture/local-account/notes' })
    expect(sameWorkspace(work, notes)).toBe(false)
  })

  it('the folder as the server resolved it decides, not as typed', () => {
    const typed = entry({ serverId: 'id-home', remotePath: '/fixture/local-account/work/', serverFolder: '/Volumes/Data/work' })
    const viaLink = entry({ runtimeId: 'srv_eeeeeeeeee', serverId: 'id-home', remotePath: '/w', serverFolder: '/Volumes/Data/work' })
    expect(sameWorkspace(typed, viaLink)).toBe(true)
  })

  it('an entry without an identity is found by nobody\'s identity, and keeps its old address match', () => {
    const old = entry()
    const joined = entry({ runtimeId: 'srv_ffffffffff', host: TAILNET.host, serverId: 'id-home' })
    expect(findSameServerWorkspace(joined, [old], c => c)).toBeUndefined()
    expect(merge([{ locator: 'a', connection: old }, { locator: 'b', connection: joined }])).toHaveLength(2)
    expect(sameWorkspace(old, entry())).toBe(true)
  })

  it('an old address-keyed entry gains the identity on its first join, and keeps its id and name (AC5)', () => {
    const old = entry()
    const joined = recordJoin(old, { serverId: 'id-home', folder: '/fixture/local-account/work', address: HOME })
    expect(joined.serverId).toBe('id-home')
    expect(joined.serverFolder).toBe('/fixture/local-account/work')
    expect(joined.runtimeId).toBe(old.runtimeId)
    expect(joined.host).toBe(old.host)
  })

  it('a join that reports another identity never changes the entry (AC4)', () => {
    const known = entry({ serverId: 'id-home', addresses: [HOME, TAILNET] })
    expect(recordJoin(known, { serverId: 'id-office', address: TAILNET })).toBe(known)
  })

  it('findSameServerWorkspace finds the other workspace on the same server and folder, not itself', () => {
    const first = entry({ serverId: 'id-home' })
    const second = entry({ runtimeId: 'srv_bbbbbbbbbb', host: TAILNET.host, serverId: 'id-home' })
    expect(findSameServerWorkspace(second, [first, second], c => c)).toBe(first)
    expect(findSameServerWorkspace(first, [first], c => c)).toBeUndefined()
  })
})

describe('T-U-23.2.06 address order: the last that worked first; falls through to the next', () => {
  it('an entry with no list tries its own address', () => {
    expect(connectionAddresses(entry())).toStrictEqual([HOME])
  })

  it('an added address goes after the known ones; adding a known one changes nothing', () => {
    const added = withAddressAdded(entry(), TAILNET)
    expect(connectionAddresses(added)).toStrictEqual([HOME, TAILNET])
    expect(withAddressAdded(added, { host: '192.168.1.20'.toUpperCase(), user: 'fixture-user', port: 22 })).toBe(added)
  })

  it('the address that worked goes first; the rest keep their order', () => {
    const three = entry({ addresses: [HOME, TAILNET, { host: 'backup', user: 'fixture-user', port: 2222 }] })
    expect(connectionAddresses(withAddressWorked(three, TAILNET))).toStrictEqual([TAILNET, HOME, { host: 'backup', user: 'fixture-user', port: 2222 }])
    expect(connectionAddresses(recordJoin(three, { serverId: 'id-home', address: { host: 'backup', user: 'fixture-user', port: 2222 } }))[0])
      .toStrictEqual({ host: 'backup', user: 'fixture-user', port: 2222 })
  })

  it('tries in order and uses the first that answers', async () => {
    const tried: string[] = []
    const result = await firstAnswering([HOME, TAILNET], async address => {
      tried.push(address.host)
      if (address === HOME) throw Object.assign(new Error('timed out'), { code: 'ssh-no-answer' })
      return 'joined'
    }, error => ((error as { code?: string }).code?.startsWith('ssh-') ? 'unreachable' : false))
    expect(tried).toStrictEqual([HOME.host, TAILNET.host])
    expect(result).toStrictEqual({ address: TAILNET, result: 'joined' })
  })

  it('an answer that is a refusal ends the search: the next address is not tried', async () => {
    const tried: string[] = []
    const notRunning = Object.assign(new Error('not running'), { code: 'join-not-running' })
    await expect(firstAnswering([HOME, TAILNET], async address => {
      tried.push(address.host)
      throw notRunning
    }, error => ((error as { code?: string }).code?.startsWith('ssh-') ? 'unreachable' : false))).rejects.toBe(notRunning)
    expect(tried).toStrictEqual([HOME.host])
  })

  it('an address that reaches another server is passed over; with none left the can\'t-reach error shows', async () => {
    const asleep = Object.assign(new Error('timed out'), { code: 'ssh-no-answer' })
    const other = Object.assign(new Error('other'), { code: 'join-different-server' })
    const classify = (error: unknown) => {
      const code = (error as { code?: string }).code
      return code === 'join-different-server' ? 'other-server' as const : code?.startsWith('ssh-') ? 'unreachable' as const : false
    }
    await expect(firstAnswering([HOME, TAILNET], async address => { throw address === HOME ? other : asleep }, classify)).rejects.toBe(asleep)
    await expect(firstAnswering([HOME], async () => { throw other }, classify)).rejects.toBe(other)
  })
})

describe('T-U-23.2.32 the server\'s name is kept with its address entry (fixture-user, 2026-12-08)', () => {
  it('a join records the name it sent; a new name is a change; none keeps the old', () => {
    const entry = { kind: 'server', runtimeId: 'srv_a', host: 'mini.local', user: 'fixture-user', remotePath: '/w' } as const
    const named = recordJoin(entry, { serverId: 'id-1', name: 'Home Mac' })
    expect(named.serverName).toBe('Home Mac')
    expect(joinRecordChanged(entry, named)).toBe(true)
    const same = recordJoin(named, { serverId: 'id-1' })
    expect(same.serverName).toBe('Home Mac')
    expect(joinRecordChanged(named, same)).toBe(false)
  })
})
