import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { chatLink } from '../../shared/cooperateLinks'
import { readExternalToolActivity } from '../../shared/externalTools/activity'
import { parseWebResults, webSearchCall } from '../../shared/webSearchResults'
import type { ReadRecord, ReadSource } from '../../shared/provenance'
import type { WorkspaceSearchHit } from '../../shared/workspaceSearch'

type Fields = Record<string, unknown>
function fields(value: unknown): Fields {
  return value && typeof value === 'object' ? (value as Fields) : {}
}
function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
function json(line: string): Fields {
  try {
    return fields(JSON.parse(line))
  } catch {
    return {}
  }
}

const files = new Set(['read', 'workspace_read', 'workspace_outline', 'pptx_outline', 'media_transcript'])
const pages = new Set(['browser_read', 'browser_search'])
type Unnamed = 'no-address' | 'no-path'

function item(hit: WorkspaceSearchHit) {
  if (hit.chat) return { kind: 'chat', id: hit.chat.id }
  if (hit.artifact) return { kind: 'artifact', id: hit.artifact.id }
  if (hit.item)
    return {
      kind: hit.item.kind,
      id: hit.record ?? hit.item.id ?? ('container' in hit.item ? hit.item.container.id : ''),
    }
  return { kind: 'file', id: hit.path }
}

function workspaceItems(items: { kind: string; id: string }[]): ReadSource | undefined {
  const unique = new Map<string, { kind: string; id: string }>()
  for (const item of items) {
    if (item.id) unique.set(item.kind + ':' + item.id, item)
  }
  if (unique.size) return { kind: 'workspace', items: [...unique.values()] }
}

export function classifyRead(
  root: string,
  cwd: string,
  tool: string,
  input: unknown,
  details: unknown,
  text: string,
): ReadSource | Unnamed | undefined {
  const args = fields(input),
    result = fields(details)
  if (result.ok === false || result.reason === 'bot-challenge') return
  if (pages.has(tool)) {
    const url = string(result.url)
    return url ? { kind: 'web', url, title: string(result.title) } : 'no-address'
  }
  if (files.has(tool)) {
    const file = string(result.path) || string(args.path) || string(args.transcriptPath)
    if (!file) return 'no-path'
    const host = root.startsWith('/') ? path.posix : path.win32
    const absolute = host.resolve(tool === 'read' ? cwd : root, file)
    const relative = host.relative(root, absolute)
    const outside = relative === '..' || relative.startsWith('..' + host.sep) || host.isAbsolute(relative)
    return { kind: 'file', path: outside ? absolute : relative.split(host.sep).join('/') }
  }
  const search = webSearchCall(tool, input)
  if (search) {
    const results = (parseWebResults(text)?.hits ?? []).map(({ url, title }) => ({ url, title }))
    return { kind: 'search', query: search.query, results }
  }
  if (tool === 'external_tools_call') {
    const action = readExternalToolActivity(details)
    if (action?.outcome !== 'ok' || action.group !== 'reads') return
    const id =
      text
        .split('\n')
        .map((line) => json(line).id)
        .find((id) => id !== undefined) ?? json(text).id
    return {
      kind: 'tool',
      server: action.service,
      action: action.action,
      ...(typeof id === 'string' || typeof id === 'number' ? { resultId: id } : {}),
    }
  }
  if (tool === 'read_panel_messages') {
    const panel = string(result.panelId) || string(args.panelId)
    return panel ? { kind: 'workspace', panel } : undefined
  }
  if (tool === 'board_read')
    return workspaceItems([{ kind: 'card', id: string(fields(result.card).id) || string(args.card) }])
  if (tool === 'map_read' || tool === 'map_search') {
    const id = string(fields(result.map).id) || string(result.mapId) || string(args.map)
    const items = id ? [{ kind: 'map', id }] : []
    const nodes = result.nodes ?? result.matches
    if (Array.isArray(nodes))
      for (const node of nodes) {
        const id = string(fields(node).id)
        if (id) items.push({ kind: 'node', id })
      }
    // A map named in the query is context, not a hit.
    if (tool === 'map_search' && !items.some(item => item.kind === 'node')) return
    return workspaceItems(items)
  }
  if (tool === 'workspace_search') {
    const hits: WorkspaceSearchHit[] = Array.isArray(result.hits) ? result.hits : []
    return workspaceItems(hits.map(item))
  }
}

export type ReadReport =
  | { kind: 'provenance.read.unnamed'; reason: Unnamed; tool: string }
  | { kind: 'provenance.record.fail'; tool: string; error: unknown }
  | { kind: 'provenance.record'; record: ReadRecord; ms: number; missed: number }

interface Context {
  root: string
  cwd: string
  agent: string
  chat: string
  transcript: string
  model: string
  privateChat: () => Promise<boolean>
  tail: (enough: (line: string) => boolean) => Promise<string>
  append: (record: ReadRecord) => Promise<void>
  report: (event: ReadReport) => void
}

// The RPC event has the tool call id but lacks both persistent entry ids.
// Walk backwards to the user who started the call, including parallel reads.
function moment(toolCallId: string) {
  let entryId = '',
    turn = '',
    model = ''
  function enough(line: string) {
    const entry = json(line),
      message = fields(entry.message)
    if (message.role === 'toolResult' && message.toolCallId === toolCallId) entryId = string(entry.id)
    if (!entryId) return false
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      const call = message.content.find((part) => part.type === 'toolCall' && part.id === toolCallId)
      if (call) model = string(message.model)
    }
    if (message.role === 'user') turn = string(entry.id)
    return !!turn
  }
  return { enough, get: () => ({ entryId, turn, model }) }
}

const missed = new Map<string, number>()

export class ProvenanceRecorder {
  private queue = Promise.resolve()
  private calls = new Map<string, unknown>()
  constructor(private readonly context: Context) {}

  observe(event: Fields) {
    if (event.type === 'tool_execution_start') {
      this.calls.set(string(event.toolCallId), event.args)
      return
    }
    // The following message_end carries the finalized result, including
    // extension edits. Parallel calls can end before their messages are saved.
    if (event.type !== 'message_end') return
    const result = fields(event.message)
    if (result.role !== 'toolResult') return
    const id = string(result.toolCallId)
    const args = this.calls.get(id)
    this.calls.delete(id)
    if (!id || result.isError) return
    const tool = string(result.toolName)
    const at = new Date(
      typeof result.timestamp === 'number' && Number.isFinite(result.timestamp) && Math.abs(result.timestamp) <= 8.64e15
        ? result.timestamp
        : Date.now(),
    ).toISOString()
    // Return control to the agent before inspecting the result or contacting storage.
    setTimeout(() => {
      this.queue = this.queue
        .then(() => this.capture(id, tool, result, args, at))
        .catch((error) => {
          const { root, report } = this.context
          missed.set(root, (missed.get(root) ?? 0) + 1)
          report({ kind: 'provenance.record.fail', tool, error })
        })
    }, 0)
  }

  private async capture(toolCallId: string, tool: string, result: Fields, input: unknown, at: string) {
    const ctx = this.context
    const needsText = tool === 'external_tools_call' || webSearchCall(tool, input)
    const text =
      needsText && Array.isArray(result.content) ? result.content.map((part) => string(part.text)).join('\n') : ''
    const source = classifyRead(ctx.root, ctx.cwd, tool, input, result.details, text)
    if (!source) return
    if (typeof source === 'string') return ctx.report({ kind: 'provenance.read.unnamed', tool, reason: source })
    const lookup = moment(toolCallId)
    // A tool may finish before the session writer has committed its result.
    for (const delay of [0, 25, 100, 500, 1500]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      await ctx.tail(lookup.enough)
      if (lookup.get().turn) break
    }
    const { entryId, turn, model } = lookup.get()
    if (!turn || !entryId) throw new Error('ENOENT')
    const record: ReadRecord = {
      v: 1,
      id: 'prv_' + randomUUID(),
      type: 'used',
      at,
      source,
      agent: ctx.agent,
      activity: { tool, toolCallId, entryId, turn, model: model || ctx.model },
      chat: {
        id: ctx.chat,
        transcript: ctx.transcript,
        link: chatLink(ctx.chat, entryId),
        private: await ctx.privateChat(),
      },
    }
    const start = Date.now()
    await ctx.append(record)
    const count = missed.get(ctx.root) ?? 0
    missed.delete(ctx.root)
    ctx.report({ kind: 'provenance.record', record, ms: Date.now() - start, missed: count })
  }
}
