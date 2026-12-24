// REQ-001 (Video Support): the runtime byte-range read over the wire. The real
// daemon FileHost answers through an in-process RpcServer ↔ RuntimeRpcClient
// pair (the same LF-JSON framing SSH/WSL use), so this proves the base64
// encoding, the size field and the access context end to end, plus the
// DeferredRuntime and withFileAccess passthroughs.
// Test Plan: video-support §4.1.1

import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, vi, it } from 'vitest'
import { addAllowedRoot, removeAllowedRoot } from '../ipc/pathValidation'
import { RpcServer } from '../../runtime/rpcServer'
import { RuntimeRpcClient } from './rpcClient'
import { RemoteRuntime } from './RemoteRuntime'
import { DeferredRuntime } from './DeferredRuntime'
import { withFileAccess } from './withFileAccess'
import { buildDaemonRuntime } from '../../runtime/capabilities'
import type { Runtime } from './types'

function loopback(api: Runtime): RemoteRuntime {
  // eslint-disable-next-line prefer-const
  let client!: RuntimeRpcClient
  const server = new RpcServer(api, (line) => client.handleChunk(line))
  client = new RuntimeRpcClient((line) => server.handleChunk(line))
  server.start()
  return new RemoteRuntime('srv_range', client)
}

describe('file.readRange over the runtime RPC (REQ-001)', () => {
  let rootDir: string
  const bytes = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256))

  beforeEach(async () => {
    rootDir = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), 'range-')))
    addAllowedRoot(rootDir, 'srv_range')
    await fs.writeFile(path.join(rootDir, 'clip.mp4'), bytes)
  })

  afterEach(async () => {
    removeAllowedRoot(rootDir, 'srv_range')
    await fs.rm(rootDir, { recursive: true, force: true })
  })

  it('T-U-005 round-trips data (base64) and size through RemoteRuntime', async () => {
    const remote = loopback(buildDaemonRuntime({ id: 'srv_range' }).runtime)
    const result = await remote.file.readRange(path.join(rootDir, 'clip.mp4'), 250, 40, { scopeId: 'srv_range' })
    expect(Buffer.isBuffer(result.data)).toBe(true)
    expect([...result.data]).toStrictEqual([...bytes.subarray(250, 290)])
    expect(result.size).toBe(300)
  })

  it('T-U-005 a validation failure on the daemon rejects at the client', async () => {
    const remote = loopback(buildDaemonRuntime({ id: 'srv_range' }).runtime)
    await expect(remote.file.readRange(path.join(rootDir, 'clip.mp4'), -1, 10, { scopeId: 'srv_range' })).rejects.toThrow()
    await expect(remote.file.readRange('/etc/hosts', 0, 10, { scopeId: 'srv_range' })).rejects.toThrow(
      /Access denied|outside allowed directories/,
    )
  })

  it('T-U-005 DeferredRuntime and withFileAccess pass readRange through with the access context', async () => {
    const readRange = vi.fn(async () => ({ data: Buffer.from('ab'), size: 2 }))
    const real = { id: 'srv_real', file: { readRange } } as unknown as Runtime
    const deferred = new DeferredRuntime('local', Promise.resolve(real))
    await expect(deferred.file.readRange('/a.mp4', 0, 2, { scopeId: 's1' })).resolves.toStrictEqual({ data: Buffer.from('ab'), size: 2 })
    expect(readRange).toHaveBeenLastCalledWith('/a.mp4', 0, 2, { scopeId: 's1' })

    const bound = withFileAccess(real, { scopeId: 'ws-1', ownerWindowId: 3 })
    await bound.file.readRange('/b.mp4', 5, 6)
    expect(readRange).toHaveBeenLastCalledWith('/b.mp4', 5, 6, { scopeId: 'ws-1', ownerWindowId: 3 })
  })
})
