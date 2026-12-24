import { AsyncLocalStorage } from 'node:async_hooks'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from '@modelcontextprotocol/sdk/types.js'
import type { ToolApproval, ToolQuestion, ToolQuestionField } from '../../shared/externalTools/types'
import { toolQuestionAnswer } from '../../shared/externalTools/questionAnswer'
import { toolArgumentError } from '../../shared/externalTools/validation'
import type { InterruptStore } from '../interrupts/interruptStore'
import type { ToolCaller } from './approvals'

type Fields = Record<string, unknown>
const record = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value)
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')

export function elicitationFields(schema: unknown): ToolQuestionField[] | undefined {
  if (!record(schema) || schema.type !== 'object' || !record(schema.properties)) return
  const properties = Object.entries(schema.properties)
  if (properties.length > 40 || (schema.required !== undefined && !strings(schema.required))) return
  const required = new Set(schema.required as string[] | undefined)
  if ([...required].some(key => !Object.hasOwn(schema.properties as Fields, key))) return
  const output: ToolQuestionField[] = []
  for (const [key, entry] of properties) {
    if (!record(entry) || !key.trim() || /^(?:password|secret|token|api[_-]?key)$/i.test(key)) return
    const { type, title, description, minimum, maximum, minLength, maxLength } = entry
    const common = { key, text: typeof title === 'string' ? title : key, required: required.has(key),
      description: typeof description === 'string' ? description : undefined }
    if (type === 'boolean') {
      output.push({ ...common, kind: 'boolean', choices: ['true', 'false'] })
    } else if (type === 'number' || type === 'integer') {
      output.push({ ...common, kind: type, min: typeof minimum === 'number' ? minimum : undefined,
        max: typeof maximum === 'number' ? maximum : undefined })
    } else if (type === 'string') {
      if (strings(entry.enum) && entry.enum.length) {
        output.push({ ...common, kind: 'choice', choices: entry.enum, labels: strings(entry.enumNames) ? entry.enumNames : undefined })
      } else if (Array.isArray(entry.oneOf) && entry.oneOf.length && entry.oneOf.every(option => record(option) && typeof option.const === 'string' && typeof option.title === 'string')) {
        output.push({ ...common, kind: 'choice', choices: entry.oneOf.map(option => String(option.const)), labels: entry.oneOf.map(option => String(option.title)) })
      } else if (!('enum' in entry) && !('oneOf' in entry) && entry.format !== 'password') {
        output.push({ ...common, kind: 'string', minLength: typeof minLength === 'number' ? minLength : undefined,
          maxLength: typeof maxLength === 'number' ? maxLength : undefined })
      } else return
    } else return
  }
  return output
}

type Ask = (input: ElicitRequest['params'], signal: AbortSignal, resumeClock: () => void) => Promise<ElicitResult>

type RequestId = string | number
interface ActiveCall {
  ask?: Ask
  signal: AbortSignal
  id?: RequestId
}

/** The SDK delivers HTTP questions from the originating POST's async stream,
 * but does not expose its id to client handlers. Preserve that association
 * across transport.send and the SDK's stream reader. */
export function connectElicitation(client: Client, transport: Transport, program: boolean) {
  const context = new AsyncLocalStorage<ActiveCall>()
  const calls = new Map<RequestId, ActiveCall>()
  const send = transport.send.bind(transport)
  transport.send = (message, options) => {
    const owner = context.getStore()
    if (owner && 'method' in message && message.method === 'tools/call' && 'id' in message) {
      owner.id = message.id
      calls.set(message.id, owner)
    }
    return send(message, options)
  }
  client.setRequestHandler(ElicitRequestSchema, async (request, extra): Promise<ElicitResult> => {
    const related = extra._meta?.relatedRequestId
    const stream = context.getStore()
    // Stdio has one shared input stream. An untagged question can only be
    // attributed when exactly one call is outstanding.
    const owner = stream ?? (program ? (
      typeof related === 'number' || typeof related === 'string' ? calls.get(related)
        : calls.size === 1 ? calls.values().next().value : undefined
    ) : undefined)
    if (!owner?.ask || owner.id === undefined || calls.get(owner.id) !== owner ||
      owner.signal.aborted || request.params.mode === 'url') return { action: 'decline' }
    const progressToken = owner.id
    const pulse = () => transport.onmessage?.({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress: 0 } })
    pulse()
    const heartbeat = setInterval(pulse, 10_000)
    heartbeat.unref()
    try {
      return await owner.ask(request.params, AbortSignal.any([extra.signal, owner.signal]), pulse)
    } finally {
      clearInterval(heartbeat)
    }
  })
  return async <T>(ask: Ask | undefined, signal: AbortSignal, work: () => Promise<T>) => {
    const owner: ActiveCall = { ask, signal }
    try { return await context.run(owner, work) }
    finally { if (owner.id !== undefined) calls.delete(owner.id) }
  }
}

export async function askToolQuestion(authority: InterruptStore, caller: ToolCaller,
  tool: Omit<ToolQuestion, 'questions' | 'message'>, params: ElicitRequest['params'], signal: AbortSignal,
  onWaiting: (id: string) => void, containsCredential: (args: Fields) => Promise<boolean>, onDecline?: () => void): Promise<ElicitResult> {
  if (params.mode === 'url' || signal.aborted || !caller.panelId) return { action: 'decline' }
  const questions = elicitationFields(params.requestedSchema)
  if (!questions || await containsCredential({ message: params.message, questions })) return { action: 'decline' }
  if (signal.aborted) return { action: 'cancel' }
  const item = authority.create({ source: 'external-tool', reason: 'question',
    workspaceId: caller.workspaceId, actor: caller.actor, askerPanelId: caller.panelId, surfaceId: caller.surfaceId,
    affordances: { accept: true, decline: true, cancel: true }, payload: { toolQuestion: { ...tool, message: params.message, questions } },
  })
  const answered = new Promise<import('../../shared/types').Interrupt>(resolve => {
    const abort = () => {
      if (authority.get(item.id)?.state === 'pending') authority.resolve(item.id, 'cancel', { cancelledBy: 'asker-exit' })
    }
    const off = authority.subscribe((next, event) => {
      if (event !== 'resolved' || next.id !== item.id) return
      off()
      signal.removeEventListener('abort', abort)
      resolve(next)
    })
    signal.addEventListener('abort', abort)
    if (signal.aborted) abort()
  })
  onWaiting(item.id)
  const result = await answered
  if (result.resolution === 'decline') {
    onDecline?.()
    return { action: 'decline' }
  }
  if (result.resolution !== 'accept' || signal.aborted) return { action: 'cancel' }
  const content = toolQuestionAnswer(questions, result.answer)
  const schema: ToolApproval['items'][number]['schemaRef'] = params.requestedSchema
  if (!content || toolArgumentError(schema, content) || await containsCredential(content)) return { action: 'decline' }
  return { action: 'accept', content }
}
