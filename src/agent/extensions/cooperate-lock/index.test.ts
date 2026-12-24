import { afterEach, expect, vi, test } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import register from './index'

type Tool = { name: string; execute: (_id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: { type: string; text: string }[]; details: unknown }> }
function setup() {
  const tools: Tool[] = []
  register({ registerTool: (tool: unknown) => tools.push(tool as Tool) } as unknown as ExtensionAPI)
  return (name: string) => tools.find(candidate => candidate.name === name)!
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

test('T-U-092 a lock call the host refuses reaches Pi as a failed call, with the refusal as its text; a success and the FIFO wait are unchanged', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  const tool = setup()
  const refusal = { ok: false, code: 'lock-held', message: 'db is held by Cate Agent 2' }
  const calls: Array<{ method: string; args: Record<string, unknown> }> = []
  let acquireResults: unknown[] = [refusal]
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    const request = JSON.parse(String(options.body)); calls.push(request)
    const result = request.method === 'cate.lock.acquire' ? acquireResults.shift() : request.method === 'cate.lock.release' ? refusal : { holders: [] }
    return { json: async () => ({ result }) }
  }))
  // Pi records a thrown tool as isError, with the message as the tool's text: the same JSON.
  await expect(tool('lock_acquire').execute('1', { resource: 'db' })).rejects.toThrow(JSON.stringify({ ...refusal, action: 'lock_acquire' }))
  await expect(tool('lock_release').execute('2', { lockId: 'lock-1' })).rejects.toThrow(JSON.stringify({ ...refusal, action: 'lock_release' }))
  // A success is unchanged, and a queued wait still follows its waiterId to the grant.
  acquireResults = [{ pending: true, waiterId: 'w1' }, { ok: true, lockId: 'lock-2' }]
  const granted = await tool('lock_acquire').execute('3', { resource: 'db', waitSeconds: 5 })
  expect(granted).toStrictEqual({ content: [{ type: 'text', text: '{"ok":true,"lockId":"lock-2"}' }], details: { ok: true, lockId: 'lock-2' } })
  expect(calls.filter(call => call.method === 'cate.lock.acquire').map(call => call.args)).toStrictEqual([{ resource: 'db' }, { resource: 'db', waitSeconds: 5 }, { resource: 'db', waitSeconds: 5, waiterId: 'w1' }])
  await expect(tool('lock_list').execute('4', {})).resolves.toStrictEqual({ content: [{ type: 'text', text: '{"holders":[]}' }], details: { holders: [] } })
  // Without a host connection the call fails.
  vi.stubEnv('COOPERATE_API', ''); vi.stubEnv('COOPERATE_TOKEN', '')
  await expect(tool('lock_acquire').execute('5', { resource: 'db' })).rejects.toThrow('no-actor')
})
