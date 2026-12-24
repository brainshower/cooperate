// Remote connection — releases connect by contract — Phase: 23, sub-phase 1 (REQ-020, REQ-021)
// Test Plan: remote-connection §4.4.4, remote-connection §4.4.5

import { describe, expect, it, vi } from 'vitest'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import { RUNTIME_PROTOCOL_VERSION } from '../../runtime/protocol'
import { RUNTIME_VERSION } from '../../runtime/version'
import { contractFit, helloContractFit, missingFeature, RUNTIME_CONTRACT_RANGE, serverFeatures } from './runtimeContract'
import { RuntimeRpcClient } from './rpcClient'
import { RpcServer } from '../../runtime/rpcServer'
import { RuntimeManager } from './runtimeManager'
import { runtimeIdsOnServer } from '../../shared/runtimeConnection'
import type { Runtime } from './types'
import type { RuntimeStatusEvent } from '../../shared/types'
import { TestServerTransport, usableProbe } from './testServerTransport'

function watch(mgr: RuntimeManager): RuntimeStatusEvent[] {
  const seen: RuntimeStatusEvent[] = []
  mgr.setStatusListener((_id, _phase, _m, _r, event) => { if (event) seen.push(event) })
  return seen
}

describe('runtimeContract connect decision (REQ-020)', () => {
  it('T-U-23.1.35 a contract version inside the range connects; below or above it does not', () => {
    expect(RUNTIME_CONTRACT_RANGE.newest).toBe(RUNTIME_PROTOCOL_VERSION)
    expect(contractFit(3, { oldest: 3, newest: 4 })).toBe('compatible')
    expect(contractFit(4, { oldest: 3, newest: 4 })).toBe('compatible')
    expect(contractFit(2, { oldest: 3, newest: 4 })).toBe('older')
    expect(contractFit(5, { oldest: 3, newest: 4 })).toBe('newer')
    expect(contractFit(Number.NaN)).toBe('older')
    expect(helloContractFit({ protocolVersion: RUNTIME_PROTOCOL_VERSION })).toBe('compatible')
  })

  it('T-U-23.1.35 different releases with the same contract connect: the release comparison no longer decides', async () => {
    const mgr = new RuntimeManager()
    const seen = watch(mgr)
    const runtime = await mgr.connect('srv_skew', new TestServerTransport({ hello: { runtimeVersion: '0.1.0-dev.17' } }))
    expect(runtime.id).toBe('srv_skew')
    expect(seen.at(-1)).toMatchObject({ phase: 'connected', server: { serverRelease: '0.1.0-dev.17', localRelease: RUNTIME_VERSION } })
    await mgr.disposeAll()
  })

  it('T-U-23.1.35 a program below the range (contract 2, no feature list) ends in a card, never a broken connection', async () => {
    const mgr = new RuntimeManager()
    const seen = watch(mgr)
    const transport = new TestServerTransport({ hello: { protocolVersion: 2, runtimeVersion: '0.1.0-dev.12', omitFeatures: true } })
    await expect(mgr.connect('srv_old', transport)).rejects.toMatchObject({ code: 'runtime-server-program-unavailable' })
    expect(seen.at(-1)).toMatchObject({ phase: 'incompatible', incompatible: { serverRelease: '0.1.0-dev.12', localRelease: RUNTIME_VERSION, newer: 'computer' } })
    expect(mgr.has('srv_old')).toBe(false)
    expect(transport.disposed).toBe(true)
  })

  it('T-U-23.1.35 a program above the range on a server this computer can\'t copy to says to update this computer', async () => {
    const mgr = new RuntimeManager()
    const seen = watch(mgr)
    const transport = new TestServerTransport({ hello: { protocolVersion: RUNTIME_PROTOCOL_VERSION + 1, runtimeVersion: '9.0.0' }, probe: usableProbe({ processorsMatch: false, canSupply: false }) })
    await expect(mgr.connect('srv_new', transport)).rejects.toBeInstanceOf(RuntimeManager.NotInstalled)
    expect(seen.at(-1)).toMatchObject({ phase: 'updateNeeded', updateNeeded: { side: 'computer', serverRelease: '9.0.0' } })
  })
})

describe('runtimeContract features (REQ-020 AC4)', () => {
  const OPTIONAL = { 'browser.route.open': 'browser.route' }

  function pair(hello: ConstructorParameters<typeof RpcServer>[2]): { client: RuntimeRpcClient; ping: ReturnType<typeof vi.fn> } {
    const ping = vi.fn(async () => 'pong')
    const api = { ping } as unknown as Runtime
    // eslint-disable-next-line prefer-const
    let client!: RuntimeRpcClient
    const server = new RpcServer(api, (line) => client.handleChunk(line), hello)
    client = new RuntimeRpcClient((line) => server.handleChunk(line), { optionalMethods: OPTIONAL })
    server.start()
    return { client, ping }
  }

  it('T-U-23.1.36 a method the server program didn\'t list is never sent; the feature says the server needs an update, other calls work', async () => {
    const { client } = pair({ hello: { features: [] } })
    await client.ready
    const write = vi.spyOn(client as unknown as { write: (l: string) => void }, 'write')
    const refused = client.call('browser.route.open', [])
    await expect(refused).rejects.toBeInstanceOf(MessageError)
    const ref = refOf(await refused.catch((e: unknown) => e))
    expect(ref?.key).toBe('workspace:runtime.errors.serverNeedsUpdate')
    expect(write).not.toHaveBeenCalled()
    expect(missingFeature('browser.route.open', client.hello, OPTIONAL)).toBe('browser.route')
    expect(missingFeature('file.readFile', client.hello, OPTIONAL)).toBeNull()
    // The connection stays usable: a call the contract has goes through and answers.
    write.mockRestore()
    await expect(client.call('ping', [])).resolves.toBe('pong')
  })

  it('T-U-23.1.36 a listed feature lets its method through', async () => {
    const { client } = pair({ hello: { features: ['browser.route'] } })
    await client.ready
    expect(missingFeature('browser.route.open', client.hello, OPTIONAL)).toBeNull()
  })

  it('T-U-23.1.36 a program with no feature list gets its contract version\'s shipped features', () => {
    // With a baseline that has features, a program that sent no list gets them;
    // one that sent a list gets exactly its list.
    const baseline = { 3: ['browser.route'], 4: ['browser.route', 'pty.endReason'] }
    expect([...serverFeatures({ protocolVersion: 4 }, baseline)]).toStrictEqual(['browser.route', 'pty.endReason'])
    expect([...serverFeatures({ protocolVersion: 3 }, baseline)]).toStrictEqual(['browser.route'])
    expect([...serverFeatures({ protocolVersion: 3, features: [] }, baseline)]).toStrictEqual([])
    expect([...serverFeatures({ protocolVersion: 9 }, baseline)]).toStrictEqual([])
    // This release's own baseline for contract 3.
    expect([...serverFeatures({ protocolVersion: 3 })]).toStrictEqual([])
    expect(missingFeature('browser.route.open', { protocolVersion: 3 }, OPTIONAL)).toBe('browser.route')
    expect(missingFeature('ping', { protocolVersion: 3 }, OPTIONAL)).toBeNull()
  })

  it('T-U-23.1.36 the server program sends its contract and feature list in its first message', async () => {
    const { client } = pair({})
    const hello = await client.ready
    expect(hello.protocolVersion).toBe(RUNTIME_PROTOCOL_VERSION)
    expect(Array.isArray(hello.features)).toBe(true)
  })
})

describe('runtimeContract Update for a server (REQ-021)', () => {
  const conn = (runtimeId: string, host: string, port?: number) => ({ kind: 'server' as const, runtimeId, host, user: 'matt', port, remotePath: `/p/${runtimeId}` })

  it('T-U-23.1.39 Update acts on every open workspace on the same user, host and port', () => {
    const a = conn('srv_a', 'mbp')
    const open = [a, conn('srv_b', 'mbp', 22), conn('srv_c', 'mbp', 2222), conn('srv_d', 'other')]
    expect(runtimeIdsOnServer(a, open)).toStrictEqual(['srv_a', 'srv_b'])
  })

  it('T-U-23.1.39 with nothing in the way, Update copies this computer\'s program and connects that server\'s workspaces again', async () => {
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport({ hello: { runtimeVersion: '0.1.0-dev.17' } }))
    await mgr.connect('srv_b', new TestServerTransport({ hello: { runtimeVersion: '0.1.0-dev.17' } }))
    const seen = watch(mgr)
    const made: TestServerTransport[] = []
    const result = await mgr.updateServer(['srv_a', 'srv_b'], async () => { const t = new TestServerTransport(); made.push(t); return t })
    expect(result).toStrictEqual({ ok: true, runtimeIds: ['srv_a', 'srv_b'] })
    expect(made[0].bootstrapped && made[0].forced).toBe(true)
    expect(made[1].bootstrapped).toBe(false)
    expect(mgr.isConnected('srv_a') && mgr.isConnected('srv_b')).toBe(true)
    // "Setting up this server…", then connected: never the first-connect title (REQ-004).
    expect(seen.filter(e => e.runtimeId === 'srv_b').map(e => e.phase)).toStrictEqual(['installing', 'connected'])
    expect(seen.filter(e => e.runtimeId === 'srv_a').map(e => e.phase)).toContain('installing')
    await mgr.disposeAll()
  })

  it('T-U-23.1.39 a server that can\'t be reached changes nothing', async () => {
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport())
    const unreachable = new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'mbp', detail: 'Operation timed out' } }, 'ssh-failed')
    const result = await mgr.updateServer(['srv_a'], async () => new TestServerTransport({ probeError: unreachable }))
    expect(result).toMatchObject({ ok: false, reason: 'unreachable' })
    expect(mgr.isConnected('srv_a')).toBe(true)
    await mgr.disposeAll()
  })

  it('T-U-23.1.39 a failure part-way leaves the set-up card', async () => {
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport())
    await mgr.connect('srv_b', new TestServerTransport())
    const seen = watch(mgr)
    const broken = new MessageError({ key: 'workspace:runtime.errors.install.extractFailed', params: { detail: 'disk full' } })
    let first = true
    const result = await mgr.updateServer(['srv_a', 'srv_b'], async () => {
      const t = new TestServerTransport(first ? { bootstrapError: broken } : {})
      first = false
      return t
    })
    expect(result).toMatchObject({ ok: false, reason: 'failed' })
    expect(seen.filter(e => e.runtimeId === 'srv_a').at(-1)?.phase).toBe('missing')
    expect(seen.filter(e => e.runtimeId === 'srv_b').at(-1)?.phase).toBe('missing')
    expect(mgr.isReconnecting('srv_a') || mgr.isReconnecting('srv_b')).toBe(false)
  })
})
