import { randomUUID } from 'node:crypto'
import type { ActorAttribution, Interrupt } from '../../shared/types'
import type { ToolApproval, ToolApprovalAnswer } from '../../shared/externalTools/types'
import { toolArgumentError } from '../../shared/externalTools/validation'
import { MessageError } from '../../shared/i18n/messageError'
import type { InterruptStore } from '../interrupts/interruptStore'

export interface ToolCaller {
  actor: ActorAttribution
  workspaceId: string
  panelId: string
  surfaceId?: string
  callerKind?: ToolApproval['callerKind']
  signal?: AbortSignal
  onApproval?: (interruptId: string) => void
}

export function validateToolApproval(approval: ToolApproval, input: unknown): asserts input is ToolApprovalAnswer {
  const invalid = () => new MessageError({ key: 'externalTools:agent.invalidArgs' })
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
  const answer = input as Partial<ToolApprovalAnswer>
  function validArgs(item: ToolApproval['items'][number], args: unknown) {
    return args === undefined || (!!args && typeof args === 'object' && !Array.isArray(args)
      && !toolArgumentError(item.schemaRef, args as Record<string, unknown>))
  }

  if ((answer.choice !== 'allow-once' && answer.choice !== 'allow-turn')
    || !Object.keys(answer).every(key => ['choice', 'args', 'items'].includes(key))) throw invalid()
  if (approval.variant === 'journal' && (answer.items !== undefined || answer.args !== undefined)) throw invalid()
  if (answer.items === undefined) {
    if (approval.items.length !== 1 || !validArgs(approval.items[0], answer.args)) throw invalid()
    return
  }
  if (answer.args !== undefined || !Array.isArray(answer.items) || answer.items.length !== approval.items.length
    || !approval.items.every((item, index) => {
      const reply = answer.items![index]
      return reply && reply.id === item.id && (reply.dropped === undefined || reply.dropped === true)
        && Object.keys(reply).every(key => ['id', 'args', 'dropped'].includes(key))
        && (reply.dropped ? reply.args === undefined : validArgs(item, reply.args))
    })) throw invalid()
}

export function waitForToolApproval(authority: InterruptStore, caller: ToolCaller, approval: Omit<ToolApproval, 'items' | 'callerKind'>,
  args: Record<string, unknown>, schemaRef: ToolApproval['items'][number]['schemaRef'], summary: string) {
  const callerKind = caller.callerKind ?? 'agent'
  const batchKey = approval.variant === 'journal' ? undefined : JSON.stringify([caller.actor.id, approval.toolId, approval.action])
  const item = { id: randomUUID(), args, schemaRef, summary }
  const pending = batchKey === undefined ? undefined : authority.listPending().find(record => record.workspaceId === caller.workspaceId
    && 'toolApproval' in record.payload && record.payload.toolApproval.batchKey === batchKey)
  const record = pending ? authority.appendToolApproval(pending.id, item) : authority.create({
    actor: caller.actor, workspaceId: caller.workspaceId, askerPanelId: caller.panelId, surfaceId: caller.surfaceId, source: 'external-tool',
    reason: 'authorize', reversibility: approval.group === 'sends' ? 'irreversible' : 'reversible',
    payload: { toolApproval: { ...approval, batchKey, callerKind, items: [item] } },
  })
  return new Promise<{ record: Interrupt; itemId: string }>((resolve, reject) => {
    const cleanup = () => {
      stop()
      caller.signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      authority.removeToolApprovalItem(record.id, item.id)
      reject(caller.signal?.reason)
    }
    const stop = authority.subscribe((next, event) => {
      if (event === 'resolved' && next.id === record.id) {
        cleanup()
        resolve({ record: next, itemId: item.id })
      }
    })
    if (caller.signal?.aborted) { abort(); return }
    caller.signal?.addEventListener('abort', abort, { once: true })
    caller.onApproval?.(record.id)
    const current = authority.get(record.id)
    if (current && current.state !== 'pending') {
      cleanup()
      resolve({ record: current, itemId: item.id })
    }
  })
}
