// Test Plan: optimization-capture §4.1.6
import { expect, test } from 'vitest'
import { RpcServer } from '../../runtime/rpcServer'
import { runtimeClockOffset } from '../journal/runtimeEvents'
import { RuntimeRpcClient } from './rpcClient'
import type { Runtime } from './types'

test('T-I-24.1.03 samples a clock over the runtime contract and leaves older runtimes untouched', async () => {
  for (const features of [[], ['clock']]) {
    let requests = 0
    const client = new RuntimeRpcClient(line => { requests++; server.handleChunk(line) })
    const server = new RpcServer({} as Runtime, line => client.handleChunk(line), { hello: { features } })
    try {
      server.start()
      const hello = await client.ready
      const offset = await runtimeClockOffset(client, hello.features, () => Date.now() - 60_000)
      expect(requests).toBe(features.length)
      if (features.length) expect(offset).toBeCloseTo(60_000, -1)
      else expect(offset).toBeNull()
    } finally {
      client.dispose()
      server.dispose()
    }
  }
})
