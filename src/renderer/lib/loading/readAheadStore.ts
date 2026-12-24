// Content read before its window is shown, waiting for that window: what is read here starts nothing, and a window
// that opens takes it. A saved chat is used only if it hasn't changed since. A file is shown at once and its window
// reads it again, so one changed meanwhile corrects itself.

import type { CodingSessionTranscript } from '../../../shared/types'

/** Larger than this a chat waits until it is shown; a remote one would hold up everything else on its connection. */
export const CHAT_MAX_BYTES = 64_000_000
export const REMOTE_CHAT_MAX_BYTES = 8_000_000
export const FILE_MAX_BYTES = 20_000_000
/** The most that waits at once. */
export const TOTAL_MAX_BYTES = 200_000_000

type Entry = { bytes: number } & ({ kind: 'chat'; key: string; version: string; transcript: CodingSessionTranscript } | { kind: 'file'; key: string; content: Uint8Array | string })

/** By the panel it is for. */
const entries = new Map<string, Entry>()
/** Chats being read now: a window that opens meanwhile waits for that read instead of starting its own. */
const reading = new Map<string, Promise<void>>()

const room = () => TOTAL_MAX_BYTES - [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0)

/** Let go of what is kept for panels that are no longer open. */
export function keepReadAheadFor(isOpen: (panelId: string) => boolean): void {
  for (const panelId of entries.keys()) if (!isOpen(panelId)) entries.delete(panelId)
}

export async function readChatAhead(panelId: string, sessionFile: string, workspaceId: string, options: { remote: boolean; stillWanted: () => boolean }): Promise<void> {
  const key = sessionFile
  if (reading.has(key)) return
  const read = (async () => {
    const { bytes, version } = await window.electronAPI.agentSessionVersion(sessionFile, workspaceId)
    // A new chat with nothing written yet has nothing to read ahead.
    if (bytes === 0) return
    if (bytes > Math.min(room(), options.remote ? REMOTE_CHAT_MAX_BYTES : CHAT_MAX_BYTES) || !options.stillWanted()) return
    const transcript = await readChatTranscript(sessionFile, workspaceId)
    if (options.stillWanted()) entries.set(panelId, { kind: 'chat', key, version, transcript, bytes })
  })()
  reading.set(key, read)
  try { await read } finally { reading.delete(key) }
}

/** The chat as it was read ahead, if it was and is still the same. */
export async function takeChatReadAhead(sessionFile: string, workspaceId: string): Promise<CodingSessionTranscript | undefined> {
  const key = sessionFile
  await reading.get(key)?.catch(() => undefined)
  const found = [...entries].find(([, entry]) => entry.kind === 'chat' && entry.key === key)
  if (!found) return undefined
  const [panelId, entry] = found
  entries.delete(panelId)
  if (entry.kind !== 'chat') return undefined
  try {
    return (await window.electronAPI.agentSessionVersion(sessionFile, workspaceId)).version === entry.version ? entry.transcript : undefined
  } catch { return undefined }
}

export async function readChatTranscript(sessionFile: string, workspaceId: string): Promise<CodingSessionTranscript> {
  const transcript = await window.electronAPI.agentLoadSessionMessages(sessionFile, workspaceId, true)
  return Array.isArray(transcript) ? { messages: transcript } : transcript
}

export async function readFileAhead(panelId: string, filePath: string, workspaceId: string, kind: 'bytes' | 'text', stillWanted: () => boolean): Promise<void> {
  if (room() < FILE_MAX_BYTES) return
  const content = kind === 'text' ? await window.electronAPI.fsReadFile(filePath, workspaceId, true)
    : await window.electronAPI.fsReadBinaryUpTo(filePath, workspaceId, FILE_MAX_BYTES).then(bytes => bytes && new Uint8Array(bytes))
  if (content !== null && stillWanted()) entries.set(panelId, { kind: 'file', key: filePath, content, bytes: content.length })
}

/** The file as it was read ahead for this panel, once. */
export function takeFileReadAhead<T extends Uint8Array | string>(panelId: string, filePath: string): T | undefined {
  const entry = entries.get(panelId)
  if (entry?.kind !== 'file') return undefined
  entries.delete(panelId)
  return entry.key === filePath ? entry.content as T : undefined
}

/** Test-only. */
export function __resetReadAheadForTest(): void { entries.clear(); reading.clear() }
