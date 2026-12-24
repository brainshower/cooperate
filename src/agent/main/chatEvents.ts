import { englishT } from '../../shared/i18n'
import { withFileAccess, type WorkspaceFileAccess } from '../../main/runtime/withFileAccess'
import { randomUUID } from 'node:crypto'
import { KeyedLock } from '../../main/keyedLock'
import { runtimes } from '../../main/runtime/runtimeManager'
import { parseLocator } from '../../shared/runtimeLocator'
import type { ChatEvent, ChatEventEntry, EventMessage } from '../../shared/chatEvents'
import { agentErrorCode } from '../../shared/agentErrorMessage'
import type { FailurePlace } from '../../shared/modelServerPlace'
import type { CateAgentModelRef } from '../../shared/types'

const writes = new KeyedLock()
/** Appended to a chat's transcript path: `<session>.jsonl.events.jsonl`. */
export const chatEventsSuffix = '.events.jsonl'
// Runtime RPC serializes Error.message, not Node's optional code property.
export const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  || error instanceof Error && /^ENOENT:/.test(error.message)

/** Main is the sole writer. Pi never opens this sidecar (ASSUMPTION-01). */
export async function appendChatEvent(sessionFile: string, event: ChatEvent, access: WorkspaceFileAccess): Promise<EventMessage> {
  return writes.run(sessionFile, async () => {
    const { runtimeId, path } = parseLocator(sessionFile)
    const file = withFileAccess(runtimes.resolve(runtimeId), access).file
    const target = path + chatEventsSuffix
    let previous = ''
    try { previous = await file.readFile(target, access) } catch (error) {
      if (!isMissing(error)) throw error
    }
    const entry: ChatEventEntry = { type: 'custom', id: randomUUID(), timestamp: event.at, customType: 'cate.chatEvent', data: event }
    await file.writeFile(target, previous + JSON.stringify(entry) + '\n', access)
    return { type: 'event', id: entry.id, event }
  })
}

export async function readChatEvents(sessionFile: string, access: WorkspaceFileAccess): Promise<string> {
  const { runtimeId, path } = parseLocator(sessionFile)
  try { return await withFileAccess(runtimes.resolve(runtimeId), access).file.readFile(path + chatEventsSuffix, access) } catch (error) {
    if (!isMissing(error)) throw error
    return ''
  }
}

/** Update a display-only compaction snapshot once its after-count is known. */
export async function updateChatEvent(sessionFile: string, message: EventMessage, access: WorkspaceFileAccess, beforeEntryId?: string): Promise<void> {
  await writes.run(sessionFile, async () => {
    const { runtimeId, path } = parseLocator(sessionFile)
    const file = withFileAccess(runtimes.resolve(runtimeId), access).file
    const rows = (await file.readFile(path + chatEventsSuffix, access)).split('\n').filter(Boolean).map(line => JSON.parse(line) as ChatEventEntry)
    const index = rows.findIndex(row => row.id === message.id)
    if (index < 0) throw new Error(englishT('agent:chatEvents.eventMissing'))
    rows[index] = { ...rows[index], data: message.event, ...(beforeEntryId ? { beforeEntryId } : {}) }
    await file.writeFile(path + chatEventsSuffix, rows.map(row => JSON.stringify(row)).join('\n') + '\n', access)
  })
}

/** Always-On Server REQ-018: the record of a failed turn, saved beside the
 *  chat so a reopened chat rebuilds the row the person saw: its code (as the
 *  live row worded it), where it happened, and the model that failed. */
export function failureEvent(
  failed: { errorMessage?: string; errorPlace?: FailurePlace },
  lastAssistant: Record<string, unknown>,
  at: string,
  connection?: Pick<CateAgentModelRef, 'method' | 'endpointName'>,
): Extract<ChatEvent, { kind: 'failure' }> {
  const { provider, model, timestamp } = lastAssistant
  return {
    kind: 'failure', at, code: agentErrorCode(failed.errorMessage ?? ''),
    ...(failed.errorPlace ? { place: failed.errorPlace } : {}),
    ...(typeof provider === 'string' && typeof model === 'string' ? { model: {
      provider, model,
      ...(connection?.method ? { method: connection.method } : {}),
      ...(connection?.endpointName ? { endpointName: connection.endpointName } : {}),
    } } : {}),
    ...(typeof timestamp === 'number' ? { messageAt: timestamp } : {}),
  }
}
