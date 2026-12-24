// Streams end on close (phase 23 INV-09; Test Plan §4.5.1, T-U-23.1.23): when the
// connection to a server closes, every stream still registered on the RPC client
// is told it ended, with the connection-closed reason, before its records go. A
// RemoteRuntime over a real RuntimeRpcClient whose "server" answers every
// request; the drop is the client's dispose, as the transport's close does.

import { describe, expect, it, vi, test } from 'vitest'
import { RuntimeRpcClient } from './rpcClient'
import { RemoteRuntime } from './RemoteRuntime'
import { serializeFrame } from '../../runtime/jsonl'
import { Methods } from '../../runtime/protocol'
import { recordJournalEvent } from '../journal/captureRuntime'

vi.mock('../journal/captureRuntime', () => ({ recordJournalEvent: vi.fn() }))

/** A client whose server answers each request with `answer(method)`. */
function answeringClient(answer: (method: string) => unknown = () => null): RuntimeRpcClient {
  // The write runs only after construction, so it can use the client.
  const client: RuntimeRpcClient = new RuntimeRpcClient((line) => {
    const frame = JSON.parse(line) as { id: number; method: string }
    queueMicrotask(() => client.handleChunk(serializeFrame({ t: 'res', id: frame.id, ok: true, data: answer(frame.method) })))
  }, { helloTimeoutMs: 60_000 })
  return client
}

describe('RuntimeRpcClient dispose ends every registered stream (INV-09)', () => {
  it('T-U-23.1.23 a closed connection ends the terminal, agent, server and tunnel streams with the connection-closed reason, once each', async () => {
    const client = answeringClient((method) => method === Methods.ptyCreate ? { pid: 1, shell: '/bin/sh' } : method === Methods.agentStart ? { pid: 2 } : method === Methods.serverStart ? { pid: 3 } : null)
    const remote = new RemoteRuntime('srv_streams', client)
    const ptyExit = vi.fn()
    const agentExit = vi.fn()
    const serverExit = vi.fn()
    const tunnelClose = vi.fn()
    const pty = await remote.process.create({ cols: 80, rows: 24, cwd: '/w' } as never, () => {}, ptyExit)
    await remote.agent.start({ id: 'agent-1' } as never, () => {}, agentExit)
    await remote.server.start({ id: 'server-1' } as never, () => {}, serverExit)
    await remote.tunnel.open('tunnel-1', 4000, () => {}, tunnelClose)

    client.dispose()

    expect(ptyExit.mock.calls).toStrictEqual([[pty.id, -1, 'connectionClosed']])
    expect(agentExit.mock.calls).toStrictEqual([['agent-1', -1, undefined, 'connectionClosed']])
    expect(serverExit.mock.calls).toStrictEqual([['server-1', null, null]])
    expect(tunnelClose.mock.calls).toStrictEqual([['tunnel-1']])
    // A second close tells nobody again.
    client.dispose()
    expect(ptyExit).toHaveBeenCalledTimes(1)
    expect(agentExit).toHaveBeenCalledTimes(1)
  })

  it('T-U-23.1.23 a closed connection ends the file watch, agent-hook and tunnel-listener streams too; none is dropped silently', async () => {
    let next = 0
    const client = answeringClient((method) => method === Methods.fileWatchStart || method === Methods.agentHooksSubscribe ? `s${++next}` : method === Methods.tunnelListen ? { port: 5000 } : null)
    const remote = new RemoteRuntime('srv_streams', client)
    const watchEnded = vi.fn()
    const connClosed = vi.fn()
    const unwatch = remote.file.watch('/w', () => {}, undefined, watchEnded)
    const unsubscribe = remote.agentHooks.subscribe(() => {})
    await remote.tunnel.listen('listener-1', () => {}, () => {}, connClosed)
    // The server-assigned watch and hook ids arrive, and a connection is accepted.
    await new Promise((resolve) => setTimeout(resolve, 0))
    client.handleChunk(serializeFrame({ t: 'evt', streamId: 'listener-1', payload: { kind: 'connection', connId: 'conn-1' } }))
    // Every stream still open has an end registered: none would be dropped silently.
    const registered = (client as unknown as { streams: Map<string, unknown>; streamEnds: Map<string, unknown> })
    expect([...registered.streams.keys()].sort()).toStrictEqual(['conn-1', 'listener-1', 's1', 's2'])
    expect([...registered.streamEnds.keys()].sort()).toStrictEqual(['conn-1', 'listener-1', 's1', 's2'])

    client.dispose()

    expect(watchEnded).toHaveBeenCalledTimes(1)
    expect(connClosed.mock.calls).toStrictEqual([['conn-1']])
    // The ended watch and hook subscription hold nothing of the dead connection:
    // stopping them later asks it for nothing.
    const call = vi.spyOn(client, 'call')
    unwatch()
    unsubscribe()
    expect(call).not.toHaveBeenCalled()
  })

  it('T-U-23.1.23 a stream that already ended on its own, or was stopped, is not told again', async () => {
    const client = answeringClient((method) => method === Methods.ptyCreate ? { pid: 1, shell: '/bin/sh' } : null)
    const remote = new RemoteRuntime('srv_streams', client)
    const exited = vi.fn()
    const killed = vi.fn()
    const first = await remote.process.create({ cols: 80, rows: 24, cwd: '/w' } as never, () => {}, exited)
    const second = await remote.process.create({ cols: 80, rows: 24, cwd: '/w' } as never, () => {}, killed)
    // The first shell exits on its own: its exit evt arrives.
    client.handleChunk(serializeFrame({ t: 'evt', streamId: first.id, payload: { kind: 'exit', exitCode: 0 } }))
    // The exit reason is passed on too; this one gave none.
    expect(exited.mock.calls).toStrictEqual([[first.id, 0, undefined]])
    // The second is killed by the person.
    remote.process.kill(second.id)

    client.dispose()

    expect(exited).toHaveBeenCalledTimes(1)
    expect(killed).not.toHaveBeenCalled()
  })

  it('T-U-23.1.23 a listener that throws does not stop the others from being told', () => {
    const client = answeringClient()
    const told = vi.fn()
    client.registerStream('a', () => {}, () => { throw new Error('listener failed') })
    client.registerStream('b', () => {}, told)
    client.dispose()
    expect(told).toHaveBeenCalledTimes(1)
    expect(told.mock.calls[0][0]).toBeInstanceOf(Error)
  })
})


test('T-U-24.1.35 attributes an agent RPC write failure to its workspace and runtime', async () => {
  const client = answeringClient()
  try {
    const remote = new RemoteRuntime('srv_streams', client)
    const call = vi.spyOn(client, 'call').mockRejectedValueOnce(new Error('Synthetic detached runtime'))
    remote.agent.writeLine('agent-fixture', '{"type":"get_state"}', 'workspace-fixture')
    expect(call).toHaveBeenCalledWith(Methods.agentWriteLine, ['agent-fixture', '{"type":"get_state"}'])
    await vi.waitFor(() => expect(recordJournalEvent).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'ws.runtime.fail', ws: 'workspace-fixture',
      data: expect.objectContaining({ error: expect.objectContaining({
        layer: 'runtime-rpc', request: { action: Methods.agentWriteLine },
      }) }),
    })))
    // `runtime` is the daemon's version (REQ-005), never the runtime's id; no hello yet here.
    expect(vi.mocked(recordJournalEvent).mock.lastCall?.[0]).not.toHaveProperty('runtime')
  } finally {
    client.dispose()
  }
})
