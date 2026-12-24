// Test Plan: remote-connection §4.6.2
import { describe, expect, it } from 'vitest'
import {
  BROWSER_PARTITION,
  RESEARCH_PARTITION,
  isRemoteBrowserPartition,
  partitionFor,
  remotePartitionFor,
} from './browserPartition'
import { runtimeServerKey, type RemoteRuntimeConnection } from './runtimeConnection'

const on = (over: Partial<Extract<RemoteRuntimeConnection, { kind: 'server' }>>): RemoteRuntimeConnection => ({
  kind: 'server', runtimeId: 'srv_a', host: 'nas.local', user: 'fixture-user', port: 22, remotePath: '/fixture/remote-account/a', ...over,
})
const store = (connection: RemoteRuntimeConnection, jar?: 'authenticated' | 'research') => remotePartitionFor(runtimeServerKey(connection), jar)

describe('browserPartition: a store per server (phase 23 REQ-016)', () => {
  it('T-U-23.1.33 each server has a signed-in and a research store; two folders on one server share them; other servers and local names differ', () => {
    const a = on({})
    const signedIn = store(a, 'authenticated')
    const research = store(a, 'research')
    expect(signedIn).not.toBe(research)
    expect(store(a)).toBe(signedIn) // no jar recorded: the signed-in store, as locally
    for (const name of [signedIn, research]) {
      expect(name.startsWith('persist:')).toBe(true) // kept across restarts
      expect(isRemoteBrowserPartition(name)).toBe(true)
    }

    // Another folder (and runtime) on the same user, host and port: the same stores.
    const sameServer = on({ runtimeId: 'srv_b', remotePath: '/srv/other' })
    expect(store(sameServer, 'authenticated')).toBe(signedIn)
    expect(store(sameServer, 'research')).toBe(research)

    // Another user, host or port: other stores; an unset port is SSH's 22.
    for (const other of [on({ user: 'ops' }), on({ host: 'nas2.local' }), on({ port: 2222 })]) {
      expect(store(other, 'authenticated')).not.toBe(signedIn)
      expect(store(other, 'research')).not.toBe(research)
    }
    expect(store(on({ port: undefined }))).toBe(signedIn)
    expect(store({ kind: 'wsl', runtimeId: 'wsl_x', distro: 'Ubuntu', distroPath: '/home/a' })).not.toBe(signedIn)

    // Local names are unchanged (INV-02) and never read as a server's store.
    expect(partitionFor(undefined, 'authenticated')).toBe(BROWSER_PARTITION)
    expect(partitionFor(undefined, 'research')).toBe(RESEARCH_PARTITION)
    expect(BROWSER_PARTITION).toBe('persist:browser-shared')
    expect(RESEARCH_PARTITION).toBe('persist:browser-research')
    for (const local of [BROWSER_PARTITION, RESEARCH_PARTITION, partitionFor('socks5://proxy:1080')]) {
      expect(isRemoteBrowserPartition(local)).toBe(false)
    }
  })
})
