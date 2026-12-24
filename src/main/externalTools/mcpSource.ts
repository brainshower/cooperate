import { actionPolicy } from '../../shared/externalTools/actionGroups'
import type { ActionInfo, ToolRecord } from '../../shared/externalTools/types'
import type { McpSourceDeclaration } from '../../shared/actionSchema'
import type { McpSelection, McpServerChoice, McpSourceBinding } from '../../shared/extensionData'
import { SourceError } from '../sources/fileSafety'

type Resource = McpServerChoice['datasets'][number]

/** A URI with an explicit resource parameter gives the host a stable binding across calls. */
function resourceArgument(action: ActionInfo): string | undefined {
  const fields = action.inputSchema.properties
  if (!fields || typeof fields !== 'object') return
  const candidates = Object.entries(fields).filter(([key, field]) => field && typeof field === 'object'
    && field.type === 'string' && (key === 'resourceUri' || key === 'resource_uri' || (key === 'uri' && field.format === 'uri')))
  return candidates.length === 1 ? candidates[0][0] : undefined
}

/** Whether CoOperate may run a tool the extension lists under `read`: a read, from any action or a
 *  dry run, must never change the server, whatever the source's access.
 *  The server's own marking decides: `readOnlyHint: false` or `destructiveHint: true` is a tool
 *  that changes data. With no `readOnlyHint`, the tool's group in External tools settings decides
 *  (the server's annotations, the user's own grouping, or the name), and only Reads counts. */
export function marksReadOnly(server: ToolRecord, action: ActionInfo): boolean {
  if (action.hints?.readOnlyHint === false || action.hints?.destructiveHint === true) return false
  return actionPolicy(server, action).group === 'reads'
}

function writesOnServer(server: { name: string }, tool: string, title: string) {
  return new SourceError('no-access', { key: 'extensions:mcpSources.writesOnServer', params: { server: server.name, tool, title } })
}

export function serverChoice(source: McpSourceDeclaration, server: ToolRecord, resources: Resource[], off: boolean): McpServerChoice | undefined {
  const names = [...source.tools.read, ...source.tools.write ?? []]
  const actions = names.map(name => server.knownActions?.find(a => a.name === name))
  if (!actions.every((a): a is ActionInfo => !!a)) return
  return { id: server.id, name: server.name, datasets: actions.every(resourceArgument) ? resources : [],
    settings: actions.map(action => {
      const policy = actionPolicy(server, action)
      const write = source.tools.write?.includes(action.name)
      return { tool: action.name, group: policy.group, ...(write && { write: true }), ...(!write && !marksReadOnly(server, action) && { changesData: true }),
        setting: off || !server.enabled ? 'off' : policy.setting }
    }) }
}

export function bindMcpSource(declaration: McpSourceDeclaration, selection: McpSelection, choices: McpServerChoice[]): McpSourceBinding {
  const server = choices.find(s => s.id === selection?.serverId)
  if (!server) throw new SourceError('unreachable', { key: 'extensions:mcpSources.chooseServer' })
  if (!['read', 'read-write'].includes(selection.access) || (selection.access === 'read-write' && declaration.access === 'read'))
    throw new SourceError('no-access', { key: 'extensions:mcpSources.readingOnly' })
  if (selection.access === 'read-write' && server.settings.filter(s => s.write).every(s => s.setting === 'off'))
    throw new SourceError('no-access', { key: 'extensions:mcpSources.blocksWrites', params: { server: server.name } })
  const writing = server.settings.find(s => s.changesData)
  if (writing) throw writesOnServer(server, writing.tool, declaration.title)
  const data = server.datasets.find(d => d.id === selection.dataset)
  if (!data && (selection.dataset !== null || server.datasets.length)) throw new SourceError('source-missing', { key: 'extensions:mcpSources.chooseDataAgain' })
  return { serverId: server.id, serverName: server.name, dataset: selection.dataset, dataName: data?.name ?? server.name, access: selection.access }
}

export function mcpCapability(source: McpSourceDeclaration, binding: McpSourceBinding, host: {
  server(id: string): ToolRecord | undefined
  resources(id: string): Promise<Resource[]>
  call(server: string, tool: string, args: Record<string, unknown>, acceptsArgs: (args: Record<string, unknown>) => boolean): Promise<{ error?: string; result?: unknown }>
  signedOut?(id: string): boolean
  /** The workspace has turned the server off. */
  turnedOff?(id: string): boolean
}) {
  const cannotReach = (server: ToolRecord, cause?: unknown) => new SourceError('unreachable', { key: host.signedOut?.(server.id) ? 'extensions:mcpSources.cannotReachSignedOut' : 'extensions:mcpSources.cannotReach',
    params: { title: source.title, server: server.name } }, undefined, cause)
  const readOnly = binding.access !== 'read-write' || source.access !== 'read-write'
  /** Why this tool can't run now: the server's settings turn it off, or it changes data on a read. */
  function blocked(server: ToolRecord, action: ActionInfo, write: boolean) {
    if (!write && !marksReadOnly(server, action)) return writesOnServer(server, action.name, source.title)
    const policy = actionPolicy(server, action)
    if (!server.enabled || host.turnedOff?.(server.id) || policy.setting === 'off') return new SourceError('no-access', { key: 'extensions:mcpSources.blocksTool', params: { server: server.name, tool: action.name, group: policy.group } })
  }
  /** Why an action of this access can't use the source, without calling the server: every tool it
   *  may call must be able to run (REQ-055: Off makes the action unavailable, naming the setting). */
  function status(access: 'read' | 'write'): SourceError | undefined {
    if (access === 'write' && readOnly) return new SourceError('read-only', { key: 'extensions:mcpSources.readOnly', params: { title: source.title } })
    const server = host.server(binding.serverId)
    const tools = [...source.tools.read.map(name => ({ name, write: false })), ...access === 'write' ? (source.tools.write ?? []).map(name => ({ name, write: true })) : []]
    for (const tool of tools) {
      const action = server?.knownActions?.find(a => a.name === tool.name)
      if (!server || !action) return new SourceError('unreachable', { key: 'extensions:mcpSources.cannotReachTool', params: { title: source.title, tool: tool.name, server: binding.serverName } })
      const refused = blocked(server, action, tool.write)
      if (refused) return refused
    }
  }
  async function invoke(write: boolean, tool: string, args: Record<string, unknown>) {
    if (!(write ? source.tools.write : source.tools.read)?.includes(tool)) throw new SourceError('invalid-input', { key: 'extensions:mcpSources.notDeclared', params: { title: source.title, tool } })
    if (write && readOnly) throw new SourceError('read-only', { key: 'extensions:mcpSources.readOnly', params: { title: source.title } })
    const server = host.server(binding.serverId)
    const action = server?.knownActions?.find(a => a.name === tool)
    if (!server || !action) throw new SourceError('unreachable', { key: 'extensions:mcpSources.cannotReachTool', params: { title: source.title, tool, server: binding.serverName } })
    const refused = blocked(server, action, write)
    if (refused) throw refused
    let acceptsArgs = (_candidate: Record<string, unknown>) => true
    if (binding.dataset !== null) {
      const field = resourceArgument(action)
      const resources = await host.resources(server.id).catch(error => { throw cannotReach(server, error) })
      if (!field || !resources.some(r => r.id === binding.dataset && r.name === binding.dataName))
        throw new SourceError('source-missing', { key: 'extensions:mcpSources.chooseDataFor', params: { title: source.title } })
      acceptsArgs = candidate => candidate[field] === binding.dataset
      if (Object.hasOwn(args, field) && !acceptsArgs(args)) throw new SourceError('no-access', { key: 'extensions:mcpSources.otherDataset' })
      args = { ...args, [field]: binding.dataset }
    }
    const response = await host.call(server.id, tool, args, acceptsArgs)
    if (response.error) {
      const code = response.error.startsWith('APPROVAL_REQUIRED:') ? 'approval-required'
        : /^(REFUSED_OFF|DECLINED):/.test(response.error) ? 'no-access' : 'unreachable'
      throw new SourceError(code, { key: 'extensions:mcpSources.serverError', params: { title: source.title, error: response.error.replace(/^[A-Z_]+: /, '') } })
    }
    return response.result
  }
  return { read: (tool: string, args: Record<string, unknown>) => invoke(false, tool, args),
    write: (tool: string, args: Record<string, unknown>) => invoke(true, tool, args), status }
}
