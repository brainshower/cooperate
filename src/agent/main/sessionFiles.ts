import { archiveJournalTranscript, optimizationCaptureActive } from '../../main/journal/captureRuntime'
import { readExternalToolActivity } from '../../shared/externalTools/activity'
import type { ExternalToolActivity } from '../../shared/externalTools/types'
import { readAskUserDetails, type AskUserDetails } from '../../shared/askUserDetails'
import { withFileAccess, type WorkspaceFileAccess } from '../../main/runtime/withFileAccess'
// =============================================================================
// sessionFiles — read-only access to pi's on-disk session store. Pi writes
// every conversation to (PI_CODING_AGENT_DIR points at <cwd>/.cooperate/agent):
//
//   <cwd>/.cooperate/agent/sessions/--<cwd-with-/-as-dashes>--/<timestamp>_<uuid>.jsonl
//
// Each line is a JSON entry. The first line is the session header; subsequent
// lines are either `message`, `session_info` (name), `model_change`,
// `thinking_level_change`, `compaction`, `branch_summary`, `custom`, `label`,
// etc. We parse enough to populate the sidebar and to convert a full session
// into our renderer transcript on resume.
//
// Pi owns the session schema; the list view reads only the stable fields it
// needs and leaves loading/validation of a resumed conversation to Pi itself.
// =============================================================================

import log from '../../main/logger'
import { hostSessionsDir, hostJoin } from './codingDir'
import { parseLocator, formatLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../../main/runtime/runtimeManager'
import type { Runtime } from '../../main/runtime/types'
import type { CateAgentModelRef, CodingSessionListEntry } from '../../shared/types'
import type { AgentErrorCode } from '../../shared/agentErrorMessage'
import type { FailurePlace } from '../../shared/modelServerPlace'
import { stripContextBlocks } from '../../shared/contextCapture'
import { isReleaseBrief } from '../../shared/releaseBriefMarker'
import type { ChatEvent, EventMessage } from '../../shared/chatEvents'
import { readChatEvents, chatEventsSuffix } from './chatEvents'
import { englishT, t } from '../../shared/i18n'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'

// Pi nests sessions under <agentDir>/sessions/<encoded-cwd>/. We validate file
// ops by this path segment (POSIX, since the daemon side is POSIX and the
// segment is the same shape on the local machine for forward-slash paths). For
// local Windows paths we also accept the native-separator form.
const SESSIONS_SEGMENT_POSIX = `/${PROJECT_DIR}/${AGENT_DIR}/sessions/`
const SESSIONS_SEGMENT_NATIVE = `\\${PROJECT_DIR}\\${AGENT_DIR}\\sessions\\`

interface ParsedHeader {
  id: string
  cwd: string
  timestamp: string
}

/** Stream-read enough of a .jsonl to compute the sidebar entry. Stops at the
 *  first user message (for the title) but continues scanning for the latest
 *  `session_info.name`, since names can be set anywhere in the file. */
async function summarizeFile(
  runtime: Runtime,
  hostFilePath: string,
  access: WorkspaceFileAccess,
): Promise<CodingSessionListEntry | null> {
  let raw: string
  try {
    raw = await runtime.file.readFile(hostFilePath, access)
  } catch (err) {
    log.warn('[sessionFiles] read failed for %s: %O', hostFilePath, err)
    return null
  }

  // The FileHost contract exposes no mtime, so we key updatedAt off the session
  // header timestamp (set below). Local and remote behave identically here.
  const lines = raw.split('\n')
  let header: ParsedHeader | null = null
  let firstUserText: string | null = null
  let sessionName: string | null = null
  let messageCount = 0
  let lastModel: { provider: string; model: string } | undefined

  for (const line of lines) {
    if (!line) continue
    let entry: Record<string, unknown>
    try { entry = JSON.parse(line) }
    catch { continue }
    const type = entry.type
    if (type === 'session' && !header) {
      header = {
        id: String(entry.id ?? ''),
        cwd: String(entry.cwd ?? ''),
        timestamp: String(entry.timestamp ?? ''),
      }
      continue
    }
    if (type === 'session_info') {
      // Pi's SessionManager walks in reverse for "current name" — we just take
      // the last one we see, equivalent for a sequential read.
      const name = entry.name
      if (typeof name === 'string') sessionName = name
      continue
    }
    if (type === 'model_change') {
      const provider = entry.provider
      const modelId = entry.modelId
      if (typeof provider === 'string' && typeof modelId === 'string') {
        lastModel = { provider, model: modelId }
      }
      continue
    }
    if (type === 'message') {
      messageCount += 1
      if (firstUserText == null) {
        const msg = entry.message as Record<string, unknown> | undefined
        if (msg?.role === 'user') {
          // REQ-038: a pasted context reference appends blocks after the typed
          // text; the title comes from the typed text (tokens included) only.
          // A release brief is hidden from the chat (Artifacts REQ-029.8): the title skips it.
          const text = extractText(msg.content)
          if (!isReleaseBrief(text)) firstUserText = stripContextBlocks(text)
        }
      }
    }
  }

  if (!header) return null
  const title =
    sessionName ??
    (firstUserText
      ? truncate(firstUserText.replace(/\s+/g, ' ').trim(), 64)
      : t('context:defaults.chatTitle'))
  return {
    // Re-encode the host path as a locator so the renderer's load/delete calls
    // route back to the same runtime. No-op for the local runtime.
    path: formatLocator({ runtimeId: runtime.id, path: hostFilePath }),
    id: header.id,
    title: title || t('context:defaults.chatTitle'),
    named: sessionName != null,
    cwd: header.cwd,
    createdAt: header.timestamp,
    updatedAt: header.timestamp,
    messageCount,
    ...(lastModel ? { lastModel } : {}),
  }
}

/** List sessions for a given workspace locator, newest first. Returns [] when
 *  the directory doesn't exist yet (a workspace pi hasn't been invoked in).
 *  Routed through the runtime so it works for local and remote hosts. */
export async function listSessions(cwd: string, access: WorkspaceFileAccess): Promise<CodingSessionListEntry[]> {
  const { runtimeId, path: hostCwd } = parseLocator(cwd)
  let runtime: Runtime
  try { runtime = withFileAccess(runtimes.resolve(runtimeId), access) }
  catch (err) { log.warn('[sessionFiles] resolve runtime failed: %O', err); return [] }

  const dirs = new Set([hostSessionsDir(runtimeId, hostCwd)])
  const parent = hostJoin(runtimeId, hostCwd, PROJECT_DIR, AGENT_DIR, 'sessions')
  // Pi uses the encoded original cwd. Discover previous homes without
  // walking the private, per-profile attached chat tree.
  for (const node of await runtime.file.readDir(parent, access)) {
    if (node.isDirectory && /^--[^/\\]*--$/.test(node.name)) dirs.add(hostJoin(runtimeId, parent, node.name))
  }
  const entries: CodingSessionListEntry[] = []
  for (const dir of dirs) {
    const nodes = await runtime.file.readDir(dir, access)
    for (const node of nodes) {
      if (node.isDirectory || !node.name.endsWith('.jsonl') || node.name.endsWith(chatEventsSuffix)) continue
      const entry = await summarizeFile(runtime, hostJoin(runtimeId, dir, node.name), access)
      if (entry) entries.push({ ...entry, cwd: hostCwd })
    }
  }
  entries.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  return entries
}

/** Refuse to touch anything that isn't a pi session file — guards delete/read.
 *  Accepts the HOST path (after parseLocator); checks the POSIX segment, or the
 *  native-separator form for local Windows paths. */
function isSessionFile(hostPath: string): boolean {
  if (!hostPath.endsWith('.jsonl')) return false
  return hostPath.includes(SESSIONS_SEGMENT_POSIX) || hostPath.includes(SESSIONS_SEGMENT_NATIVE)
}

/** Where a saved chat's locator points. Throws for a file that isn't one. */
export function sessionLocation(sessionFile: string): { runtimeId: string; path: string } {
  const location = parseLocator(sessionFile)
  if (!isSessionFile(location.path)) throw new Error(englishT('agent:agentSessionFiles.notSessionFile'))
  return location
}

/** Read a host-owned transcript locator through its runtime without resuming Pi. */
export async function readSessionFile(sessionFile: string, access: WorkspaceFileAccess): Promise<string> {
  const { runtimeId, path: hostPath } = sessionLocation(sessionFile)
  return withFileAccess(runtimes.resolve(runtimeId), access).file.readFile(hostPath, access)
}

export async function deleteSession(sessionFile: string, access: WorkspaceFileAccess): Promise<void> {
  const { runtimeId, path: hostPath } = parseLocator(sessionFile)
  if (!isSessionFile(hostPath)) {
    throw new Error(englishT('agent:agentSessionFiles.refuseDelete', { file: String(sessionFile) }))
  }
  const runtime = withFileAccess(runtimes.resolve(runtimeId), access)
  // Only a direct child of a profile's UUID directory is a quick transcript.
  const folder = /^(.*[\\/]sessions[\\/]attached-chats[\\/][a-f0-9]{64}[\\/][a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})[\\/][^\\/]+\.jsonl$/.exec(hostPath)?.[1]
  if (folder) {
    if (optimizationCaptureActive()) await archiveJournalTranscript({
      original: formatLocator({ runtimeId, path: folder }), reason: 'session-deleted', directory: true, runtime, hostPath: folder,
    })
    await runtime.file.remove(folder, access)
    return
  }
  if (optimizationCaptureActive()) {
    await archiveJournalTranscript({ original: sessionFile, reason: 'session-deleted', runtime, hostPath, sidecarSuffix: chatEventsSuffix })
  }
  await runtime.file.remove(hostPath, access)
  // The chat's own events sit beside the transcript; a chat may have none.
  await runtime.file.remove(hostPath + chatEventsSuffix, access).catch(() => {})
}

// ----------------------------------------------------------------------------
// Renderer-shape conversion — produce a UI transcript from a session file.
//
// Pi's session has many entry kinds; for the transcript we only project:
//   - message (user / assistant / toolResult / bashExecution)
//   - compaction (rendered as a system marker)
//
// The renderer's union is { user | assistant | tool | system }. We collapse
// pi's toolResult messages into the corresponding ToolMessage entry.
// ----------------------------------------------------------------------------

export interface RendererUserMessage { type: 'user'; id: string; text: string; entryId?: string; createdAt?: number; images?: Array<{ data: string; mimeType: string; path?: string }> }
export interface RendererAssistantMessage {
  type: 'assistant'; id: string; text: string; thinking?: string; streaming: false
  /** The transcript entry, so workspace search can open the chat at this reply. */
  entryId?: string
  model?: string
  createdAt?: number
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; total?: number }
  stopReason?: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted'
}
export interface RendererToolMessage {
  entryId?: string
  type: 'tool'; id: string; toolCallId: string; name: string; args: unknown
  status: 'success' | 'error'; result?: string; error?: string
  createdAt?: number
  askUser?: AskUserDetails
  externalTool?: ExternalToolActivity
}
export interface RendererSystemMessage {
  type: 'system'; id: string; entryId?: string; text: string; kind?: 'info' | 'warning' | 'error'
  /** A failed turn's saved details (Always-On Server REQ-018): what the live row showed. */
  failureCode?: AgentErrorCode
  failurePlace?: FailurePlace
  failingModel?: CateAgentModelRef
}
export type RendererMessage =
  | RendererUserMessage
  | RendererAssistantMessage
  | RendererToolMessage
  | RendererSystemMessage
  | EventMessage

let counter = 0
const nid = (): string => { counter += 1; return `s${counter}` }

/**
 * `running`: the messages of a chat running in this app whose session file this
 * is, or null. Pi writes the file only once the first answer is complete, so a
 * chat opened during its first turn is read from the running chat instead
 * (Always-On Server: a joined screen's chat opened in the server's window). A
 * missing file of a chat that isn't running is still an error.
 */
export async function loadSessionTranscript(sessionFile: string, access: WorkspaceFileAccess, running?: () => Promise<unknown[] | null>): Promise<RendererMessage[]> {
  return (await readSessionTranscript(sessionFile, access, running)).messages
}

export async function readSessionTranscript(sessionFile: string, access: WorkspaceFileAccess, running?: () => Promise<unknown[] | null>): Promise<{
  messages: RendererMessage[]
  lastRespondingModel?: CateAgentModelRef
}> {
  const { runtimeId, path: hostPath } = parseLocator(sessionFile)
  if (!isSessionFile(hostPath)) {
    throw new Error(englishT('agent:agentSessionFiles.refuseRead', { file: String(sessionFile) }))
  }
  const runtime = withFileAccess(runtimes.resolve(runtimeId), access)
  const sidecarRaw = await readChatEvents(sessionFile, access)
  let raw: string
  try { raw = await runtime.file.readFile(hostPath, access) } catch (error) {
    const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT' || error instanceof Error && /^ENOENT:/.test(error.message)
    const live = missing && running ? await running() : null
    if (live) raw = live.map(message => JSON.stringify({ type: 'message', message })).join('\n')
    else {
      if (!missing || !sidecarRaw.trim()) throw error
      raw = '' // Pi can end before its allocated native session file is written.
    }
  }
  return parseSessionTranscript(raw, sidecarRaw)
}

export function parseSessionTranscript(raw: string, sidecarRaw: string) {
  const out: RendererMessage[] = []
  // Map of toolCallId → index in `out` so toolResult can update in place.
  const toolIndex = new Map<string, number>()
  // Pi records the active model as separate `model_change` entries — track it
  // so we can stamp each assistant message with the model that produced it.
  let currentModel: string | undefined
  let currentProvider: string | undefined
  let lastRespondingModel: CateAgentModelRef | undefined

  const entries: Record<string, unknown>[] = []
  for (const line of raw.split('\n')) {
    if (!line) continue
    try { entries.push(JSON.parse(line)) } catch { /* Ignore incomplete trailing writes. */ }
  }
  const sidecar = sidecarRaw.split('\n').flatMap(line => {
    try {
      const entry = JSON.parse(line) as Record<string, unknown>
      return entry.type === 'custom' && entry.customType === 'cate.chatEvent' ? [entry] : []
    } catch { return [] }
  })
  // Sent images' file paths (REQ-028 AC6): one record per sent message, in send order.
  const imagePaths: Array<{ text: string; paths: Array<string | null> }> = []
  for (const event of sidecar) {
    const data = event.data as { kind?: unknown; text?: unknown; paths?: unknown } | undefined
    if (data?.kind === 'image-paths' && typeof data.text === 'string' && Array.isArray(data.paths)) {
      imagePaths.push({ text: data.text, paths: data.paths.map(path => typeof path === 'string' ? path : null) })
    }
  }
  for (const event of sidecar) {
    if ((event.data as { kind?: unknown } | undefined)?.kind === 'image-paths') continue
    const anchor = typeof event.beforeEntryId === 'string' ? entries.findIndex(entry => entry.id === event.beforeEntryId) : -1
    const next = anchor >= 0 ? anchor : entries.findIndex(entry => typeof entry.timestamp === 'string' && entry.timestamp > String(event.timestamp))
    entries.splice(next < 0 ? entries.length : next, 0, event)
  }
  // Saved failures, by the failed message's own timestamp (REQ-018).
  const failures = new Map<number, Extract<ChatEvent, { kind: 'failure' }>>()
  for (const event of sidecar) {
    const data = event.data as ChatEvent | undefined
    if (data?.kind === 'failure' && typeof data.messageAt === 'number') failures.set(data.messageAt, data)
  }
  // The row a failed turn's last error made. Pi keeps one error per retry; the
  // turn shows one row, as it did live (REQ-018 AC1).
  let turnError: number | undefined
  for (const entry of entries) {
    const type = entry.type
    if (type === 'custom' && entry.customType === 'cate.chatEvent' && entry.data && typeof entry.id === 'string') {
      const event = entry.data as ChatEvent
      if (event.kind === 'failure') {
        // A record from before messageAt existed: it follows its turn's error.
        const row = turnError === undefined ? undefined : out[turnError]
        if (event.messageAt === undefined && row?.type === 'system') out[turnError!] = withFailure(row, event)
        continue
      }
      out.push({ type: 'event', id: entry.id, event })
      continue
    }
    if (type === 'compaction') {
      out.push({ type: 'system', id: nid(), text: t('agent:chat.notices.compacted'), kind: 'info' })
      continue
    }
    if (type === 'model_change') {
      const modelId = entry.modelId
      if (typeof modelId === 'string') {
        currentModel = modelId
        currentProvider = typeof entry.provider === 'string' ? entry.provider : undefined
      }
      continue
    }
    if (type !== 'message') continue
    const msg = entry.message as Record<string, unknown> | undefined
    if (!msg) continue
    const role = msg.role
    const entryId = typeof entry.id === 'string' ? entry.id : undefined
    const tsRaw = typeof entry.timestamp === 'string' ? entry.timestamp : undefined
    const createdAt = tsRaw ? Date.parse(tsRaw) || undefined : undefined
    if (role === 'user') {
      turnError = undefined
      const text = extractText(msg.content)
      const images = extractImages(msg.content)
      // Every sent message with images has a record, in send order, so this is
      // the first unused one whose text it starts with (Pi may append a note: an
      // image's size, or "[Image omitted …]" when it dropped one). A message whose
      // images Pi dropped still uses up its record, so the next message cannot
      // take it; its files apply only when every image was kept, by position.
      const record = imagePaths.findIndex(r => text.startsWith(r.text)
        && (images.length > 0 || piDroppedAnImage(text.slice(r.text.length))))
      if (record >= 0) {
        const { paths } = imagePaths[record]
        if (paths.length === images.length) paths.forEach((path, i) => { if (path) images[i].path = path })
        imagePaths.splice(record, 1)
      }
      if (text || images.length) out.push({ type: 'user', id: nid(), text, entryId, createdAt, ...(images.length ? { images } : {}) })
      continue
    }
    if (role === 'assistant') {
      const content = Array.isArray(msg.content) ? (msg.content as Record<string, unknown>[]) : []
      const textParts: string[] = []
      const thinkingParts: string[] = []
      const toolCalls: Array<{ id: string; name: string; arguments: unknown }> = []
      for (const block of content) {
        if (block?.type === 'text' && typeof block.text === 'string') textParts.push(block.text)
        else if (block?.type === 'thinking' && typeof block.thinking === 'string') thinkingParts.push(block.thinking)
        else if (block?.type === 'toolCall') {
          toolCalls.push({
            id: String(block.id ?? ''),
            name: String(block.name ?? 'tool'),
            arguments: block.arguments,
          })
        }
      }
      const usageRaw = msg.usage as Record<string, unknown> | undefined
      const usage = usageRaw
        ? {
            input: numberOr(usageRaw.input, 0),
            output: numberOr(usageRaw.output, 0),
            cacheRead: numberOr(usageRaw.cacheRead, 0),
            cacheWrite: numberOr(usageRaw.cacheWrite, 0),
            total: numberOr((usageRaw.cost as Record<string, unknown> | undefined)?.total, undefined),
          }
        : undefined
      const stopReasonRaw = typeof msg.stopReason === 'string' ? msg.stopReason : undefined
      const stopReason =
        stopReasonRaw === 'stop' ||
        stopReasonRaw === 'length' ||
        stopReasonRaw === 'toolUse' ||
        stopReasonRaw === 'error' ||
        stopReasonRaw === 'aborted'
          ? stopReasonRaw
          : undefined
      const text = textParts.join('')
      const thinking = thinkingParts.length > 0 ? thinkingParts.join('') : undefined
      const model = typeof msg.model === 'string' ? msg.model : currentModel
      const provider = typeof msg.provider === 'string' ? msg.provider : model === currentModel ? currentProvider : undefined
      if (stopReason !== 'error' && stopReason !== 'aborted' && (text || thinking || toolCalls.length || stopReason)) {
        lastRespondingModel = provider && model ? { provider, model } : undefined
      }
      if (text || thinking) {
        out.push({
          type: 'assistant',
          id: nid(),
          text,
          ...(thinking ? { thinking } : {}),
          streaming: false,
          ...(entryId ? { entryId } : {}),
          ...(model ? { model } : {}),
          ...(createdAt ? { createdAt } : {}),
          ...(usage ? { usage } : {}),
          ...(stopReason ? { stopReason } : {}),
        })
      }
      for (const tc of toolCalls) {
        const idx = out.length
        out.push({
          type: 'tool',
          id: nid(),
          toolCallId: tc.id,
          name: tc.name,
          args: tc.arguments,
          status: 'success', // overwritten when toolResult arrives
          ...(createdAt ? { createdAt } : {}),
        })
        if (tc.id) toolIndex.set(tc.id, idx)
      }
      if (stopReason === 'error' && typeof msg.errorMessage === 'string' && msg.errorMessage.trim()) {
        const saved = typeof msg.timestamp === 'number' ? failures.get(msg.timestamp) : undefined
        const row: RendererSystemMessage = { type: 'system', id: nid(), entryId, text: msg.errorMessage, kind: 'error' }
        // A retry's error replaces the one before it when nothing came between,
        // keeping any saved failure already given to that row.
        if (turnError !== undefined && turnError === out.length - 1) {
          const previous = out[turnError] as RendererSystemMessage
          const kept = { ...previous, ...row, id: previous.id }
          out[turnError] = saved ? withFailure(kept, saved) : kept
        } else {
          turnError = out.length
          out.push(saved ? withFailure(row, saved) : row)
        }
      } else if (text || thinking || toolCalls.length) turnError = undefined
      continue
    }
    if (role === 'toolResult') {
      const toolCallId = typeof msg.toolCallId === 'string' ? msg.toolCallId : ''
      const idx = toolCallId ? toolIndex.get(toolCallId) : undefined
      if (idx == null) continue
      const tool = out[idx] as RendererToolMessage
      const externalTool = readExternalToolActivity(msg.details)
      const isError = msg.isError === true || externalTool?.outcome === 'failed'
      const text = extractText(msg.content) ?? ''
      const askUser = tool.name === 'ask_user' ? readAskUserDetails(msg.details) : undefined
      out[idx] = {
        ...tool,
        entryId,
        status: isError ? 'error' : 'success',
        result: isError ? undefined : text,
        error: isError ? text || t('agent:chat.notices.toolError') : undefined,
        ...(askUser ? { askUser } : {}),
        ...(externalTool ? { externalTool } : {}),
      }
      continue
    }
    if (role === 'bashExecution') {
      // Pi's bashExecution is a side-channel input; render it as a system note
      // so the user sees what was injected into context.
      const cmd = typeof msg.command === 'string' ? msg.command : t('agent:chat.notices.unknownCommand')
      out.push({ type: 'system', id: nid(), entryId, text: t('agent:agentSessionFiles.bashNote', { command: cmd }), kind: 'info' })
      continue
    }
  }
  return { messages: out, lastRespondingModel }
}

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

/** A turn's error row with its saved failure: the code, place and model. */
function withFailure(row: RendererSystemMessage, failure: Extract<ChatEvent, { kind: 'failure' }>): RendererSystemMessage {
  return {
    ...row,
    failureCode: failure.code,
    ...(failure.place ? { failurePlace: failure.place } : {}),
    ...(failure.model ? { failingModel: failure.model } : {}),
  }
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content as Record<string, unknown>[]) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('')
}

/** Whether `added` (what Pi stored after the sent text) is Pi's notes block with
 *  an "[Image omitted …]" note: Pi appends `\n\n` and one bracketed note per line. */
function piDroppedAnImage(added: string): boolean {
  if (!added.startsWith('\n\n')) return false
  const notes = added.slice(2).split('\n').filter(Boolean)
  return notes.length > 0 && notes.every(note => note.startsWith('[') && note.endsWith(']')) && notes.some(note => note.startsWith('[Image omitted'))
}

/** A user message's image blocks. */
function extractImages(content: unknown): Array<{ data: string; mimeType: string; path?: string }> {
  if (!Array.isArray(content)) return []
  const images: Array<{ data: string; mimeType: string; path?: string }> = []
  for (const block of content as Record<string, unknown>[]) {
    if (block?.type !== 'image' || typeof block.data !== 'string' || typeof block.mimeType !== 'string') continue
    images.push({ data: block.data, mimeType: block.mimeType })
  }
  return images
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s
}

function numberOr<T>(value: unknown, fallback: T): number | T {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}
