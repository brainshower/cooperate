import { expect, test } from 'vitest'
import { serializeFrame } from '../../runtime/jsonl'
import { RuntimeRpcClient } from './rpcClient'

test('tells of each answer, good or bad, with its size; not of one that never came', async () => {
  const told: unknown[] = []
  const client = new RuntimeRpcClient(() => {}, { onAnswer: (method, params, ms, bytes) => told.push([method, params, ms >= 0, bytes]) })
  const good = client.call('file.readFile', ['/a']), bad = client.call('file.stat', ['/b'])
  void client.call('file.readDir', ['/c'], { timeoutMs: 0 }).catch(() => {})
  const answer = serializeFrame({ t: 'res', id: 1, ok: true, data: 'é'.repeat(50) })
  client.handleChunk(answer)
  client.handleChunk(serializeFrame({ t: 'res', id: 2, ok: false, error: 'ENOENT' } as never))
  await expect(good).resolves.toHaveLength(50)
  await expect(bad).rejects.toThrow('ENOENT')
  client.dispose()
  expect(told).toStrictEqual([['file.readFile', ['/a'], true, Buffer.byteLength(answer) - 1], ['file.stat', ['/b'], true, expect.any(Number)]])
})
