import { expect, vi, test } from 'vitest'
import { RpcServer } from '../rpcServer'
import { RuntimeRpcClient } from '../../main/runtime/rpcClient'
import { RemoteRuntime } from '../../main/runtime/RemoteRuntime'
import { DeferredRuntime } from '../../main/runtime/DeferredRuntime'
import type { Runtime } from '../../main/runtime/types'
test('T-I-030 workspace methods round-trip through deferred/remote runtime and daemon wire with workspace scope and no short deadline', async () => {
  const file = {
    workspaceSearch: vi.fn(async () => ({ hits: [{ path: '/remote/a.pdf', section: 'p2', sectionLabel: 'p. 2', snippet: 'needle' }], stats: { indexed: 1, total: 1, failed: 0, failures: [] } })),
    workspaceRead: vi.fn(async () => ({ sourcePath: '/remote/a.pdf', text: 'needle', format: 'pdf', sections: [] })),
    workspaceStatus: vi.fn(async () => ({ indexed: 1, total: 1, failed: 0, failures: [] })),
    workspaceOutline: vi.fn(async () => ({ sections: [], metadata: { sourcePath: '/remote/a.pdf', format: 'pdf' } })),
  }
  const client = new RuntimeRpcClient(line => server.handleChunk(line))
  const server = new RpcServer({ file } as unknown as Runtime, line => client.handleChunk(line))
  server.start()
  await client.ready
  const call = vi.spyOn(client, 'call')
  const remote = new RemoteRuntime('srv_remote', client)
  const deferred = new DeferredRuntime('srv_remote', Promise.resolve(remote))
  const access = { scopeId: 'workspace-123' }
  await expect(deferred.file.workspaceSearch!('/remote', { query: 'needle' }, access)).resolves.toMatchObject({ hits: [{ section: 'p2' }] })
  await expect(deferred.file.workspaceRead!('/remote', '/remote/a.pdf', 'p2', access)).resolves.toMatchObject({ text: 'needle' })
  await expect(deferred.file.workspaceStatus!('/remote', access)).resolves.toMatchObject({ failed: 0 })
  await expect(deferred.file.workspaceOutline!('/remote', '/remote/a.pdf', access)).resolves.toMatchObject({ metadata: { format: 'pdf' } })
  expect(file.workspaceSearch).toHaveBeenCalledWith('/remote', { query: 'needle' }, access)
  expect(file.workspaceRead).toHaveBeenCalledWith('/remote', '/remote/a.pdf', 'p2', access)
  for (const arguments_ of call.mock.calls) expect(arguments_[2]).toStrictEqual({ timeoutMs: 0 })
  client.dispose(); server.dispose()
})
