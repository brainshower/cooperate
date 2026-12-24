import type { ExternalToolActivity, ToolCallEvent } from '../../shared/externalTools/types'
import type { CodingMessage, ToolMessage } from './codingStore'

export function mergeScriptToolMessages(messages: CodingMessage[], events: readonly ToolCallEvent[], actorId: string) {
  const operations = new Map<string, ToolCallEvent>()
  for (const event of events) {
    if (event.actorId === actorId && event.via === 'script' && event.callerKind === 'agent') operations.set(event.id, event)
  }
  if (!operations.size) return messages
  const groups = new Map<string, ToolCallEvent[]>()
  for (const event of operations.values()) {
    const key = JSON.stringify([event.turnId, event.toolId, event.action, event.diagnostic?.reference])
    const earlier = groups.get(key) ?? []
    earlier.push(event)
    groups.set(key, earlier)
  }
  const merged = [...messages]
  for (const calls of groups.values()) {
    const pending = calls.find(item => item.phase === 'waiting-approval')
    const latest = pending ?? calls.at(-1)!
    const details: ExternalToolActivity = {
      toolId: latest.toolId, service: latest.service, galleryId: latest.galleryId, action: latest.action, subject: latest.subject,
      group: latest.verbKind === 'read' ? 'reads' : latest.verbKind === 'change' ? 'changes' : 'sends',
      via: 'script', outcome: latest.outcome ?? 'ok', repetitions: calls.length, fix: latest.fix,
      message: latest.message, diagnostic: latest.diagnostic,
    }
    const row: ToolMessage = { type: 'tool', id: calls[0].id, toolCallId: latest.callRef ?? latest.id, name: latest.action, args: {},
      status: latest.phase === 'failed' ? 'error' : latest.phase === 'end' ? 'success' : 'running',
      createdAt: latest.at, externalTool: pending ? undefined : details }
    const next = merged.findIndex(message => 'createdAt' in message && message.createdAt !== undefined && message.createdAt > latest.at)
    merged.splice(next < 0 ? merged.length : next, 0, row)
  }
  return merged
}
