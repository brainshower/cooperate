// Test Plans: extension-sources §4.12.1, extension-sources §4.12.2, optimization-capture §4.2.12
import { describe, expect, it, vi, test } from 'vitest'
import type { McpSourceDeclaration } from '../../shared/actionSchema'
import type { ActionInfo, ToolRecord } from '../../shared/externalTools/types'
import { englishT } from '../../shared/i18n'
import { bindMcpSource, marksReadOnly, mcpCapability, serverChoice } from './mcpSource'
import { exceptionRecord } from '../journal/errorRecord'

const source: McpSourceDeclaration = { title: 'Contacts', meaning: 'Contacts for the CRM', kind: 'mcp', access: 'read-write', tools: { read: ['get'], write: ['update'] } }
const server: ToolRecord = { id: 's', name: 'Sheets', kind: 'program', enabled: true, signIn: 'none',
  actions: { update: { group: 'changes', setting: 'ask' } },
  knownActions: ['get', 'update'].map(name => ({ name, inputSchema: { type: 'object', properties: { resourceUri: { type: 'string' } } } })) }
const resources = [{ id: 'sheet://1', name: 'Contacts' }]
const choice = serverChoice(source, server, resources, false)!
const binding = bindMcpSource(source, { serverId: 's', dataset: 'sheet://1', access: 'read-write' }, [choice])

describe('MCP sources', () => {
  it('T-U-139 exposes the original settings and only accepts a choice the server offered', () => {
    expect(choice.settings).toContainEqual({ tool: 'update', group: 'changes', setting: 'ask', write: true })
    expect(serverChoice(source, server, resources, true)?.settings.every(s => s.setting === 'off')).toBe(true)
    expect(server.actions.update.setting).toBe('ask')
    expect(() => bindMcpSource(source, { serverId: 's', dataset: null, access: 'read' }, [choice])).toThrow()
    const whole = serverChoice(source, server, [], false)!
    expect(bindMcpSource(source, { serverId: 's', dataset: null, access: 'read' }, [whole])).toMatchObject({ dataset: null, dataName: 'Sheets' })
  })
  it('T-U-140 rejects undeclared tools, writes on read-only sources, retargeted arguments and edits', async () => {
    const host = { server: () => server, resources: async () => resources, call: vi.fn(async (_server, _tool, args, acceptsArgs) => {
      expect(acceptsArgs({ resourceUri: 'sheet://2' })).toBe(false)
      return { result: args }
    }) }
    const c = mcpCapability(source, binding, host)
    await expect(c.read('get', {})).resolves.toStrictEqual({ resourceUri: 'sheet://1' })
    await expect(c.read('update', {})).rejects.toMatchObject({ code: 'invalid-input', message: englishT('extensions:mcpSources.notDeclared', { title: 'Contacts', tool: 'update' }) })
    await expect(c.write('delete', {})).rejects.toMatchObject({ code: 'invalid-input', message: englishT('extensions:mcpSources.notDeclared', { title: 'Contacts', tool: 'delete' }) })
    await expect(c.write('update', { resourceUri: 'sheet://2' })).rejects.toHaveProperty('code', 'no-access')
    await expect(mcpCapability(source, { ...binding, access: 'read' }, host).write('update', {})).rejects.toHaveProperty('code', 'read-only')
    expect(host.call).toHaveBeenCalledTimes(1)
  })
  it('asks for a new choice after rename and names a blocked setting', async () => {
    const host = { server: () => server, resources: async () => [{ ...resources[0], name: 'Renamed' }], call: vi.fn() }
    await expect(mcpCapability(source, binding, host).read('get', {})).rejects.toHaveProperty('code', 'source-missing')
    const disabled = { ...server, actions: { update: { group: 'changes' as const, setting: 'off' as const } } }
    await expect(mcpCapability(source, binding, { ...host, server: () => disabled }).write('update', {})).rejects.toThrow(englishT('extensions:mcpSources.blocksTool', { server: server.name, tool: 'update', group: 'changes' }))
    expect(host.call).not.toHaveBeenCalled()
  })
})

test('T-U-141 keeps the assigned permissions and reports the named group when a noninteractive write requires approval', async () => {
  const off = serverChoice(source,server,resources,true)!
  expect(() => bindMcpSource(source,{serverId:'s',dataset:'sheet://1',access:'read-write'},[off])).toThrow(englishT('extensions:mcpSources.blocksWrites', { server: server.name }))
  expect(bindMcpSource(source,{serverId:'s',dataset:'sheet://1',access:'read'},[off]).access).toBe('read')
  const call=vi.fn(async()=>({error:'APPROVAL_REQUIRED: Sheets has changes set to Ask.'}))
  const capability=mcpCapability(source,binding,{server:()=>server,resources:async()=>resources,call})
  await expect(capability.write('update',{})).rejects.toMatchObject({code:'approval-required',message:expect.stringContaining('changes set to Ask')})
  expect(server.actions.update.setting).toBe('ask')
})

test('T-U-140 takes a read tool as reading only when the server and its settings group agree', () => {
  const tool = (name: string, hints?: ActionInfo['hints']) => ({ name, inputSchema: { type: 'object' as const }, ...(hints && { hints }) })
  expect(marksReadOnly(server, tool('list_names', { readOnlyHint: true }))).toBe(true)
  expect(marksReadOnly(server, tool('list_names', { readOnlyHint: false }))).toBe(false)
  expect(marksReadOnly(server, tool('list_names', { readOnlyHint: true, destructiveHint: true }))).toBe(false)
  // No annotation: the External tools group decides, from the name or the user's own grouping.
  expect(marksReadOnly(server, tool('search_names'))).toBe(true)
  expect(marksReadOnly(server, tool('tidy_names'))).toBe(false)
  expect(marksReadOnly({ ...server, actions: { tidy_names: { group: 'reads' } } }, tool('tidy_names'))).toBe(true)
  expect(marksReadOnly({ ...server, actions: { search_names: { group: 'changes' } } }, tool('search_names'))).toBe(false)
  // The server's own marking wins over the user's grouping.
  expect(marksReadOnly({ ...server, actions: { list_names: { group: 'reads' } } }, tool('list_names', { readOnlyHint: false }))).toBe(false)
})

test('T-U-24.1.56 keeps the server failure as the cause when a source cannot reach its server', async () => {
  const failure = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' })
  const host = { server: () => server, resources: async () => { throw failure }, call: vi.fn() }
  const error = await mcpCapability(source, binding, host).read('get', {}).catch(caught => caught)
  expect(error).toMatchObject({ code: 'unreachable' })
  expect(exceptionRecord(error).causes).toStrictEqual([expect.objectContaining({ name: 'Error', code: 'ECONNREFUSED' })])
})
