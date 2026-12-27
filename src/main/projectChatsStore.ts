// =============================================================================
// projectChatsStore — per-workspace chat threads at `<project>/.cooperate/chats.json`.
//
// The Cate Agent's front door: each record points at one Pi main-agent session.
// Pi owns the transcript; Cate stores only chat metadata and placement.
//
// A hand-edited / partial file must degrade gracefully rather than crash, so
// every record is coerced on load.
// =============================================================================

import { ipcMain } from 'electron'
import path from 'path'
import log from './logger'
import { t } from '../shared/i18n'
import { deleteTimeline, loadTimeline, subscribeTimelines } from './chatTimeline'
import { PROJECT_CHAT_ARCHIVE, PROJECT_CHAT_READS, PROJECT_TIMELINE_CHANGED, PROJECT_TIMELINE_LOAD, PROJECT_CHATS_LOAD, PROJECT_CHATS_SAVE, PROJECT_CHATS_WATCHED_GET, PROJECT_CHATS_WATCHED_SET } from '../shared/ipc-channels'
import type { CateAgentModelRef, Chat, ConnectionMethod, ProjectChatsFile, VoiceChatRecord, WorkerIdentity } from '../shared/types'
import { resolveReference, storeReference } from '../shared/workspaceReference'
import { carryUnknownFields, listById, parseExisting, sameField, struct, type StructShape } from './carryUnknownFields'
import { isPlainObject } from './jsonUtils'
import { cutChatMetadata } from '../shared/chatHistory'
import { isCodingThinkingLevel } from '../shared/codingThinkingLevels'
import { chatWrites as writes } from './chatWrites'
import { CATE_GITIGNORE_CONTENT } from './projectStateGitignore'
import { isLocalLocator, parseLocator } from '../shared/runtimeLocator'
import { onLocalWorkspaceOpened, onWorkspaceFolderGiven, workspaceUsingRoot } from './workspaceManager'
import { workspaceFileRuntime } from './workspaceFileRuntime'
import { PROJECT_DIR } from '../shared/brandFolders'

const CATE_DIR = PROJECT_DIR
const CHATS_FILE = 'chats.json'
const listeners = new Set<(rootPath: string) => void>()
export function subscribeChats(listener: (rootPath: string) => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener) }
}
/** The folder's chat list was written without this store: a joined screen's save, through
 *  the back end (Always-On Server Fixes REQ-001 AC6). Its followers are told as for a save here. */
export function tellChatListChanged(rootPath: string): void {
  for (const listener of listeners) listener(rootPath)
}

// Fields another release wrote and this one doesn't know are carried through
// load and save, at every level of a chat (Remote Connection INV-12): load
// keeps them on what it hands the renderer, and a save puts back any the
// renderer's list lacks from the file as last written (carryUnknownFields).
// Each shape lists every field of its type, so adding a field to the type
// fails the build until it is listed. The chat fields of the retired in-file
// loop (`messages`, `run`, `legacyState`) are listed so they are dropped, not
// carried.
const MODEL_SHAPE = struct<CateAgentModelRef>(
  { endpointName: true, method: true, provider: true, model: true },
  {},
  // Another model carries nothing from the one it replaced.
  (incoming, existing) => incoming.provider === existing.provider && incoming.model === existing.model,
)
const WORKER_IDENTITY_SHAPE = struct<WorkerIdentity>({ actorId: true, displayName: true, parentActorId: true }, {}, sameField('actorId'))
const VOICE_SHAPE = struct<VoiceChatRecord>(
  {
    model: true, thinkingLevel: true, createdVia: true, lastActiveAt: true, seenFinishedAt: true,
    overviewAutoOpened: true, summary: true, interrupted: true, lastGuardedCall: true, lastOutcome: true,
  },
  {
    model: struct<VoiceChatRecord['model']>({ provider: true, id: true }, {},
      (incoming, existing) => incoming.provider === existing.provider && incoming.id === existing.id),
    interrupted: struct<NonNullable<VoiceChatRecord['interrupted']>>({ at: true, lastUserMessage: true }, {}),
    lastGuardedCall: struct<NonNullable<VoiceChatRecord['lastGuardedCall']>>({ toolName: true, argsHash: true }, {}),
  },
)
const SUBJECT_SHAPE = struct<NonNullable<Chat['quickSubject']>>({ kind: true, id: true, name: true, entryId: true }, {}, sameField('id'))
const CHAT_SHAPE = struct<Chat, 'messages' | 'run' | 'legacyState'>(
  {
    view: true, timeline: true,
    archivedAt: true, quick: true, quickOriginPanelId: true, quickSource: true, quickOutcome: true, quickContinueEntryId: true, quickContinueAt: true, quickSubject: true, quickProfile: true, quickResumePanelId: true, attachedToPanelId: true, pendingActorName: true, workerManaged: true, workerIdentity: true,
    id: true, title: true, goal: true, titleIsDefault: true, createdAt: true, updatedAt: true,
    hostPanelId: true, splitFromPanelId: true, lastMessageAt: true, pinned: true, pinOrder: true,
    continuedFromChatId: true, private: true, worktreeId: true, model: true, sessionFile: true, voice: true,
    messages: true, run: true, legacyState: true,
  },
  { view: struct<NonNullable<Chat['view']>>({ details: true, width: true }, {}),
    quickSource: struct<NonNullable<Chat['quickSource']>>({chatId:true, entryId:true, quote:true, instruction:true}, {}),
    quickOutcome: struct<NonNullable<Chat['quickOutcome']>>({line:true, made:true}, {
      made: struct<NonNullable<NonNullable<Chat['quickOutcome']>['made']>>({kind:true,id:true,name:true}, {}),
    }),
    quickSubject: SUBJECT_SHAPE, workerIdentity: WORKER_IDENTITY_SHAPE, model: MODEL_SHAPE, voice: VOICE_SHAPE },
)
export const CHATS_FILE_SHAPE = struct<ProjectChatsFile>(
  { version: true, chats: true, watchedChatId: true },
  { chats: listById(CHAT_SHAPE) },
)

const CONNECTION_METHODS: ReadonlySet<unknown> = new Set<ConnectionMethod>(['oauth', 'api_key', 'env', 'custom'])

function unknownFields(raw: Record<string, unknown>, shape: StructShape): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !Object.hasOwn(shape.keys, key)))
}

/** Coerce one raw parsed entry into a complete Chat, or null if unusable. */
function normalizeChat(raw: unknown): Chat | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.id !== 'string' || typeof o.title !== 'string') return null
  const chat: Chat = {
    ...unknownFields(o, CHAT_SHAPE),
    id: o.id,
    title: o.title,
    createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
    updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : 0,
  }
  if (typeof o.archivedAt === 'number' && Number.isFinite(o.archivedAt) && o.archivedAt > 0) chat.archivedAt = o.archivedAt
  if (o.quick === true) {
    chat.quick = true
    if (typeof o.quickOriginPanelId === 'string') chat.quickOriginPanelId = o.quickOriginPanelId
    const source = o.quickSource as Chat['quickSource']
    if (source && [source.chatId,source.entryId,source.quote,source.instruction].every(v=>typeof v==='string')) chat.quickSource = source
    if (typeof o.quickContinueEntryId === 'string' && o.quickContinueEntryId) chat.quickContinueEntryId = o.quickContinueEntryId
    if (typeof o.quickContinueAt === 'number' && Number.isSafeInteger(o.quickContinueAt) && o.quickContinueAt >= 0) chat.quickContinueAt = o.quickContinueAt
    const outcome = o.quickOutcome as Chat['quickOutcome']
    if (typeof outcome?.line === 'string') {
      const made = outcome.made
      chat.quickOutcome = made && [made.id,made.kind,made.name].every(v=>typeof v==='string') ? outcome : {line:outcome.line}
    }
    if (typeof o.quickResumePanelId === 'string') chat.quickResumePanelId = o.quickResumePanelId
    if (typeof o.quickProfile === 'string') chat.quickProfile = o.quickProfile
    const subject = o.quickSubject as Chat['quickSubject']
    if (subject && typeof subject.name === 'string' && typeof subject.id === 'string'
      && ['file', 'board', 'map', 'extension', 'artifact', 'panel', 'chat'].includes(subject.kind)) chat.quickSubject = subject
  }
  if (typeof o.goal === 'string' && o.goal.trim()) chat.goal = o.goal
  if (typeof o.pendingActorName === 'string' && o.pendingActorName.trim()) chat.pendingActorName = o.pendingActorName
  if (typeof o.titleIsDefault === 'boolean') chat.titleIsDefault = o.titleIsDefault
  if (o.workerManaged === true) chat.workerManaged = true
  const identity = o.workerIdentity as Record<string, unknown> | undefined
  if (chat.workerManaged && identity && typeof identity.actorId === 'string' && identity.actorId
    && typeof identity.displayName === 'string' && identity.displayName.trim()) {
    chat.workerIdentity = {
      ...unknownFields(identity, WORKER_IDENTITY_SHAPE),
      actorId: identity.actorId, displayName: identity.displayName,
      ...(typeof identity.parentActorId === 'string' ? { parentActorId: identity.parentActorId } : {}),
    }
  }
  if (typeof o.continuedFromChatId === 'string') chat.continuedFromChatId = o.continuedFromChatId
  if (typeof o.hostPanelId === 'string') chat.hostPanelId = o.hostPanelId
  if (typeof o.splitFromPanelId === 'string') chat.splitFromPanelId = o.splitFromPanelId
  if (typeof o.worktreeId === 'string') chat.worktreeId = o.worktreeId
  if (typeof o.sessionFile === 'string') chat.sessionFile = o.sessionFile
  if (typeof o.lastMessageAt === 'number' && Number.isFinite(o.lastMessageAt)) chat.lastMessageAt = o.lastMessageAt
  if (o.private === true) chat.private = true
  if (o.pinned === true) {
    chat.pinned = true
    if (typeof o.pinOrder === 'number' && Number.isFinite(o.pinOrder)) chat.pinOrder = o.pinOrder
  }
  const m = o.model
  if (isPlainObject(m) && typeof m.provider === 'string' && typeof m.model === 'string') {
    chat.model = {
      ...unknownFields(m, MODEL_SHAPE),
      provider: m.provider, model: m.model,
      ...(typeof m.endpointName === 'string' ? { endpointName: m.endpointName } : {}),
      ...(CONNECTION_METHODS.has(m.method) ? { method: m.method as ConnectionMethod } : {}),
    }
  }
  const voice = normalizeVoice(o.voice)
  if (voice) chat.voice = voice
  if (o.timeline === true && !chat.quick && !chat.workerManaged && !voice) chat.timeline = true
  const view = o.view
  if (isPlainObject(view) && (view.details === 'hidden' || view.details === 'shown')
    && (view.width === 'narrow' || view.width === 'medium' || view.width === 'wide' || view.width === 'full')) {
    chat.view = { ...view, details: view.details, width: view.width }
  }
  return chat
}

/** Coerce the voice half of a record (Voice Interface §7.5); null when it is
 *  not a usable voice record, which leaves the chat a typed chat. */
function normalizeVoice(raw: unknown): VoiceChatRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const model = o.model as Record<string, unknown> | undefined
  if (!model || typeof model.provider !== 'string' || typeof model.id !== 'string') return null
  const voice: VoiceChatRecord = {
    ...unknownFields(o, VOICE_SHAPE),
    model: { ...unknownFields(model, VOICE_SHAPE.fields.model as StructShape), provider: model.provider, id: model.id },
    thinkingLevel: typeof o.thinkingLevel === 'string' && isCodingThinkingLevel(o.thinkingLevel) ? o.thinkingLevel : null,
    createdVia: o.createdVia === 'plus' ? 'plus' : 'key',
    lastActiveAt: typeof o.lastActiveAt === 'number' ? o.lastActiveAt : 0,
    overviewAutoOpened: o.overviewAutoOpened === true,
  }
  if (typeof o.seenFinishedAt === 'number') voice.seenFinishedAt = o.seenFinishedAt
  if (typeof o.summary === 'string') voice.summary = o.summary
  if (typeof o.lastOutcome === 'string' && ['running', 'finished', 'failed', 'needs-input', 'cancelled'].includes(o.lastOutcome)) voice.lastOutcome = o.lastOutcome as VoiceChatRecord['lastOutcome']
  const interrupted = o.interrupted as Record<string, unknown> | undefined
  if (interrupted && typeof interrupted.at === 'number' && typeof interrupted.lastUserMessage === 'string') {
    voice.interrupted = { ...unknownFields(interrupted, VOICE_SHAPE.fields.interrupted as StructShape), at: interrupted.at, lastUserMessage: interrupted.lastUserMessage }
  }
  const guarded = o.lastGuardedCall as Record<string, unknown> | undefined
  if (guarded && typeof guarded.toolName === 'string' && typeof guarded.argsHash === 'string') {
    voice.lastGuardedCall = { ...unknownFields(guarded, VOICE_SHAPE.fields.lastGuardedCall as StructShape), toolName: guarded.toolName, argsHash: guarded.argsHash }
  }
  return voice
}

/** The watched voice conversation per root, kept beside its chats (REQ-021 c3).
 *  The renderer saves the chat list whole; main carries the watched id across
 *  those saves. */
const watchedByRoot = new Map<string, string | undefined>()
const pendingWatch = new Map<string, symbol>()


function normalizeWatched(parsed: unknown, chats: Chat[]): string | undefined {
  const id = (parsed as { watchedChatId?: unknown } | null)?.watchedChatId
  return typeof id === 'string' && chats.some(chat => chat.id === id) ? id : undefined
}

/** Coerce a parsed chats file into a clean Chat[] (shared local/remote). */
function restoredChats(root: string, parsed: unknown): Chat[] {
  const chats = normalizeChatsFile(parsed)
  const available = chats.filter(chat => !chat.sessionFile || resolveReference(root, chat.sessionFile))
  if (chats.length && !available.length) throw new Error(t('main:workspaceFormat.invalidTranscript', { id: chats[0].id }))
  return available.map(chat => chatReferences(chat, root, 'load'))
}

function chatReferences(chat: Chat, root: string, mode: 'save' | 'load'): Chat {
  const convert = mode === 'save' ? storeReference : resolveReference
  const result = { ...chat }
  if (chat.sessionFile) {
    result.sessionFile = convert(root, chat.sessionFile)
    if (!result.sessionFile) throw new Error(t('main:workspaceFormat.invalidTranscript', { id: chat.id }))
  }
  const made = chat.quickOutcome?.made
  if (made?.kind === 'file' && chat.quickOutcome && (mode === 'save' || made.id.startsWith('./'))) {
    let id = convert(root, mode === 'load' ? made.id.slice(2) : made.id)
    if (mode === 'save' && id !== made.id) id = './' + id
    if (id) result.quickOutcome = { ...chat.quickOutcome, made: { ...made, id } }
  }
  if (chat.quickSubject?.kind === 'file') {
    // A joined screen can supply a plain relative subject ID. Keep its
    // identity distinct from a path that must expand back to a locator.
    const original = chat.quickSubject.id
    if (mode === 'load' && !original.startsWith('./')) return result
    let id = convert(root, mode === 'load' ? original.slice(2) : original)
    if (mode === 'save' && id !== original) id = './' + id
    result.quickSubject = id ? { ...chat.quickSubject, id } : undefined
  }
  return result
}

function normalizeChatsFile(parsed: unknown): Chat[] {
  const o = parsed as Partial<ProjectChatsFile> | null
  if (!o || !Array.isArray(o.chats)) return []
  return o.chats.map(normalizeChat).filter((c): c is Chat => c !== null)
}

// Bind each operation to the owning workspace, including local workspaces.
function chatTargets(rootPath: string) {
  const { runtime, path: base } = workspaceFileRuntime(rootPath)
  const host = base.startsWith('/') ? path.posix : path.win32
  const dir = host.join(base, CATE_DIR)
  return { runtime, file: host.join(dir, CHATS_FILE), gitignoreFile: host.join(dir, '.gitignore') }
}

/** Remote roots whose list was read successfully in this session (absent and
 *  corrupt count as read). A root not in here is never written: the server's
 *  list may exist and just not have been read yet. */
const readRemoteRoots = new Set<string>()

function isAbsentFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
    || /^ENOENT\b/.test(String((error as Error | null)?.message ?? ''))
}

/** A failed read (transport error, runtime not registered) rejects: it is not "no chats". */
async function loadChatsRemote(rootPath: string): Promise<Chat[]> {
  const { runtime, file } = chatTargets(rootPath)
  let raw: string | null
  try {
    raw = await runtime.file.readFile(file)
  } catch (error) {
    if (!isAbsentFile(error)) throw error
    raw = null // absent — no chats yet; the first new chat creates the file
  }
  if (!raw) { readRemoteRoots.add(rootPath); return [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    log.warn('[projectChatsStore] corrupt remote %s; starting empty', file)
    readRemoteRoots.add(rootPath)
    return []
  }
  const chats = restoredChats(rootPath, parsed)
  if (!pendingWatch.has(rootPath)) watchedByRoot.set(rootPath, normalizeWatched(parsed, chats))
  readRemoteRoots.add(rootPath)
  return chats
}

async function saveChatList(rootPath: string, chats: Chat[]): Promise<void> {
  // Resolve the workspace first, so an unregistered root reports that, not a missing read.
  const { runtime, file, gitignoreFile } = chatTargets(rootPath)
  if (!isLocalLocator(rootPath) && !readRemoteRoots.has(rootPath)) {
    throw new Error(t('main:errors.chatsNotReadYet', { path: rootPath }))
  }
  // Keep a workspace’s own ignore rules when present.
  await runtime.file
    .stat(gitignoreFile)
    .catch(() => runtime.file.writeFile(gitignoreFile, CATE_GITIGNORE_CONTENT))
  const onServer = await runtime.file.readFile(file).catch(error => {
    if (isAbsentFile(error)) return null
    throw error
  })
  if (onServer !== null) {
    const previous = parseExisting(onServer)
    if (!isPlainObject(previous) || !Array.isArray(previous.chats)) {
      if (!chats.length) throw new Error(t('main:workspaceFormat.invalid'))
      // Retain the exact damaged bytes before accepting a nonempty replacement.
      const backup = file + '.corrupt-' + Date.now()
      await runtime.file.writeFile(backup, onServer)
      if (await runtime.file.readFile(backup) !== onServer || await runtime.file.readFile(file) !== onServer) {
        throw new Error(t('main:workspaceFormat.invalid'))
      }
    }
  }
  const selection = pendingWatch.get(rootPath)
  const payload = chatsFile(rootPath, chats, onServer)
  await runtime.file.writeFile(file, `${JSON.stringify(payload, null, 2)}\n`)
  if (onServer) {
    const previous = normalizeChatsFile(parseExisting(onServer))
    const kept = new Set(payload.chats.map(chat => chat.id))
    for (const chat of previous) {
      if (chat.timeline && !kept.has(chat.id)) await deleteTimeline(rootPath,chat.id).catch(() => {})
    }
  }
  // A selection can arrive mid-write, or name a chat still queued for creation.
  if (pendingWatch.get(rootPath) !== selection) return
  if (selection && payload.watchedChatId !== watchedByRoot.get(rootPath)) return
  pendingWatch.delete(rootPath)
  watchedByRoot.set(rootPath, payload.watchedChatId)
}

/** The file to write: the list, the watched id, and what the file as last written (`lastWritten`) holds that this release doesn't know (INV-12). */
function chatsFile(rootPath: string, chats: Chat[], lastWritten: string | null): ProjectChatsFile {
  const existing = parseExisting(lastWritten)
  const watched = pendingWatch.has(rootPath) ? watchedByRoot.get(rootPath) : normalizeWatched(existing, chats)
  const stored = chats.map(chat => chatReferences(chat, rootPath, 'save'))
  // A window cannot delete an unavailable record it never received. Retain
  // its exact fields and position until the owner repairs the stored link.
  if (isPlainObject(existing) && Array.isArray(existing.chats)) {
    existing.chats.forEach((row, index) => {
      if (typeof row?.sessionFile === 'string' && row.sessionFile && !resolveReference(rootPath, row.sessionFile) &&
          !stored.some(chat => chat.id === row.id)) stored.splice(index, 0, row)
    })
  }
  const file: ProjectChatsFile = { version: 1, chats: stored, ...(watched && chats.some(chat => chat.id === watched) ? { watchedChatId: watched } : {}) }
  // The renderer's chats hold unknown fields from an earlier load; the file's are newer.
  return carryUnknownFields(file, existing, CHATS_FILE_SHAPE, { fileWins: true })
}

/** Chats saved before `lastMessageAt` existed get it from when their
 *  transcript was last written, or else from `updatedAt`. Idempotent. */
async function withLastMessageAt(chats: Chat[], files: import('./runtime/types').FileHost): Promise<Chat[]> {
  return Promise.all(chats.map(async (chat) => {
    if (chat.lastMessageAt !== undefined) return chat
    let at = chat.voice?.lastActiveAt ?? chat.updatedAt
    if (chat.sessionFile && path.isAbsolute(chat.sessionFile)) {
      try { at = (await files.stat(chat.sessionFile)).mtimeMs ?? at } catch { /* transcript gone: keep the fallback */ }
    }
    return { ...chat, lastMessageAt: Math.round(at) }
  }))
}

/** Read `.cooperate/chats.json` for a project. Missing → []; unparseable →
 *  quarantined locally (kept for recovery) then []. */
export async function loadChats(rootPath: string, deriveInterrupted = true): Promise<Chat[]> {
  if (!isLocalLocator(rootPath)) return loadChatsRemote(rootPath)
  const { runtime, file } = chatTargets(rootPath)
  let raw: string
  try { raw = await runtime.file.readFile(file) }
  catch (error) { if (isAbsentFile(error)) return []; throw error }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Unparseable (bad hand-edit / crash mid-write): quarantine the broken file
    // so it survives for recovery instead of being silently overwritten by the
    // next save — the same posture jsonStateFile applies to userData files.
    const backup = await runtime.file.rename(file, file + '.corrupt-' + Date.now()).catch(() => null)
    log.warn('[projectChatsStore] corrupt %s%s; starting empty', file, backup ? `, backed up to ${backup}` : '')
    return []
  }
  const chats = await withLastMessageAt(restoredChats(rootPath, parsed), runtime.file)
  if (!pendingWatch.has(rootPath)) watchedByRoot.set(rootPath, normalizeWatched(parsed, chats))
  return deriveInterrupted && interruptedDeriver ? interruptedDeriver(rootPath, chats) : chats
}

/** Start-up derivation of `voice.interrupted` (REQ-031 c2), injected by the
 *  voice module so this store keeps no dependency on the agent runtime. */
let interruptedDeriver: ((rootPath: string, chats: Chat[]) => Promise<Chat[]>) | undefined
export function setInterruptedDeriver(deriver: typeof interruptedDeriver): void { interruptedDeriver = deriver }

async function writeChats(rootPath: string, chats: Chat[]): Promise<void> {
  await saveChatList(rootPath, chats)
  tellChatListChanged(rootPath)
}

/** Marks recorded at quit, per root (Voice REQ-031 c2). Each is applied in the
 *  root's write queue and to every list saved after it, so a save built from a
 *  list that never had the mark cannot drop it (GAP-036). */
const quitMarks = new Map<string, Array<(chats: Chat[]) => Chat[]>>()
const withQuitMarks = (rootPath: string, chats: Chat[]): Chat[] =>
  (quitMarks.get(rootPath) ?? []).reduce((list, mark) => mark(list), chats)

// A save sent by another window may still contain the old Pi path.
const replacedHistories = new Map<string, Map<string, { chatId: string; next: string; lastMessageAt?: number }>>()

export function replaceProjectChatHistory(rootPath: string, chatId: string, previous: string, next: string, lastMessageAt?: number): Promise<boolean> {
  return writes.run(rootPath, async () => {
    const base = await loadChatsRaw(rootPath)
    const chat = base.find(candidate => candidate.id === chatId)
    if (!chat || chat.sessionFile && parseLocator(chat.sessionFile).path !== parseLocator(previous).path) return false
    const chats = base.map(candidate => candidate === chat ? cutChatMetadata(chat, next, lastMessageAt) : candidate)
    await writeChats(rootPath, chats)
    const replacements = replacedHistories.get(rootPath) ?? new Map()
    replacedHistories.set(rootPath, replacements)
    const replacement = { chatId, next, lastMessageAt }
    replacements.set(parseLocator(previous).path, replacement)
    replacements.set(`unsaved:${chatId}`, replacement)
    return true
  })
}

function withCurrentHistory(rootPath: string, chat: Chat): Chat {
  const replacements = replacedHistories.get(rootPath)
  while (replacements) {
    const replacement = replacements.get(chat.sessionFile ? parseLocator(chat.sessionFile).path : `unsaved:${chat.id}`)
    if (!replacement || replacement.chatId !== chat.id) break
    chat = cutChatMetadata(chat, replacement.next, replacement.lastMessageAt)
  }
  return chat
}

/** Persist the whole chat list for a project (atomic tmp+rename on both paths). */
export async function saveChats(rootPath: string, chats: Chat[], windowSave?: { deletedQuick?: string }): Promise<void> {
  const marked = withQuitMarks(rootPath, chats.map(chat => withCurrentHistory(rootPath, chat)))
  return writes.run(rootPath, async () => {
    let current = marked.map(chat => withCurrentHistory(rootPath, chat))
    if (windowSave) {
      // Archive transitions and quick-chat lifetimes are owned by the server.
      const stored = await loadChatsRaw(rootPath)
      const byId = new Map(stored.map(c => [c.id, c]))
      current = current.filter(c => !c.quick && !byId.get(c.id)?.quick).map(chat => {
        const prior = byId.get(chat.id)
        return prior ? { ...chat, archivedAt: prior.archivedAt } : chat
      })
      current.push(...stored.filter(c => c.quick && c.id !== windowSave.deletedQuick))
    }
    await writeChats(rootPath, current)
  })
}

// Serialize main-process changes with whole-list saves from windows.
export function updateProjectChats(root: string, change: (chats: Chat[]) => Chat[]): Promise<void> {
  return writes.run(root, async () => {
    const before = await loadChatsRaw(root)
    const after = change(before)
    if (before === after) return
    await writeChats(root, after)
  })
}

/** The quit path's write: `mark` runs in the root's write queue, after every
 *  save asked for before it, on the list as last saved, and stays applied to
 *  any save that lands later in the quit. */
export async function markChatsAtQuit(rootPath: string, mark: (chats: Chat[]) => Chat[]): Promise<void> {
  quitMarks.set(rootPath, [...(quitMarks.get(rootPath) ?? []), mark])
  return writes.run(rootPath, async () => {
    const base = await loadChatsRaw(rootPath)
    const chats = withQuitMarks(rootPath, base)
    if (chats.length === base.length && chats.every((chat, index) => chat === base[index])) return
    await writeChats(rootPath, chats)
  })
}

/** The watched voice conversation remembered for a root; loads the file when
 *  this root has not been read yet. */
export async function loadWatchedChatId(rootPath: string): Promise<string | null> {
  if (!watchedByRoot.has(rootPath)) await loadChats(rootPath)
  return watchedByRoot.get(rootPath) ?? null
}

/** Remember the watched voice conversation beside the root's chats. */
export async function saveWatchedChatId(rootPath: string, chatId: string | null): Promise<void> {
  pendingWatch.set(rootPath, Symbol())
  watchedByRoot.set(rootPath, chatId ?? undefined)
  // The queue already waits for earlier saves. The current file may also
  // contain a repair performed by the owner since this window last saved.
  return writes.run(rootPath, async () => writeChats(rootPath, await loadChatsRaw(rootPath)))
}

/** The chats as stored, without the start-up interrupted derivation. */
async function loadChatsRaw(rootPath: string): Promise<Chat[]> {
  return loadChats(rootPath, false)
}


/** The remote roots each window has read itself, by its webContents id. A
 *  window's save is built from its own list, so main's read of a root (or
 *  another window's) does not make it safe: a window that hasn't read the root
 *  in this page load may be saving a list that was never loaded (REQ-001 c6). */
const readBySender = new Map<number, Set<string>>()

interface ChatsSender {
  id: number
  once(event: 'destroyed', listener: () => void): unknown
  on(event: 'did-start-navigation', listener: (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => void): unknown
}

function rememberSenderRead(sender: ChatsSender, rootPath: string): void {
  let roots = readBySender.get(sender.id)
  if (!roots) {
    roots = new Set()
    readBySender.set(sender.id, roots)
    const forget = () => { readBySender.delete(sender.id) }
    sender.once('destroyed', forget)
    // A reload starts a page that has read nothing.
    sender.on('did-start-navigation', (details) => {
      if (details?.isMainFrame !== false && !details?.isSameDocument) forget()
    })
  }
  roots.add(rootPath)
}

/** Remote saves require a successful read by this window on the same connection. */
export function senderMaySave(senderId: number, rootPath: string): boolean {
  return isLocalLocator(rootPath) || (readBySender.get(senderId)?.has(rootPath) ?? false)
}

export async function loadChatReads(root: string, id: string) {
  if (!id) return []
  const { runtime, path } = workspaceFileRuntime(root)
  const records = await runtime.file.provenance?.(path, { list: { chat: id } })
  return records?.filter(record => record.source.kind === 'file' || record.source.kind === 'web') ?? []
}

export function registerProjectChatsHandlers(manager?: Parameters<typeof import('./chatArchive').changeChatArchive>[0]): void {
  subscribeTimelines((root,id) => {
    void import('./windowRegistry').then(({ broadcastToAll }) => broadcastToAll(PROJECT_TIMELINE_CHANGED,root,id))
  })
  ipcMain.handle(PROJECT_CHAT_ARCHIVE, async (_event, root: string, id: string, mode: 'archive' | 'restore', stop = false) => {
    const workspace = workspaceUsingRoot(root)
    if (!workspace || !id || (mode !== 'archive' && mode !== 'restore')) return { ok: false }
    const { joinedServeFor, callServer, reachedByJoin } = await import('./serve/joinedServer')
    const joined = joinedServeFor(workspace.id)
    if (joined) return callServer(joined, 'chat', mode, [id, stop])
    if (!manager || reachedByJoin(parseLocator(root).runtimeId)) return { ok: false }
    const { changeChatArchive } = await import('./chatArchive')
    return changeChatArchive(manager, workspace.id, root, id, mode, stop === true)
  })
  ipcMain.handle(PROJECT_CHAT_READS, async (_event, root: string, id: string) => {
    const workspace = workspaceUsingRoot(root)
    if (!workspace || !id) return []
    const { joinedServeFor, callServer, reachedByJoin } = await import('./serve/joinedServer')
    const joined = joinedServeFor(workspace.id)
    if (joined) return callServer(joined, 'chat', 'reads', [id]).catch(() => [])
    if (reachedByJoin(parseLocator(root).runtimeId)) return []
    return loadChatReads(root, id)
  })
  ipcMain.handle(PROJECT_TIMELINE_LOAD, async (_event, root: string, id: string) => {
    const workspace = workspaceUsingRoot(root)
    if (!workspace) return null
    const { joinedServeFor, callServer, reachedByJoin } = await import('./serve/joinedServer')
    const joined = joinedServeFor(workspace.id)
    if (joined) return callServer(joined,'chat','timeline',[id]).catch(() => null)
    if (reachedByJoin(parseLocator(root).runtimeId)) return null
    return loadTimeline(root,id)
  })
  ipcMain.handle(PROJECT_CHATS_LOAD, async (event, rootPath: string) => {
    // A window may publish a folder before main registers its scope.
    // Wait for that folder only. On timeout the scoped read still fails closed.
    if (!workspaceUsingRoot(rootPath)) {
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer)
          offOpen()
          offFolder()
          resolve()
        }
        const ready = (info: { rootPath?: string }) => { if (info.rootPath === rootPath) finish() }
        const offOpen = onLocalWorkspaceOpened(ready)
        const offFolder = onWorkspaceFolderGiven(ready)
        const timer = setTimeout(finish, 2000)
      })
    }
    const chats = await loadChats(rootPath)
    if (!isLocalLocator(rootPath)) rememberSenderRead(event.sender as unknown as ChatsSender, rootPath)
    return chats
  })

  ipcMain.handle(PROJECT_CHATS_SAVE, async (event, rootPath: string, chats: Chat[], requireSuccess?: boolean, deletedQuick?: string) => {
    try {
      if (!senderMaySave(event.sender.id, rootPath)) {
        throw new Error(t('main:errors.chatsNotReadYet', { path: rootPath }))
      }
      // Main owns the quick-chat lifecycle. A window may still hold the list from
      // before a quick chat started, or before it closed on another screen.
      await saveChats(rootPath, chats, { deletedQuick })
    } catch (err) {
      log.warn('[projectChatsStore] save failed for %s: %O', rootPath, err)
      if (requireSuccess === true) throw err
    }
  })

  ipcMain.handle(PROJECT_CHATS_WATCHED_GET, async (_event, rootPath: string) => loadWatchedChatId(rootPath))

  ipcMain.handle(PROJECT_CHATS_WATCHED_SET, async (_event, rootPath: string, chatId: string | null) => {
    try {
      await saveWatchedChatId(rootPath, typeof chatId === 'string' && chatId ? chatId : null)
    } catch (err) {
      log.warn('[projectChatsStore] watched save failed for %s: %O', rootPath, err)
    }
  })
}
