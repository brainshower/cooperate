import { randomUUID } from 'node:crypto'
import type { Runtime } from '../../main/runtime/types'
import type { WorkspaceFileAccess } from '../../main/runtime/withFileAccess'
import { formatLocator } from '../../shared/runtimeLocator'
import { t } from '../../shared/i18n'
import { chatEventsSuffix, isMissing, readChatEvents } from './chatEvents'
import { loadSessionTranscript, sessionLocation } from './sessionFiles'
import { sessionVersion } from './sessionTail'

const cutSuffix = /(?:-cut-[0-9a-f-]{36})?\.jsonl$/
const replacedFile = /-cut-[0-9a-f-]{36}\.jsonl$/

type Entry = {
  type: string
  id?: string
  parentId?: string | null
  timestamp?: string
  beforeEntryId?: string
  data?: { kind?: string; text?: string; toolCallId?: string }
  message?: { role?: string; stopReason?: string; content?: unknown; toolCallId?: string }
}

function lines(raw: string): Array<{ line: string; entry: Entry }> {
  return raw.split('\n').filter(line => line.trim()).map(line => ({ line, entry: JSON.parse(line) as Entry }))
}

/** Follow Pi's parent chain and keep the original JSON for model-visible entries. */
export function cutChatHistory(raw: string, events: string, entryId: string) {
  const [header, ...entries] = lines(raw)
  if (header?.entry.type !== 'session') return null
  const byId = new Map(entries.map(row => [row.entry.id, row]))
  const active: typeof entries = []
  for (let id = entries.at(-1)?.entry.id; id;) {
    const row = byId.get(id)
    if (!row || active.length >= entries.length) return null
    active.push(row)
    id = row.entry.parentId ?? undefined
  }
  active.reverse()
  const index = active.findIndex(row => row.entry.id === entryId)
  const boundary = active[index]?.entry
  const message = boundary?.message
  if (boundary?.type !== 'message' || !(message?.role === 'user' ||
    (message?.role === 'assistant' && ['stop', 'length'].includes(message.stopReason ?? '') &&
      Array.isArray(message.content) && !message.content.some(block => block?.type === 'toolCall')))) return null

  const retained = active.slice(0, index + 1)
  const retainedIds = new Set(retained.map(row => row.entry.id))
  const position = new Map(entries.map(({ entry }, i) => [entry.id, i]))
  const boundaryPosition = position.get(entryId)!
  const toolIds = new Set(retained.flatMap(({ entry }) => entry.message?.toolCallId ? [entry.message.toolCallId] : []))
  // Image paths are recorded separately from Pi's message, in submission order.
  // Consume against every image prompt, including discarded prompts with identical text.
  const imagePrompts = entries.filter(({ entry }) => entry.message?.role === 'user' &&
    Array.isArray(entry.message.content) && entry.message.content.some(part => part?.type === 'image' ||
      (part?.type === 'text' && String(part.text).includes('[Image omitted'))))
  const sidecar = lines(events)
  const keptEvents = sidecar.filter(({ entry }) => {
    if (entry.data?.kind === 'image-paths') {
      const text = entry.data.text
      if (typeof text !== 'string') return false
      const match = imagePrompts.findIndex(row => (row.entry.message!.content as Array<{ text?: string }>)
        .map(part => part.text ?? '').join('').startsWith(text))
      return match >= 0 && retainedIds.has(imagePrompts.splice(match, 1)[0].entry.id)
    }
    if (entry.data?.kind === 'voice-context' && entry.timestamp) {
      const matches = entries.findLast(row => row.entry.message?.role === 'user' && row.entry.timestamp && row.entry.timestamp <= entry.timestamp!)
      if (matches) return retainedIds.has(matches.entry.id)
    }
    if (entry.data?.kind === 'voice-skip' && entry.data.toolCallId) return toolIds.has(entry.data.toolCallId)
    if (entry.beforeEntryId) return (position.get(entry.beforeEntryId) ?? Infinity) <= boundaryPosition && retainedIds.has(entry.beforeEntryId)
    return !!entry.timestamp && !!boundary.timestamp && entry.timestamp < boundary.timestamp
  })
  if (index === active.length - 1 && keptEvents.length === sidecar.length) return null
  const newestName = active.findLast(row => row.entry.type === 'session_info')
  const name = newestName && !retained.includes(newestName)
    ? [JSON.stringify({ ...newestName.entry, parentId: entryId })] : []
  return {
    transcript: [...[header, ...retained].map(row => row.line), ...name].join('\n') + '\n',
    events: keptEvents.map(row => row.line + '\n').join(''),
    lastMessageAt: boundary.timestamp ? Date.parse(boundary.timestamp) : undefined,
  }
}

// The new transcript is committed by changing the chat's pointer. Its marker makes cleanup
// replayable across quits or a remote disconnect, and is written before the pointer changes.
const cleanupSuffix = '.discard-previous'
export async function discardPreviousHistory(runtime: Runtime, current: string, access: WorkspaceFileAccess, visited = new Set<string>()): Promise<void> {
  if (!replacedFile.test(current) || visited.has(current)) return
  visited.add(current)
  const marker = current + cleanupSuffix
  const previous = await runtime.file.readFile(marker, access).catch(error => {
    if (!isMissing(error)) throw error
    return ''
  })
  const currentDir = current.slice(0, Math.max(current.lastIndexOf('/'), current.lastIndexOf('\\')) + 1)
  if (!previous || previous === current || !previous.startsWith(currentDir) ||
    !/^[\w.-]+\.jsonl$/.test(previous.slice(currentDir.length)) ||
    previous.replace(cutSuffix, '') !== current.replace(cutSuffix, '')) return
  await discardPreviousHistory(runtime, previous, access, visited)
  for (const target of [previous + chatEventsSuffix, previous, marker]) {
    await runtime.file.remove(target, access).catch(error => { if (!isMissing(error)) throw error })
  }
}

export async function stageChatHistory(runtime: Runtime, sessionFile: string, access: WorkspaceFileAccess, revision: string, entryId: string) {
  const { path } = sessionLocation(sessionFile)
  const [raw, events] = await Promise.all([runtime.file.readFile(path, access), readChatEvents(sessionFile, access)])
  if ((await sessionVersion(sessionFile, access)).version !== revision) throw new Error(t('agent:chat.history.changed'))
  const cut = cutChatHistory(raw, events, entryId)
  if (!cut) throw new Error(t('agent:chat.history.changed'))
  const nextPath = path.replace(cutSuffix, `-cut-${randomUUID()}.jsonl`)
  const nextFile = formatLocator({ runtimeId: runtime.id, path: nextPath })
  const rollback = async () => {
    for (const target of [nextPath, nextPath + chatEventsSuffix, nextPath + cleanupSuffix]) {
      await runtime.file.remove(target, access).catch(() => {})
    }
  }
  try {
    await runtime.file.writeFile(nextPath, cut.transcript, access)
    if (cut.events) await runtime.file.writeFile(nextPath + chatEventsSuffix, cut.events, access)
    await runtime.file.writeFile(nextPath + cleanupSuffix, path, access)
    const messages = await loadSessionTranscript(nextFile, access)
    return { path: nextPath, file: nextFile, messages, rollback, lastMessageAt: cut.lastMessageAt }
  } catch (error) {
    await rollback()
    throw error
  }
}
