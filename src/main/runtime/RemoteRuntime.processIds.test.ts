// Terminal ids are unique across connections (phase 23 REQ-012; Test Plan §4.5.2,
// T-U-23.1.27): after a reconnect, main makes a new RemoteRuntime for the same
// server, and a shell it starts must never get the id of a shell from the
// earlier connection, or the new shell's output could reach a dead panel.

import { describe, expect, it, vi } from 'vitest'
import { RemoteRuntime } from './RemoteRuntime'
import type { RuntimeRpcClient } from './rpcClient'

/** Just enough of a client for process.create: every call answers. */
function fakeClient(): RuntimeRpcClient {
  return {
    registerStream: () => {},
    unregisterStream: () => {},
    call: async () => ({ pid: 1, shell: '/bin/sh' }),
  } as unknown as RuntimeRpcClient
}

describe('RemoteRuntime pty ids across connections', () => {
  it('T-U-23.1.27 two RemoteRuntimes for the same runtime id, one after the other, never hand out the same pty id', async () => {
    const create = (runtime: RemoteRuntime) => runtime.process.create({ cols: 80, rows: 24, cwd: '/w' } as never, () => {}, () => {})
    const before = new RemoteRuntime('srv_same', fakeClient())
    const firstConnection = [await create(before), await create(before)].map((h) => h.id)
    // The connection drops; the reconnect makes a new RemoteRuntime for the same server.
    const after = new RemoteRuntime('srv_same', fakeClient())
    const secondConnection = [await create(after), await create(after)].map((h) => h.id)

    const all = [...firstConnection, ...secondConnection]
    expect(new Set(all).size).toBe(all.length)
    for (const id of secondConnection) expect(firstConnection).not.toContain(id)
    // Still tied to the server they run on.
    for (const id of all) expect(id).toMatch(/-srv_same$/)
  })

  it('two apps joined to one server never hand out the same pty id (Always-On Server §7.2)', async () => {
    const create = (runtime: RemoteRuntime) => runtime.process.create({ cols: 80, rows: 24, cwd: '/w' } as never, () => {}, () => {})
    const laptop = new RemoteRuntime('srv_same', fakeClient())
    vi.resetModules()
    const other = await import('./RemoteRuntime')
    const phone = new other.RemoteRuntime('srv_same', fakeClient())
    const ids = [await create(laptop), await create(phone)].map(h => h.id)
    expect(ids[0]).not.toBe(ids[1])
  })

  it('keeps a caller\'s own id, so a joined screen\'s pty is known by one id end to end', async () => {
    const sent: unknown[] = []
    const client = { ...fakeClient(), call: async (_m: string, params: unknown[]) => { sent.push(params[0]); return { pid: 1, shell: '/bin/sh' } } } as unknown as RuntimeRpcClient
    const handle = await new RemoteRuntime('local', client).process.create({ cols: 80, rows: 24, cwd: '/w', id: 'rpty-screen-7' } as never, () => {}, () => {})
    expect(handle.id).toBe('rpty-screen-7')
    expect(sent).toStrictEqual([expect.objectContaining({ id: 'rpty-screen-7' })])
  })
})
