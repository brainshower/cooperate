import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Agent, fetch as undiciFetch } from 'undici'
import { runAgentLoop } from '@earendil-works/pi-agent-core'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import { Type } from 'typebox'
import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { Value } from 'typebox/value'
import { EXTENSION_COMMANDS, EXTENSION_COMMAND_NAMES } from '../../../shared/extensionCommands'
import { cliText } from '../../../shared/i18n/cliText'
import { SLEEP_SAFE_EXTENSIONS } from '../../main/sleepConfiguration'
import { CATE_GUARD_TABLE, isGuarded } from '../cooperate-voice/guardTable'
import { activityTemplates } from './activity'
import overview from '../../../shared/i18n/locales/en/overview.json'
import chat from '../../../shared/i18n/locales/en/chat.json'
import register, { EXTENSIONS_SECTION, EXTENSION_TOOL_NAMES } from './index'

function registered() { const tools: any[] = []; register({ registerTool: (tool: unknown) => tools.push(tool), on: () => {} } as never); return tools }
const tool = (name: string) => registered().find(item => item.name === name)
const host = (result: unknown) => {
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const fetcher = vi.fn(async () => ({ json: async () => ({ result }) })); vi.stubGlobal('fetch', fetcher)
  return fetcher
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it('extension tools, one per command, each with the command\'s description', () => {
  const tools = registered()
  expect(tools.map(item => item.name)).toStrictEqual(['extension_call', 'extension_list', 'extension_describe', 'extension_add', 'extension_history', 'extension_open', 'extension_reload', 'extension_screenshot', 'extension_logs'])
  expect(EXTENSION_TOOL_NAMES).toStrictEqual(EXTENSION_COMMAND_NAMES.map(command => `extension_${command}`))
  for (const item of tools) expect(item.description).toBe(EXTENSION_COMMANDS[item.name.slice('extension_'.length) as keyof typeof EXTENSION_COMMANDS].description)
})

it('T-U-101 posts the action, JSON input and target item and preserves its result envelope', async () => {
  const result = {ok: true, action: 'set-price', changed: ['stock:ABC'], change: 'ch_123'}
  const fetcher = host(result)
  const args = {extension: 'inventory', action: 'set-price', input: {price: 40, sku: 'ABC'}, item: 'Shop'}
  const call = tool('extension_call')
  expect(Value.Check(call.parameters, args)).toBe(true)
  const reply = await call.execute('call', args, new AbortController().signal)
  expect(reply.details).toStrictEqual(result)
  const options = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1]
  expect(JSON.parse(String(options.body))).toMatchObject({method:'cate.extension.call', args})
})

it('T-U-164 the agent pages a long records result as the command line does: extension_call takes limit and cursor and passes them on', async () => {
  const result = {ok: true, action: 'list-contacts', result: [{id: 'c51'}], changed: [], next: null}
  const fetcher = host(result)
  const args = {extension: 'crm', action: 'list-contacts', input: {}, limit: 50, cursor: 'c_50'}
  const call = tool('extension_call')
  expect(Value.Check(call.parameters, args)).toBe(true)
  expect(Value.Check(call.parameters, {...args, limit: 0})).toBe(false)
  await call.execute('call', args, new AbortController().signal)
  const options = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1]
  expect(JSON.parse(String(options.body)).args).toStrictEqual(args)
})

it('T-U-102 preserves a refusal code and adds the action help for invalid input', async () => {
  host({ok:false,code:'invalid-input',message:'sku is required.'})
  const call = tool('extension_call')
  await expect(call.execute('id', {extension:'inventory',action:'set-price',input:{}}, new AbortController().signal))
    .rejects.toThrow(cliText('agentExtensions.describeHint', { message: 'sku is required.', extension: 'inventory', action: 'set-price' }))
})

it('there is no remove or delete tool', () => {
  expect(registered().some(item => /remove|delete|uninstall/.test(item.name))).toBe(false)
})

it('each tool posts its arguments to its cate.extension method', async () => {
  const result = { ok: true, extensions: [] }
  const fetcher = host(result)
  for (const item of registered()) {
    const args = { extension: 'sticky-board' }; const signal = new AbortController().signal
    expect((await item.execute('call', args, signal)).details).toStrictEqual(result)
    expect(fetcher).toHaveBeenLastCalledWith('http://localhost/invoke', expect.objectContaining({
      method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
      // Beside their arguments, the two tools that leave a card ask for what it is drawn from; the others ask for nothing.
      body: JSON.stringify({ method: `cate.extension.${item.name.slice('extension_'.length)}`, args: ['extension_add', 'extension_open'].includes(item.name) ? { ...args, withLabels: true } : args }), signal }))
    expect(args).toStrictEqual({ extension: 'sticky-board' })
  }
  expect(fetcher).toHaveBeenCalledTimes(EXTENSION_COMMAND_NAMES.length)
})

it('T-U-016: what the host sends for the install card and the Ready card is laid over the tool\'s result; a result with none is passed on as it is', async () => {
  const reference = { status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board' }, installedVersion: null, newVersion: 1, moreAccess: [], requestId: 'int_a91c44' }
  const accessEntries = [{ id: 'own', kind: 'own', records: 'notes' }]
  host({ ...reference, labels: { extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, accessEntries } })
  const added = await tool('extension_add').execute('call', { folder: '~/.cooperate/apps/sticky-board' }, new AbortController().signal)
  const card = { ...reference, extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, accessEntries }
  expect(added.details).toStrictEqual(card)
  expect(JSON.parse((added.content[0] as { text: string }).text)).toStrictEqual(card)
  expect(added.details).not.toHaveProperty('labels')

  const opened = { panelId: 'pnl_1', item: { id: 'itm_7c2e19', name: 'Vendor renewal' }, record: null, focused: false, alreadyOpen: false }
  host({ ...opened, labels: { madeReady: true } })
  expect((await tool('extension_open').execute('call', { target: 'itm_7c2e19' }, new AbortController().signal)).details).toStrictEqual({ ...opened, madeReady: true })
  host(opened)
  expect((await tool('extension_open').execute('call', { target: 'itm_7c2e19' }, new AbortController().signal)).details).toStrictEqual(opened)
  // Labels that aren't a set of keys are left where they are.
  host({ ...opened, labels: ['x'] })
  expect((await tool('extension_open').execute('call', { target: 'itm_7c2e19' }, new AbortController().signal)).details).toStrictEqual({ ...opened, labels: ['x'] })
})

it('T-U-016: a tool that leaves no card returns the command\'s own keys, even from a host that sends labels', async () => {
  const reloaded = { extension: 'sticky-board', version: 3, reloaded: ['pnl_1'] }
  const fetcher = host({ ...reloaded, labels: { name: 'Sticky Board' } })
  const result = await tool('extension_reload').execute('call', { extension: 'sticky-board' }, new AbortController().signal)
  expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toStrictEqual({ method: 'cate.extension.reload', args: { extension: 'sticky-board' } })
  // The host answers a request without `withLabels` with exactly this.
  host(reloaded)
  const plain = await tool('extension_reload').execute('call', { extension: 'sticky-board' }, new AbortController().signal)
  expect(Object.keys(plain.details)).toStrictEqual(['extension', 'version', 'reloaded'])
  expect(Object.keys(JSON.parse((plain.content[0] as { text: string }).text))).toStrictEqual(['extension', 'version', 'reloaded'])
  // Labels it never asked for are not laid over its result as keys of its own.
  expect(result.details).not.toHaveProperty('name')
  for (const name of ['extension_call', 'extension_list', 'extension_describe', 'extension_logs']) {
    host({ ok: true, labels: { name: 'Sticky Board' } })
    expect((await tool(name).execute('call', name === 'extension_list' ? {} : { extension: 'sticky-board' }, new AbortController().signal)).details, name).not.toHaveProperty('name')
  }
})

it('the schemas come from the command table: positionals required, options optional and typed', () => {
  expect(Value.Check(tool('extension_list').parameters, {})).toBe(true)
  expect(Value.Check(tool('extension_list').parameters, { extension: 'x' })).toBe(false)
  for (const name of ['extension_describe', 'extension_reload', 'extension_screenshot', 'extension_logs']) {
    expect(Value.Check(tool(name).parameters, {}), name).toBe(false)
    expect(Value.Check(tool(name).parameters, { extension: '' }), name).toBe(false)
    expect(Value.Check(tool(name).parameters, { extension: 'sticky-board' }), name).toBe(true)
    expect(Value.Check(tool(name).parameters, { extension: 'sticky-board', extra: 1 }), name).toBe(false)
  }
  expect(Value.Check(tool('extension_add').parameters, { folder: '~/.cooperate/apps/sticky-board' })).toBe(true)
  expect(Value.Check(tool('extension_add').parameters, { extension: 'sticky-board' })).toBe(false)
  expect(Value.Check(tool('extension_open').parameters, { target: 'itm_3be771', record: 'person_d1a2b3' })).toBe(true)
  expect(Value.Check(tool('extension_open').parameters, { target: 'itm_3be771', fit: true })).toBe(true)
  expect(Value.Check(tool('extension_open').parameters, { record: 'person_d1a2b3' })).toBe(false)
  expect(Value.Check(tool('extension_screenshot').parameters, { extension: 'sticky-board', item: 'itm_7c2e19', width: 420, theme: 'dark', out: '/tmp/s.png' })).toBe(true)
  for (const width of ['420', 0, 4.5]) expect(Value.Check(tool('extension_screenshot').parameters, { extension: 'sticky-board', width }), String(width)).toBe(false)
  expect(Value.Check(tool('extension_logs').parameters, { extension: 'sticky-board', since: '2026-11-12T16:00:00Z', limit: 3 })).toBe(true)
  expect(Value.Check(tool('extension_logs').parameters, { extension: 'sticky-board', limit: 'three' })).toBe(false)
  // Every field and option of the table is a parameter, and nothing else is.
  for (const command of EXTENSION_COMMAND_NAMES) {
    const definition = EXTENSION_COMMANDS[command]
    expect(Object.keys(tool(`extension_${command}`).parameters.properties).sort(), command).toStrictEqual([...definition.fields, ...Object.keys(definition.options)].sort())
    expect([...(tool(`extension_${command}`).parameters.required ?? [])].sort(), command).toStrictEqual([...definition.fields, ...('required' in definition ? definition.required : [])].sort())
  }
})

it('a refused call is thrown; no host connection is a failure too', async () => {
  const refusal = { ok: false, code: 'invalid-extension', problems: [{ file: 'index.html', message: 'missing' }], message: 'index.html: missing' }
  host(refusal)
  await expect(tool('extension_add').execute('c1', { folder: '~/x' }, new AbortController().signal)).rejects.toThrow(JSON.stringify({ ok: false, code: refusal.code, message: refusal.message, action: 'extension_add', problems: refusal.problems }))
  await expect(tool('extension_screenshot').execute('c2', { extension: 'x' }, new AbortController().signal)).rejects.toThrow('invalid-extension')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
  await expect(tool('extension_open').execute('c3', { target: 'x' }, new AbortController().signal)).rejects.toThrow('host-unavailable')
  vi.unstubAllEnvs()
  await expect(tool('extension_list').execute('c4', {}, new AbortController().signal)).rejects.toThrow('no-actor')
})

it('a cancelled call rethrows the cancellation, not a refusal', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const controller = new AbortController(); controller.abort()
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('aborted') }))
  await expect(tool('extension_logs').execute('c', { extension: 'x' }, controller.signal)).rejects.toThrow('aborted')
})

it('a pending install is a result, not a failure', async () => {
  const pending = { status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board' }, installedVersion: null, newVersion: 1, moreAccess: [], requestId: 'int_1' }
  host(pending)
  const result = await tool('extension_add').execute('c', { folder: '~/.cooperate/apps/sticky-board' }, new AbortController().signal)
  expect(JSON.parse(result.content[0].text)).toStrictEqual(pending)
})

it('T-U-072: the screenshot comes back as an image plus text findings', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'extension-shot-')), 'shot.png')
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const shot = { path: file, width: 420, height: 640, errors: [{ message: 'Boom', line: 212 }], loadFailures: ['./fonts/caveat.woff2'], outline: 'toolbar: + Note', timedOut: false }
  host(shot)
  const result = await tool('extension_screenshot').execute('c', { extension: 'sticky-board', width: 420 }, new AbortController().signal)
  expect(result.content[0]).toStrictEqual({ type: 'image', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), mimeType: 'image/png' })
  expect(JSON.parse(result.content[1].text)).toMatchObject({ errors: [{ message: 'Boom', line: 212 }], loadFailures: ['./fonts/caveat.woff2'], outline: 'toolbar: + Note', timedOut: false })
  expect(result.details).toStrictEqual(shot)
})

it('scales a wide screenshot for the model and keeps the original file', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'extension-shot-')), 'shot.png')
  const png = await sharp({ create: { width: 4000, height: 400, channels: 3, background: 'white' } }).png().toBuffer()
  fs.writeFileSync(file, png)
  host({ path: file, width: 4000, height: 400, outline: 'content' })
  const result = await tool('extension_screenshot').execute('c', { extension: 'x' }, new AbortController().signal)
  expect(await sharp(Buffer.from(result.content[0].data, 'base64')).metadata()).toMatchObject({ width: 3000, height: 300 })
  expect(JSON.parse(result.content[1].text)).toMatchObject({ width: 4000, height: 400, attachedSize: { width: 3000, height: 300 } })
  expect(fs.readFileSync(file)).toStrictEqual(png)
})

it('a missing or empty PNG, or a blank render, still returns the text findings and no image', async () => {
  host({ path: '/nonexistent/shot.png', width: 600, height: 0, errors: [], loadFailures: [], outline: '', timedOut: true })
  const missing = await tool('extension_screenshot').execute('c', { extension: 'x' }, new AbortController().signal)
  expect(missing.content).toHaveLength(1)
  expect(JSON.parse(missing.content[0].text)).toMatchObject({ blank: true, timedOut: true })
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'extension-shot-')), 'shot.png')
  fs.writeFileSync(file, Buffer.alloc(0))
  host({ path: file, width: 600, height: 400, errors: [], loadFailures: [], outline: 'h2 Notes', timedOut: false })
  const empty = await tool('extension_screenshot').execute('c', { extension: 'x' }, new AbortController().signal)
  expect(empty.content.some((part: { type: string }) => part.type === 'image')).toBe(false)
  expect(JSON.parse(empty.content[0].text)).toMatchObject({ path: file, outline: 'h2 Notes' })
  expect(JSON.parse(empty.content[0].text)).not.toHaveProperty('blank')
})

it('the Extensions section is added only when an extension tool is active', async () => {
  const hooks = new Map<string, any>()
  const hook = (active: string[]) => { register({ registerTool: () => {}, on: (name: string, fn: unknown) => hooks.set(name, fn), getActiveTools: () => active } as never); return hooks.get('before_agent_start') }
  expect(await hook(['read', 'data_list'])({ systemPrompt: 'Base' })).toBeUndefined()
  expect((await hook(['extension_logs'])({ systemPrompt: 'Base' })).systemPrompt).toBe(`Base\n\n${EXTENSIONS_SECTION}`)
  for (const text of ['cooperate-build-extension', '`extension_screenshot`', '`extension_logs`', '`extension_open`', '`extension_reload`', 'Only the user approves', 'Only the user removes']) expect(EXTENSIONS_SECTION).toContain(text)
  expect(EXTENSIONS_SECTION).not.toMatch(/\bPi\b|\bapps?\b/)
})

it('the pack is listed in the sleep configuration and every tool in the guard table, writes guarded', () => {
  expect(SLEEP_SAFE_EXTENSIONS.has('cooperate-extensions')).toBe(true)
  for (const command of EXTENSION_COMMAND_NAMES) {
    const name = `extension_${command}`
    expect(CATE_GUARD_TABLE[name], name).toStrictEqual({ method: `cate.extension.${command}`, guarded: EXTENSION_COMMANDS[command].access === 'write' })
  }
  expect(EXTENSION_COMMAND_NAMES.filter(command => isGuarded(`extension_${command}`))).toStrictEqual(['call', 'add', 'open', 'reload'])
})

it('every tool has activity text that says "extension" and "the agent", never "app" or "Pi"', () => {
  expect(Object.keys(activityTemplates).sort()).toStrictEqual([...EXTENSION_TOOL_NAMES].sort())
  const strings = { overview, chat } as Record<string, unknown>
  const resolve = (key: string) => key.replace(':', '.').split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], strings)
  for (const [name, entry] of Object.entries(activityTemplates)) {
    for (const key of [entry.template, entry.runningVerb, entry.doneVerb]) {
      expect(typeof resolve(key), `${name}: ${key}`).toBe('string')
      expect(String(resolve(key)), key).toMatch(/extension/)
      expect(String(resolve(key)), key).not.toMatch(/\bPi\b|\bapps?\b/)
    }
  }
})

it('T-U-099 a call the host has not answered in time may still be done: it is not a host that cannot be reached', async () => {
  const server = createServer(() => { /* took the call, never answers */ })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const dispatcher = new Agent({ headersTimeout: 100 })
  vi.stubEnv('COOPERATE_API', `http://127.0.0.1:${(server.address() as AddressInfo).port}/invoke`); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', (url: string, init: object) => undiciFetch(url, { ...init, dispatcher }))
  try {
    const call = tool('extension_call').execute('c', { extension: 'x', action: 'y' }, new AbortController().signal)
    await expect(call).rejects.toThrow('still-working')
    await expect(call).rejects.toThrow(cliText('agentExtensions.stillWorking'))
  } finally { await dispatcher.destroy(); server.closeAllConnections(); server.close() }
})

it('an add sent together with an edit of the same folder checks the folder after the edit', async () => {
  let manifest = 'before', checked = ''
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', vi.fn(async () => { checked = manifest; return { json: async () => ({ result: { status: 'installed' } }) } }))
  const edit = { name: 'edit', label: 'edit', description: 'edit', parameters: Type.Object({}),
    execute: async () => { await new Promise(resolve => setTimeout(resolve, 30)); manifest = 'after'; return { content: [], details: {} } } }
  const faux = fauxProvider()
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('edit', {}), fauxToolCall('extension_add', { folder: '~/x' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('done'),
  ])
  await runAgentLoop([{ role: 'user', content: 'go', timestamp: 0 }], { messages: [], tools: [edit, tool('extension_add')] },
    { model: faux.getModel(), convertToLlm: messages => messages as never }, () => {}, undefined, (model, context, options) => faux.provider.streamSimple(model as never, context, options))
  expect(checked).toBe('after')
})
