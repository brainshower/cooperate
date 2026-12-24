// A reverse endpoint reached over real TCP, as the CLI reaches it: a stand-in runtime whose
// tunnel binds a loopback listener (the daemon's job) and bridges each socket back to the
// endpoint through bindReverseTunnel, the production wiring. Tests only.
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import type { Runtime } from '../runtime/types'
import { bindReverseTunnel, createCateApiReverse } from './extensionHostReverse'

export const LOOPBACK_TOKEN = 'synthetic-bearer-token'

export function loopbackRuntime(id = 'local'): Runtime {
  const sockets = new Map<string, net.Socket>()
  const servers = new Map<string, net.Server>()
  const tunnel = {
    write(connId: string, chunk: string) { sockets.get(connId)?.write(Buffer.from(chunk, 'base64')) },
    ack() {},
    close(connId: string) { sockets.get(connId)?.end(); sockets.delete(connId) },
    async listen(listenerId: string, onConnection: (connId: string) => void, onData: (connId: string, chunk: string) => void, onClose: (connId: string) => void) {
      const server = net.createServer(socket => {
        const connId = randomUUID()
        sockets.set(connId, socket)
        onConnection(connId)
        socket.on('data', data => onData(connId, data.toString('base64')))
        socket.on('end', () => onClose(connId))
        socket.on('error', () => onClose(connId))
      })
      servers.set(listenerId, server)
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      return { port: (server.address() as net.AddressInfo).port }
    },
    stopListen(listenerId: string) {
      servers.get(listenerId)?.close()
      servers.delete(listenerId)
      for (const socket of sockets.values()) socket.destroy()
      sockets.clear()
    },
  }
  return { id, tunnel } as unknown as Runtime
}

export type LoopbackSession = Omit<Parameters<typeof createCateApiReverse>[0], 'token' | 'runtime' | 'extensionId'> & { runtimeId?: string }

/** An endpoint for one session, listening on 127.0.0.1; `api` is what the CLI's API variable holds. */
export async function loopbackEndpoint(session: LoopbackSession): Promise<{ api: string; dispose(): void }> {
  const { runtimeId, ...rest } = session
  const runtime = loopbackRuntime(runtimeId)
  const endpoint = createCateApiReverse({ extensionId: 'first-party', token: LOOPBACK_TOKEN, runtime, ...rest })
  const binding = await bindReverseTunnel(runtime, endpoint, randomUUID())
  return { api: `http://127.0.0.1:${binding.port}/`, dispose: () => binding.dispose() }
}
