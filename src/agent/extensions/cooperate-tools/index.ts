import { cliText } from '../../../shared/i18n/cliText'
import type { ExtensionAPI, ToolDefinition, AgentToolResult } from '@earendil-works/pi-coding-agent'
import { Type, type TSchema } from 'typebox'
import { IMPORT_SOURCES } from '../../../shared/externalTools/imports'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { AgentTool, ExternalToolActivity, ToolProposal } from '../../../shared/externalTools/types'

const LIMIT = 80
const unreachable = '__external_tools_unreachable__'
type CallReply = {
  result?: { content?: { type: string; text?: string; data?: string; mimeType?: string }[]; structuredContent?: unknown }
  error?: string
  details?: { externalTool: ExternalToolActivity }
}

async function invoke<T>(method: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T | undefined> {
  const url = process.env[ENV_NAMES.API]
  const token = process.env[ENV_NAMES.TOKEN]
  if (!url || !token) return
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, args }), signal,
    })
    if (!response.ok) return
    const envelope = await response.json() as { result?: T }
    return envelope.result
  } catch (error) {
    if (signal?.aborted) throw error
  }
}

function resultText(text: string, details?: { externalTool: ExternalToolActivity }): AgentToolResult<unknown> {
  return { content: [{ type: 'text', text }], details }
}

export default function (pi: ExtensionAPI) {
  const registered = new Set<string>()
  let available: AgentTool[] = []
  async function call(callId: string, toolId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const tool = available.find(item => item.id === toolId)
    const group = tool?.actions.find(action => action.name === name)?.group ?? 'changes'
    const fallback: ExternalToolActivity = { toolId, service: tool?.name ?? '', galleryId: tool?.galleryId,
      action: name, group, via: 'tool', outcome: 'failed' }
    const reply = await invoke<CallReply>('cate.tools.call', { tool: toolId, action: name, args, callId }, signal)
    if (!reply) return resultText(unreachable, { externalTool: { ...fallback, message: { key: 'externalTools:agent.unreachable' } } })
    const externalTool = reply.details?.externalTool
    const details = { externalTool: externalTool ? { ...fallback, ...externalTool, service: externalTool.service || fallback.service } : fallback }
    if (reply.error) return resultText(reply.error, details)
    const content: AgentToolResult<unknown>['content'] = []
    for (const item of reply.result?.content ?? []) {
      if (item.type === 'text' && typeof item.text === 'string') content.push({ type: 'text', text: item.text })
      else if (item.type === 'image' && item.data && item.mimeType) content.push({ type: 'image', data: item.data, mimeType: item.mimeType })
      else content.push({ type: 'text', text: JSON.stringify(item) })
    }
    if (reply.result?.structuredContent !== undefined) content.push({ type: 'text', text: JSON.stringify(reply.result.structuredContent) })
    if (externalTool?.edited?.length) {
      content.push({ type: 'text', text: '__external_tools_edited__' + ' ' + externalTool.edited.join(', ') })
    }
    return { content, details }
  }

  function proxies(): ToolDefinition[] {
    return [
      {
        name: 'external_tools_search', label: cliText('packExternalTools.searchLabel'),
        description: 'Find available actions in External tools by service, action or description.',
        parameters: Type.Object({ query: Type.String() }),
        async execute(_id, params, signal) {
          const list = await invoke<{ tools: AgentTool[] }>('cate.tools.list', {}, signal)
          if (!list) return resultText(unreachable)
          const terms = String((params as { query: string }).query).toLowerCase().split(/\s+/).filter(Boolean)
          return resultText(JSON.stringify(list.tools.flatMap(tool => tool.actions.flatMap(action =>
            terms.every(term => `${tool.name} ${action.name} ${action.description ?? ''}`.toLowerCase().includes(term))
              ? [{ tool: tool.id, service: tool.name, action: action.name, description: action.description }] : []))))
        },
      }, {
        name: 'external_tools_describe', label: cliText('packExternalTools.describeLabel'),
        description: 'Get an External tools service and the schemas of its actions.',
        parameters: Type.Object({ tool: Type.String() }),
        async execute(_id, params, signal) {
          const tool = await invoke<AgentTool>('cate.tools.describe', { tool: (params as { tool: string }).tool }, signal)
          return resultText(tool ? JSON.stringify(tool) : unreachable)
        },
      }, {
        name: 'external_tools_call', label: cliText('packExternalTools.callLabel'),
        description: 'Call an External tools action using its published schema. The user may be asked to approve the call.',
        parameters: Type.Object({ tool: Type.String(), action: Type.String(), args: Type.Record(Type.String(), Type.Unknown()) }),
        execute(_id, params, signal) {
          const input = params as { tool: string; action: string; args: Record<string, unknown> }
          return call(_id, input.tool, input.action, input.args, signal)
        },
      },
    ]
  }

  pi.on('before_agent_start', async () => {
    const list = await invoke<{ tools: AgentTool[] }>('cate.tools.list', {}, AbortSignal.timeout(3_000)).catch(() => undefined)
    if (list && Array.isArray(list.tools)) available = list.tools
    const previous = pi.getActiveTools().filter(name => !registered.has(name))
    const names = new Set(pi.getAllTools().map(item => item.name).filter(name => !registered.has(name)))
    names.add('external_tools_propose')
    const total = available.reduce((sum, tool) => sum + tool.actions.length, 0)
    const tools = total > LIMIT ? proxies() : available.flatMap(tool => tool.actions.map(action => {
      const base = `${tool.id}_${action.name}`.replace(/[^a-z0-9_-]/gi, '_').slice(0, 60)
      let name = base, suffix = 2
      while (names.has(name)) name = `${base}_${suffix++}`
      names.add(name)
      const definition: ToolDefinition = {
        name, label: `${tool.name} · ${action.name}`, description: `${tool.name}: ${action.description ?? action.name}`,
        parameters: action.inputSchema as TSchema,
        execute: (_id, args, signal) => call(_id, tool.id, action.name, args as Record<string, unknown>, signal),
      }
      return definition
    }))
    tools.push({
      name: 'external_tools_propose', label: cliText('packExternalTools.setupLabel'),
      description: 'Show a setup card when the user asks to connect or import External tools. Provide key field names only, never key values.',
      parameters: Type.Object({ proposal: Type.Union([
        Type.Object({
          kind: Type.Literal('tool'), name: Type.String(), source: Type.Optional(Type.String()),
          url: Type.Optional(Type.String()), command: Type.Optional(Type.String()),
          args: Type.Optional(Type.Array(Type.String())),
          signIn: Type.Optional(Type.Union([Type.Literal('none'), Type.Literal('key'), Type.Literal('browser')])),
          keyFields: Type.Optional(Type.Array(Type.String())),
        }),
        Type.Object({ kind: Type.Literal('import'), source: Type.Optional(Type.Union(IMPORT_SOURCES.map(source => Type.Literal(source)))) }),
      ]) }),
      async execute(callId, params, signal) {
        const { proposal } = params as { proposal: ToolProposal }
        const reply = await invoke('cate.tools.propose', { proposal, callId }, signal)
        return resultText(reply ? JSON.stringify(reply) : '__external_tools_setup_unavailable__')
      },
    })
    const workerSelection = process.env[ENV_NAMES.ALLOWED_TOOLS]
    const allowed = workerSelection === undefined ? ['*'] : JSON.parse(workerSelection) as string[]
    const selected = tools.filter(tool => allowed.some(pattern => pattern.endsWith('*')
      ? tool.name.startsWith(pattern.slice(0, -1)) : tool.name === pattern))
    for (const tool of selected) {
      pi.registerTool(tool)
      registered.add(tool.name)
    }
    pi.setActiveTools([...previous, ...selected.map(tool => tool.name)])
  })
}
