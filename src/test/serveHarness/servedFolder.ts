// A folder served by a server app's REAL join server on a temporary Unix socket,
// with the screens that join it built from the joining app's own client code
// (joinOverChannel, RuntimeRpcClient, RemoteRuntime). Only the server app's
// services travel here (Always-On Server Spec §7.1): the back end is not needed.
//
// The serve folder is a temporary one, set the way the app reads it
// (CATE_SERVE_ROOT, INV-13); call `stop` in the test's cleanup.

import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { vi } from 'vitest'
import { createJoinServer, type JoinedScreen as ServerSideScreen, type ScreenServices } from '../../main/serve/joinServer'
import { joinOverChannel } from '../../main/serve/joinClient'
import { ensureServerId } from '../../main/serve/serverIdentity'
import { RuntimeRpcClient } from '../../main/runtime/rpcClient'
import { RemoteRuntime } from '../../main/runtime/RemoteRuntime'
import type { RuntimeChannel } from '../../main/runtime/transports/transport'
import type { Runtime } from '../../main/runtime/types'
import type { HelloFrame } from '../../runtime/protocol'
import { makeTestTemp } from '../testTempFolder'

export interface Screen {
  runtimeId: string
  runtime: RemoteRuntime
  /** The server's hello as this screen got it (its features). */
  hello: HelloFrame
  /** The screen goes (its computer closes): its channel ends. */
  leave(): Promise<void>
}

export interface ServedFolder {
  base: string
  folder: string
  join(runtimeId: string): Promise<Screen>
  stop(): Promise<void>
}

/** Serve `folder` (a temporary one when not given) with `services` for each screen that joins. */
export async function serveFolder(services: (screen: ServerSideScreen) => ScreenServices, given?: string): Promise<ServedFolder> {
  const base = makeTestTemp('served-')
  const folder = given ?? path.join(base, 'work')
  await fs.mkdir(folder, { recursive: true })
  const serveRoot = path.join(base, 'serve')
  vi.stubEnv('CATE_SERVE_ROOT', serveRoot)
  const server = createJoinServer({
    root: serveRoot,
    serverId: ensureServerId(serveRoot),
    release: '9.9.9-test',
    socketPath: path.join(base, 's.sock'),
    backEnd: () => ({}) as Runtime,
    backEndScope: 'local',
    bridgeProgram: { node: process.execPath, program: path.join(base, 'unused.cjs') },
    async ensureWorkspace() {},
    services,
  })
  await server.start()
  const screens: Screen[] = []
  return {
    base,
    folder: await fs.realpath(folder),
    async join(runtimeId) {
      const socket = net.createConnection(server.socketPath)
      const closed = new Promise<void>(resolve => socket.once('close', () => resolve()))
      const raw: RuntimeChannel = {
        write: line => { if (!socket.destroyed) socket.write(line) },
        onData: cb => { socket.on('data', cb) },
        onClose: cb => { socket.once('close', () => cb({ code: 0 })) },
        kill: () => { socket.destroy() },
      }
      const joined = await joinOverChannel(raw, { folder: await fs.realpath(folder), screen: { name: runtimeId, kind: 'computer' }, runtimeId }, { timeoutMs: 10_000 })
      const rpc = new RuntimeRpcClient(line => joined.channel.write(line))
      joined.channel.onData(chunk => rpc.handleChunk(chunk))
      joined.channel.onClose(() => rpc.dispose())
      const hello = await rpc.ready
      const screen: Screen = {
        runtimeId,
        runtime: new RemoteRuntime(runtimeId, rpc),
        hello,
        async leave() { rpc.dispose(); joined.channel.kill(); await closed },
      }
      screens.push(screen)
      return screen
    },
    async stop() {
      for (const screen of screens) await screen.leave().catch(() => {})
      await server.stop()
      await fs.rm(base, { recursive: true, force: true })
      vi.unstubAllEnvs()
    },
  }
}
