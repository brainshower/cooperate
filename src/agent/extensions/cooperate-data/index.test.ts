import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Agent, fetch as undiciFetch } from 'undici'
import { cliText } from '../../../shared/i18n/cliText'
import { afterEach, expect, vi, test } from 'vitest'
import { Value } from 'typebox/value'
vi.mock('../../../main/actorStore', () => ({ actorStore: { getActor: vi.fn(), listActors: () => [], subscribe: vi.fn() } }))
import { resourceAccess } from '../../../main/agents/agentResourceAccess'
import { commandTableAccess, pauseBlocksMethod } from '../../../main/agents/pauseStore'
import { cliPermissionForMethod, cliPermissionForRequest } from '../../../shared/cliPermissions'
import { DATA_COMMANDS, DATA_COMMAND_NAMES, DATA_READ_COMMANDS, DATA_WRITE_COMMANDS } from '../../../shared/dataCommands'
import { EXTENSION_COMMANDS, EXTENSION_COMMAND_NAMES } from '../../../shared/extensionCommands'
import overview from '../../../shared/i18n/locales/en/overview.json'
import chat from '../../../shared/i18n/locales/en/chat.json'
import { SLEEP_SAFE_EXTENSIONS } from '../../main/sleepConfiguration'
import { CATE_GUARD_TABLE, isGuarded } from '../cooperate-voice/guardTable'
import { activityTemplates } from './activity'
import register, { DATA_SECTION, DATA_TOOL_NAMES } from './index'

/** A stand-in for Pi that keeps the tools and hooks and ignores everything else. */
function pi(active: string[] = []) {
  const tools: any[] = []; const hooks = new Map<string, any[]>(); const commands: string[] = []
  register({
    registerTool: (tool: unknown) => tools.push(tool), registerCommand: (name: string) => commands.push(name),
    on: (name: string, fn: unknown) => hooks.set(name, [...(hooks.get(name) ?? []), fn]),
    getActiveTools: () => active, appendEntry: () => {}, sendUserMessage: () => {},
  } as never)
  return { tools, hooks, commands }
}
const tool = (name: string) => pi().tools.find(item => item.name === name)
const host = (result: unknown) => {
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const fetcher = vi.fn(async () => ({ json: async () => ({ result }) })); vi.stubGlobal('fetch', fetcher)
  return fetcher
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

test('T-U-099 a data tool for every command, in table order, each with the command\'s description', () => {
  const { tools } = pi()
  expect(tools.map(item => item.name)).toEqual(['data_list', 'data_describe', 'data_show', 'data_records', 'data_read', 'data_history', 'data_join', 'data_new', 'data_set',
    'data_add', 'data_edit', 'data_remove', 'data_attach', 'data_detach', 'data_apply', 'data_archive', 'data_restore', 'data_backups', 'data_revert', 'data_sheets', 'data_switch'])
  expect(DATA_TOOL_NAMES).toEqual(DATA_COMMAND_NAMES.map(command => `data_${command}`))
  for (const item of tools) expect(item.description).toBe(DATA_COMMANDS[item.name.slice('data_'.length) as keyof typeof DATA_COMMANDS].description)
})

test('T-U-099 there is no delete tool, and the pack also registers the build mode command', () => {
  expect(pi().tools.some(item => /delete/.test(item.name))).toBe(false)
  expect(pi().commands).toEqual(['extension'])
})

test('T-U-099 each tool posts its arguments to its cate.data method', async () => {
  const result = { ok: true, items: [], nextCursor: null }
  const fetcher = host(result)
  const { tools } = pi()
  for (const item of tools) {
    const args = { item: 'itm_7c2e19' }; const signal = new AbortController().signal
    const response = await item.execute('call', args, signal)
    expect(response.details).toEqual(result)
    expect(JSON.parse(response.content[0].text)).toEqual(result)
    expect(fetcher).toHaveBeenLastCalledWith('http://localhost/invoke', expect.objectContaining({
      method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: `cate.data.${item.name.slice('data_'.length)}`, args }), signal }))
  }
  expect(fetcher).toHaveBeenCalledTimes(DATA_COMMAND_NAMES.length)
})

test('T-U-099 every field and option of the table is a named parameter; only positionals and required options are required', () => {
  const renamed: Record<string, string> = { setting: 'settings' }
  for (const command of DATA_COMMAND_NAMES) {
    const definition = DATA_COMMANDS[command] as { fields: readonly string[]; optionalFields?: readonly string[]; options: Record<string, string>; required?: readonly string[] }
    const parameters = tool(`data_${command}`).parameters
    expect(Object.keys(parameters.properties).sort(), command).toEqual([...definition.fields, ...(definition.optionalFields ?? []), ...Object.keys(definition.options).map(option => renamed[option] ?? option)].sort())
    expect([...(parameters.required ?? [])].sort(), command).toEqual([...definition.fields, ...(definition.required ?? [])].sort())
    expect(parameters.additionalProperties, command).toBe(false)
  }
})

test('T-U-099 schemas accept the reference calls', () => {
  const ok = (name: string, args: unknown) => expect(Value.Check(tool(name).parameters, args), `${name} ${JSON.stringify(args)}`).toBe(true)
  ok('data_list', {})
  ok('data_list', { extension: 'sticky-board', kind: 'board', archived: true, limit: 20, cursor: 'c_9' })
  ok('data_describe', { target: 'sticky-board' })
  ok('data_show', { item: 'Vendor renewal' })
  ok('data_records', { item: 'itm_7c2e19', kind: 'note', where: ['tags~pricing'] })
  ok('data_records', { extension: 'sticky-board', kind: 'note', where: ['created>=2026-11-05'], limit: 200 })
  ok('data_read', { item: 'itm_7c2e19', record: 'note_8b10e4' })
  ok('data_history', { item: 'itm_7c2e19', record: 'note_8b10e4', since: '2026-11-12', limit: 4, cursor: 'h_0412' })
  ok('data_join', { item: 'Vendor renewal', narrative: 'I would like to put two clauses on the board.' })
  ok('data_new', { extension: 'Client Tracker', name: 'Partner pilots', kind: 'pipeline', description: '' })
  ok('data_set', { item: 'itm_7c2e19', name: 'Northwind renewal', settings: { density: 'compact', showDone: false } })
  ok('data_add', { item: 'itm_7c2e19', kind: 'note', set: { color: 'pink', x: 604, y: 64, tags: ['legal'], group: 'group_77f3d1' }, body: 'Clause 9.2 renews for 24 months, not 12' })
  ok('data_edit', { item: 'itm_7c2e19', record: 'note_8b10e4', set: { color: 'pink' }, unset: ['group'], body: '' })
  ok('data_remove', { item: 'itm_7c2e19', record: 'group_77f3d1' })
  ok('data_attach', { item: 'itm_7c2e19', record: 'note_3fa2c1', file: '~/Desktop/pricing-sheet.png', field: 'image' })
  ok('data_detach', { item: 'itm_7c2e19', record: 'note_3fa2c1', attachment: 'pricing-sheet.png' })
  ok('data_apply', { item: 'itm_7c2e19', ops: [
    { op: 'add', kind: 'group', ref: 'g1', set: { name: 'Legal', color: 'pink' } },
    { op: 'edit', record: 'note_3fa2c1', set: { group: '$g1', x: 436, y: 58 }, unset: ['tags'] },
    { op: 'remove', record: 'note_e5a001' },
  ] })
  ok('data_archive', { item: 'Conference follow-ups' })
  ok('data_restore', { item: 'itm_88a1f3' })
  ok('data_backups', { item: 'itm_51d0aa' })
  ok('data_revert', { item: 'itm_51d0aa', backup: 'bk_0412a1' })
  ok('data_sheets', { file: '~/Documents/clients.xlsx', header: 2 }); ok('data_sheets', { item: 'Clients', source: 'contacts' })
  ok('data_switch', { item: 'itm_51d0aa', source: 'contacts', sheet: 'Contacts Dec 2026' })
})

test('T-U-099 schemas refuse missing, mistyped and unknown arguments', () => {
  const bad = (name: string, args: unknown) => expect(Value.Check(tool(name).parameters, args), `${name} ${JSON.stringify(args)}`).toBe(false)
  bad('data_list', { limit: '20' }); bad('data_list', { limit: 0 }); bad('data_list', { archived: 'yes' }); bad('data_list', { item: 'x' })
  bad('data_describe', {}); bad('data_show', { item: '' }); bad('data_read', { item: 'itm_7c2e19' })
  bad('data_records', { item: 'itm_7c2e19', where: 'tags~pricing' }); bad('data_records', { item: 'itm_7c2e19', where: [''] })
  bad('data_join', { item: 'itm_7c2e19' }); bad('data_join', { item: 'itm_7c2e19', narrative: '' })
  bad('data_new', { extension: 'sticky-board' })
  bad('data_set', { item: 'itm_7c2e19', settings: 'density=compact' }); bad('data_set', { item: 'itm_7c2e19', setting: { density: 'compact' } })
  bad('data_add', { item: 'itm_7c2e19', kind: 'note', set: ['color=pink'] }); bad('data_add', { item: 'itm_7c2e19', kind: 'note', body: 4 })
  bad('data_add', { item: 'itm_7c2e19', kind: 'note', unset: ['group'] })
  bad('data_edit', { item: 'itm_7c2e19', record: 'note_1', unset: 'group' })
  bad('data_apply', { item: 'itm_7c2e19' }); bad('data_apply', { item: 'itm_7c2e19', ops: [] }); bad('data_apply', { item: 'itm_7c2e19', ops: '-' })
  bad('data_apply', { item: 'itm_7c2e19', ops: [{ op: 'delete', record: 'note_1' }] }); bad('data_apply', { item: 'itm_7c2e19', ops: [{ op: 'add', kind: 'note', extra: 1 }] })
  bad('data_apply', { item: 'itm_7c2e19', ops: Array.from({ length: 501 }, () => ({ op: 'remove', record: 'note_1' })) })
  bad('data_revert', { item: 'itm_51d0aa' })
  bad('data_sheets', { file: 'clients.xlsx', header: 0 }); bad('data_sheets', { file: 'clients.xlsx', sheet: 'Contacts' })
  bad('data_switch', { item: 'itm_51d0aa', source: 'contacts' }); bad('data_switch', { item: 'itm_51d0aa', source: 'contacts', sheet: '' })
})

test('sources: data_new and data_set take a file path, or the server and data chosen in the server question, and post them as given', async () => {
  const check = (name: string, sources: unknown) => Value.Check(tool(name).parameters, name === 'data_new' ? { extension: 'crm', name: 'Clients', sources } : { item: 'itm_7c2e19', sources })
  for (const name of ['data_new', 'data_set']) {
    expect(check(name, { customers: '/Users/sam/clients.csv' }), name).toBe(true)
    expect(check(name, { crm: { serverId: 'srv_contacts', dataset: 'people' } }), name).toBe(true)
    expect(check(name, { crm: { serverId: 'srv_contacts', dataset: null }, customers: 'clients.csv' }), name).toBe(true)
    for (const wrong of [{ crm: 4 }, { crm: { dataset: 'people' } }, { crm: { serverId: 'srv_contacts' } }, { crm: { serverId: '', dataset: 'people' } },
      { crm: { serverId: 'srv_contacts', dataset: 7 } }, { crm: { serverId: 'srv_contacts', dataset: 'people', access: 'read-write' } }, 'crm=srv_contacts'])
      expect(check(name, wrong), `${name} ${JSON.stringify(wrong)}`).toBe(false)
  }
  const fetcher = host({ ok: true, item: { id: 'itm_7c2e19', name: 'Clients' } })
  const args = { extension: 'crm', name: 'Clients', sources: { crm: { serverId: 'srv_contacts', dataset: 'people' } } }
  await tool('data_new').execute('c1', args, new AbortController().signal)
  const [, init] = fetcher.mock.calls[0] as unknown as [string, { body: string }]
  expect(JSON.parse(init.body)).toEqual({ method: 'cate.data.new', args })
})

test('T-U-099 a refused call is thrown with its details; no host connection is a failure too', async () => {
  const refusal = { ok: false, code: 'field-invalid', field: 'color', reason: 'not-allowed', allowed: ['yellow', 'pink', 'blue', 'green'], message: 'color must be one of yellow, pink, blue, green' }
  host(refusal)
  await expect(tool('data_add').execute('c1', { item: 'itm_7c2e19', kind: 'note', set: { color: 'purple' } }, new AbortController().signal)).rejects.toThrow(JSON.stringify({ ok: false, code: refusal.code, message: refusal.message, action: 'data_add', field: 'color', reason: 'not-allowed', allowed: refusal.allowed }))
  host({ ok: false, code: 'not-in-control', message: 'Ask for control with data_join.' })
  await expect(tool('data_edit').execute('c2', { item: 'itm_7c2e19', record: 'note_1', set: {} }, new AbortController().signal)).rejects.toThrow('not-in-control')
  host({ ok: false, code: 'paused', message: 'This agent is paused.' })
  await expect(tool('data_remove').execute('c3', { item: 'itm_7c2e19', record: 'note_1' }, new AbortController().signal)).rejects.toThrow('paused')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
  await expect(tool('data_show').execute('c4', { item: 'x' }, new AbortController().signal)).rejects.toThrow('host-unavailable')
  vi.unstubAllEnvs()
  await expect(tool('data_list').execute('c5', {}, new AbortController().signal)).rejects.toThrow('no-actor')
})

test('T-U-099 a pending request for control is a result, and a cancelled call rethrows the cancellation', async () => {
  const pending = { pending: true, item: { id: 'itm_7c2e19', name: 'Vendor renewal' }, requestId: 'int_5e02c1' }
  host(pending)
  expect((await tool('data_join').execute('c', { item: 'itm_7c2e19', narrative: 'Why' }, new AbortController().signal)).details).toEqual(pending)
  const controller = new AbortController(); controller.abort()
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('aborted') }))
  await expect(tool('data_list').execute('c', {}, controller.signal)).rejects.toThrow('aborted')
})

test('T-U-099 the Extension data section is added only when a data tool is active', async () => {
  const section = async (active: string[]) => {
    let prompt = 'Base'
    for (const hook of pi(active).hooks.get('before_agent_start') ?? []) prompt = (await hook({ systemPrompt: prompt }))?.systemPrompt ?? prompt
    return prompt
  }
  await expect(section(['read', 'extension_list'])).resolves.toBe('Base')
  await expect(section(['data_read'])).resolves.toBe(`Base\n\n${DATA_SECTION}`)
  for (const text of ['Any agent can read any item', '`data_join`', 'needs control', 'Never write or edit an item\'s files directly', 'only the user deletes']) expect(DATA_SECTION).toContain(text)
  expect(DATA_SECTION).not.toMatch(/\bPi\b|\bapps?\b/)
})

test('T-U-099 every data method is a read or a write in pauseStore, agentResourceAccess, cliPermissions and the guard table, as its table entry says', () => {
  expect([...DATA_READ_COMMANDS].sort()).toEqual(['backups', 'describe', 'history', 'list', 'read', 'records', 'sheets', 'show'])
  expect(DATA_READ_COMMANDS.length + DATA_WRITE_COMMANDS.length).toBe(DATA_COMMAND_NAMES.length)
  for (const command of DATA_COMMAND_NAMES) {
    const method = `cate.data.${command}`; const write = DATA_COMMANDS[command].access === 'write'
    expect(commandTableAccess(method), method).toBe(write ? 'write' : 'read')
    expect(pauseBlocksMethod(method, {}), `${method} while paused`).toBe(write)
    expect(resourceAccess(method, {}), method).toBe(write ? 'write' : 'read')
    // Terminal callers: reads sit in the Agents row's read cell, writes behind Agents control.
    expect(cliPermissionForMethod(method)?.key, method).toBe(write ? 'cliAgentControlEnabled' : 'cliAgentReadEnabled')
    expect(cliPermissionForRequest(method, {})?.access, method).toBe(write ? 'Control' : 'Read')
    expect(CATE_GUARD_TABLE[`data_${command}`], method).toEqual({ method, guarded: write })
    expect(isGuarded(`data_${command}`), method).toBe(write)
  }
})

test('T-U-099 a paused agent\'s writes are refused like board writes; its reads are not; an unknown data method fails closed', () => {
  for (const command of DATA_WRITE_COMMANDS) expect(pauseBlocksMethod(`cate.data.${command}`, { item: 'itm_7c2e19' }), command).toBe(pauseBlocksMethod('cate.board.add', {}))
  for (const command of DATA_READ_COMMANDS) expect(pauseBlocksMethod(`cate.data.${command}`, { item: 'itm_7c2e19' }), command).toBe(false)
  for (const method of ['cate.data.delete', 'cate.data.constructor', 'cate.extension.remove']) {
    expect(pauseBlocksMethod(method, {}), method).toBe(true)
    expect(resourceAccess(method, {}), method).toBe('write')
    expect(cliPermissionForMethod(method)?.key, method).toBe('cliAgentControlEnabled')
  }
  expect(commandTableAccess('cate.board.add')).toBeUndefined()
})

test('T-U-099 the extension commands are classified the same way: add, open and reload are writes', () => {
  for (const command of EXTENSION_COMMAND_NAMES) {
    const method = `cate.extension.${command}`; const write = EXTENSION_COMMANDS[command].access === 'write'
    expect(pauseBlocksMethod(method, {}), method).toBe(write)
    expect(resourceAccess(method, {}), method).toBe(write ? 'write' : 'read')
    expect(cliPermissionForMethod(method)?.key, method).toBe(write ? 'cliAgentControlEnabled' : 'cliAgentReadEnabled')
  }
  expect(EXTENSION_COMMAND_NAMES.filter(command => pauseBlocksMethod(`cate.extension.${command}`, {}))).toEqual(['call', 'add', 'open', 'reload'])
})

test('T-U-099 the pack is listed in the sleep configuration', () => {
  expect(SLEEP_SAFE_EXTENSIONS.has('cooperate-data')).toBe(true)
})

test('T-U-099 every tool has activity text, none of it saying "app" or "Pi"', () => {
  expect(Object.keys(activityTemplates).sort()).toEqual([...DATA_TOOL_NAMES].sort())
  const strings = { overview, chat } as Record<string, unknown>
  const resolve = (key: string) => key.replace(':', '.').split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], strings)
  for (const [name, entry] of Object.entries(activityTemplates)) {
    for (const key of [entry.template, entry.runningVerb, entry.doneVerb]) {
      expect(resolve(key)).toBeTypeOf('string')
      expect(String(resolve(key)), key).not.toMatch(/\bPi\b|\bapps?\b/)
    }
  }
})

test('T-U-099 a call the host has not answered in time may still be done: it is not a host that cannot be reached', async () => {
  const server = createServer(() => { /* took the call, never answers */ })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const dispatcher = new Agent({ headersTimeout: 100 })
  vi.stubEnv('COOPERATE_API', `http://127.0.0.1:${(server.address() as AddressInfo).port}/invoke`); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', (url: string, init: object) => undiciFetch(url, { ...init, dispatcher }))
  try {
    const call = tool('data_set').execute('c', { item: 'itm_1', sources: { crm: '/crm.xlsx' } }, new AbortController().signal)
    await expect(call).rejects.toThrow('still-working')
    await expect(call).rejects.toThrow(cliText('agentExtensions.stillWorking'))
  } finally { await dispatcher.destroy(); server.closeAllConnections(); server.close() }
})
