// =============================================================================
// Pi chat transcripts, read for workspace search.
//
// A chat is searched as its conversation: the user's messages, Pi's replies
// (text only: no thinking, no tool calls), and the titles and addresses of web
// search results. Nothing else in a transcript is indexed, and nothing else in
// `.cooperate/agent/` is ever opened: that folder also holds MCP settings,
// which can carry API keys.
//
// Transcripts only grow, so a chat is read from where the index stopped.
// =============================================================================

import fs from 'node:fs/promises'
import path from 'node:path'
import XXH from 'xxhashjs'
import { isReleaseBrief } from '../../shared/releaseBriefMarker'
import { parseWebResults, webSearchCall } from '../../shared/webSearchResults'
import type { SearchChatPart } from '../../shared/workspaceSearch'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'

/** Where Pi keeps a workspace's transcripts, relative to the workspace root. */
const SESSIONS = [PROJECT_DIR, AGENT_DIR, 'sessions']

/** Accept only regular session folders and the per-profile UUID folders of quick chats. */
export function transcriptPathAllowed(relative: string): boolean {
  const parts = relative.split(/[\\/]/)
  if (parts.length !== SESSIONS.length + 2) {
    const [group, profile, chat] = parts.slice(SESSIONS.length)
    if (parts.length !== SESSIONS.length + 4 || group !== 'attached-chats' ||
        !/^[a-f0-9]{64}$/.test(profile) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(chat)) return false
  }
  if (SESSIONS.some((segment, index) => parts[index] !== segment)) return false
  const [folder, file] = parts.slice(-2)
  if (!folder || folder === '.' || folder === '..' || !file) return false
  return file.endsWith('.jsonl') && !file.endsWith('.jsonl.events.jsonl') && file !== '.jsonl'
}

/** The transcript's absolute path when it may be read: an allowed path, no
 *  symlink anywhere from `.cate` down, and its real path the same. */
export async function openableTranscript(root: string, relative: string, validate: (file: string) => Promise<string>): Promise<string | undefined> {
  if (!transcriptPathAllowed(relative)) return undefined
  const parts = relative.split(/[\\/]/)
  const absolute = path.join(root, ...parts)
  try {
    for (let depth = 1; depth <= parts.length; depth++) {
      const stat = await fs.lstat(path.join(root, ...parts.slice(0, depth)))
      if (stat.isSymbolicLink()) return undefined
      if (depth === parts.length ? !stat.isFile() : !stat.isDirectory()) return undefined
    }
    return await validate(absolute) === absolute ? absolute : undefined
  } catch { return undefined }
}

/** One searchable piece of a chat's conversation. */
export interface ChatMessagePart {
  part: Exclude<SearchChatPart, 'title'>
  entryId?: string
  at?: string
  toolCallId?: string
  text: string
}

/** Web search calls seen but not yet answered: their results may come in a
 *  later read of the transcript. */
export type PendingWebCalls = string[]

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => block && typeof block === 'object' && (block as Record<string, unknown>).type === 'text' && typeof (block as Record<string, unknown>).text === 'string' ? [(block as Record<string, string>).text] : []).join('\n\n')
}

/** The parts in complete transcript lines. `pending` carries unanswered web
 *  search calls between reads and is updated in place. A line that does not
 *  parse is skipped. */
export function chatParts(lines: string, pending: PendingWebCalls): ChatMessagePart[] {
  const parts: ChatMessagePart[] = []
  for (const line of lines.split('\n')) {
    if (!line.trim()) continue
    let entry: Record<string, unknown>
    try { entry = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (!entry || entry.type !== 'message') continue
    const message = entry.message as Record<string, unknown> | undefined
    if (!message || typeof message !== 'object') continue
    const base = {
      ...(typeof entry.id === 'string' ? { entryId: entry.id } : {}),
      ...(typeof entry.timestamp === 'string' ? { at: entry.timestamp } : {}),
    }
    if (message.role === 'user') {
      // A release brief is hidden from the chat (Artifacts REQ-029.8), so it is not searched either.
      if (isReleaseBrief(textOf(message.content))) continue
      const text = textOf(message.content).trim()
      if (text) parts.push({ part: 'user', ...base, text })
    } else if (message.role === 'assistant') {
      const blocks = Array.isArray(message.content) ? message.content as Record<string, unknown>[] : []
      const text = blocks.flatMap(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() ? [block.text.trim()] : []).join('\n\n')
      if (text) parts.push({ part: 'reply', ...base, text })
      for (const block of blocks) {
        if (block?.type === 'toolCall' && typeof block.id === 'string' && webSearchCall(String(block.name ?? ''), block.arguments)) pending.push(block.id)
      }
    } else if (message.role === 'toolResult' && typeof message.toolCallId === 'string') {
      if (message.toolName === 'browser_read' || message.toolName === 'browser_search') {
        const page = message.details as { url?: unknown; title?: unknown; empty?: boolean } | undefined
        if (!message.isError && !page?.empty && typeof page?.url === 'string' && page.url) {
          const title = typeof page.title === 'string' ? page.title : ''
          parts.push({ part: 'pageRead', ...base, toolCallId: message.toolCallId, text: (title + ' ' + page.url).trim() })
        }
        continue
      }
      const at = pending.indexOf(message.toolCallId)
      if (at < 0) continue
      pending.splice(at, 1)
      if (message.isError === true) continue
      const results = parseWebResults(textOf(message.content))
      const text = (results?.hits ?? []).map(hit => `${hit.title} ${hit.url}`).join('\n')
      if (text) parts.push({ part: 'webResult', ...base, toolCallId: message.toolCallId, text })
    }
  }
  // Calls left unanswered long ago never will be: keep the list short.
  if (pending.length > 50) pending.splice(0, pending.length - 50)
  return parts
}

/** A hash of a transcript's first `length` bytes: when it changes, the file
 *  was rewritten rather than appended to. */
export async function prefixHash(file: string, length: number): Promise<string> {
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return XXH.h64(buffer.subarray(0, bytesRead), 0).toString(16)
  } finally { await handle.close() }
}

/** The bytes from `from` up to the last complete line. `end` is where the next
 *  read starts; a partly written last line waits for the next read. */
export async function readTranscriptFrom(file: string, from: number, size: number): Promise<{ text: string; end: number }> {
  if (size <= from) return { text: '', end: from }
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(size - from)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from)
    const last = buffer.subarray(0, bytesRead).lastIndexOf(0x0a)
    if (last < 0) return { text: '', end: from }
    return { text: buffer.subarray(0, last + 1).toString('utf8'), end: from + last + 1 }
  } finally { await handle.close() }
}

/** How long a prefix the rewrite check hashes. */
export const HEAD_BYTES = 4096
