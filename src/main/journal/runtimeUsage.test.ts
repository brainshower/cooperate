// Test Plan: journal-improvements §3.1
import { expect, test } from 'vitest'
import { RpcServer } from '../../runtime/rpcServer'
import { Methods, RUNTIME_FEATURES } from '../../runtime/protocol'
import { RuntimeRpcClient } from '../runtime/rpcClient'
import { OPTIONAL_METHOD_FEATURES } from '../runtime/runtimeContract'
import { PROCESS_USAGE_TIMEOUT_MS, readRuntimeUsage } from './runtimeUsage'
import type { Runtime } from '../runtime/types'

test('T-U-24.3.17 a runtime reports its CPU time and memory over an optional contract feature', () => {
  expect(RUNTIME_FEATURES).toContain('process.usage')
  expect(OPTIONAL_METHOD_FEATURES[Methods.processUsage]).toBe('process.usage')
  expect(PROCESS_USAGE_TIMEOUT_MS).toBe(1_500)
})

test('T-I-24.3.17 reads each runtime that offers its usage and leaves older runtimes untouched', async () => {
  for (const features of [[], ['process.usage']]) {
    let requests = 0
    const client = new RuntimeRpcClient(line => { requests++; server.handleChunk(line) })
    const server = new RpcServer({} as Runtime, line => client.handleChunk(line), { hello: { features } })
    try {
      server.start()
      const hello = await client.ready
      const read = await readRuntimeUsage([{ id: 'ws-made-up', features: hello.features, call: (method, params, opts) => client.call(method, params, opts) }])
      expect(requests).toBe(features.length)
      if (!features.length) { expect(read).toStrictEqual([]); continue }
      expect(read).toHaveLength(1)
      expect(read[0]).toMatchObject({ key: 'runtime:ws-made-up', type: 'runtime' })
      expect(read[0].cpuSeconds).toBeGreaterThan(0)
      expect(read[0].rssMb).toBeGreaterThan(0)
      expect(read[0].heapMb).toBeGreaterThan(0)
    } finally {
      client.dispose()
      server.dispose()
    }
  }
})

test('T-U-24.3.17 a runtime that does not answer, or answers nonsense, is left out', async () => {
  const read = await readRuntimeUsage([
    { id: 'ws-silent', features: ['process.usage'], call: () => Promise.reject(new Error('timed out')) },
    { id: 'ws-odd', features: ['process.usage'], call: async () => ({ cpuSeconds: 'lots', rssMb: -1 }) },
    { id: 'ws-fine', features: ['process.usage'], call: async () => ({ cpuSeconds: 12.5, rssMb: 140.2, heapMb: 60.1 }) },
  ])
  expect(read).toStrictEqual([{ key: 'runtime:ws-fine', type: 'runtime', cpuSeconds: 12.5, rssMb: 140.2, heapMb: 60.1 }])
})
