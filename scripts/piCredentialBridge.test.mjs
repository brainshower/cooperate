import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createCredentialBridge } from '../src/runtime/piCredentialBridge.mjs'

function fixture() {
  const input = new PassThrough()
  const frames = []
  const output = { write: line => frames.push(JSON.parse(line)) }
  const bridge = createCredentialBridge(input, output, 'private-session-token')
  return { input, frames, ...bridge }
}

describe('private credential bridge', () => {
  it('keeps broker responses away from the RPC command stream and delegates refresh', async () => {
    const f = fixture()
    const commands = []
    f.commands.on('data', chunk => commands.push(chunk.toString()))
    const localRefresh = vi.fn()
    const result = f.credentials.modify('anthropic', localRefresh)
    expect(f.frames[0]).toMatchObject({ type: 'cate_credentials', version: 1, token: 'private-session-token', request: { operation: 'read', providerId: 'anthropic' } })
    f.input.write(JSON.stringify({ type: 'cate_credentials_response', id: f.frames[0].id, success: true, data: { type: 'oauth', access: 'new', refresh: 'desktop-broker' } }) + '\n')
    f.input.write('{"type":"get_state","id":"rpc-1"}\n')
    expect(await result).toMatchObject({ access: 'new' })
    expect(localRefresh).not.toHaveBeenCalled()
    expect(commands).toStrictEqual(['{"type":"get_state","id":"rpc-1"}\n'])
    f.input.end()
  })

  it('rejects pending reads on disconnect and permits no local credential deletion', async () => {
    const f = fixture()
    const pending = expect(f.credentials.read('openai-codex')).rejects.toThrow(/connection closed/i)
    f.input.end()
    await pending
    await expect(f.credentials.read('openai-codex')).rejects.toThrow(/unavailable/i)
    await expect(f.credentials.delete('anthropic')).rejects.toThrow(/Settings/)
  })

  it('cancels a caller without accepting its late response', async () => {
    const f = fixture()
    const controller = new AbortController()
    const pending = expect(f.credentials.read('anthropic', { signal: controller.signal })).rejects.toThrow('cancelled')
    controller.abort(new Error('cancelled'))
    await pending
    f.input.write(JSON.stringify({ type: 'cate_credentials_response', id: f.frames[0].id, success: true, data: 'late-secret' }) + '\n')
    f.input.end()
  })
})

it('authenticates child relays and forwards credentials to the same desktop authority', async () => {
  const { createChildCredentialRelay, childCredentialStore } = await import('../src/runtime/piCredentialBridge.mjs')
  const read = vi.fn(async () => ({ type: 'oauth', access: 'shared-access', refresh: 'desktop-broker', expires: 4102444800000 }))
  const relay = await createChildCredentialRelay({ read, list: async () => [{ providerId: 'anthropic', type: 'oauth' }] })
  try {
    expect((await fetch(relay.url, { method: 'POST', body: '{}' })).status).toBe(401)
    expect(read).not.toHaveBeenCalled()
    const child = childCredentialStore(relay.url, relay.token)
    expect(await child.read('anthropic')).toMatchObject({ access: 'shared-access', refresh: 'desktop-broker' })
    expect(await child.list()).toStrictEqual([{ providerId: 'anthropic', type: 'oauth' }])
    expect(read).toHaveBeenCalledWith('anthropic')
  } finally { relay.close() }
})

it('preserves Pi subscription semantics with brokered Anthropic and Codex credentials', async () => {
  const { ModelRuntime } = await import('../node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js')
  const values = {
    anthropic: { type: 'oauth', access: 'sk-ant-oat01-smoke', refresh: 'desktop-broker', expires: 4102444800000 },
    'openai-codex': { type: 'oauth', access: 'codex-access', refresh: 'desktop-broker', expires: 4102444800000, accountId: 'account-smoke' },
  }
  const runtime = await ModelRuntime.create({
    modelsPath: null,
    credentials: {
      list: async () => Object.keys(values).map(providerId => ({ providerId, type: 'oauth' })),
      read: async providerId => values[providerId],
      modify: async () => { throw new Error('Unexpected local refresh') },
      delete: async () => { throw new Error('Unexpected local logout') },
    },
  })
  expect(runtime.isUsingSubscription('anthropic')).toBe(true)
  expect(runtime.isUsingOAuth('openai-codex')).toBe(true)
  expect((await runtime.getAuth('anthropic')).auth.apiKey).toBe('sk-ant-oat01-smoke')
  expect((await runtime.getAuth('openai-codex')).auth.apiKey).toBe('codex-access')
})

it('refreshes the auth snapshot before releasing later RPC commands', async () => {
  const f = fixture()
  const commands = []
  f.commands.on('data', chunk => commands.push(chunk.toString()))
  let finish
  f.onChange(() => new Promise(resolve => { finish = resolve }))
  f.input.write('{"type":"cate_credentials_changed","id":"change-1"}\n')
  f.input.write('{"type":"get_available_models","id":"models-1"}\n')
  await Promise.resolve()
  expect(commands).toStrictEqual([])
  finish()
  await vi.waitFor(() => expect(commands).toHaveLength(1))
  expect(f.frames).toContainEqual({ type: 'response', id: 'change-1', success: true })
  expect(commands[0]).toContain('get_available_models')
  f.input.end()
})
