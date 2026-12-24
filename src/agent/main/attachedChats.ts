import { optimizationCaptureActive, recordJournalEvent } from '../../main/journal/captureRuntime'
import { loadChats, updateProjectChats } from '../../main/projectChatsStore'
import { callServer, joinedServeFor } from '../../main/serve/joinedServer'
import type { ServedChatDriver } from '../../main/serve/chatsServed'
import type { QuickChatSubject, QuickChatSource, QuickChatState } from '../../shared/types'
import { formatLocator } from '../../shared/runtimeLocator'
import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { app, dialog, ipcMain, type BrowserWindow, type WebContents } from 'electron'
import { ATTACHED_CHAT, ATTACHED_CHAT_CLOSE } from '../../shared/ipc-channels'
import { t } from '../../shared/i18n'
import type { AttachedChatCloseResult, AttachedChatCloseTarget, Chat, PanelTransferSnapshot } from '../../shared/types'
import { getWorkspaceInfo, setWorkspaceAttachedChatLifecycle } from '../../main/workspaceManager'
import { workspaceFileRuntime } from '../../main/workspaceFileRuntime'
import { onWindowClosed, windowFromEvent } from '../../main/windowRegistry'
import { keepAppWithoutWindows } from '../../main/serve/serveState'
import { getWindowPanels } from '../../main/windowPanels'
import { KeyedLock } from '../../main/keyedLock'
import log from '../../main/logger'
import { hostCodingDir, hostJoin } from './codingDir'
import { checkSessionReadable } from './sessionTail'
import { chatEventsSuffix } from './chatEvents'
import type { CodingManager } from './codingManager'

const transcriptFolder = 'attached-chats'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const keyFor = (chat: Chat) => `cate-direct:${chat.id}`

interface AttachedChat {
  chat: Chat
  workspaceId: string
  root: string
  windowId?: number
  destinationWindowId?: number
  joined?: boolean
  closing?: boolean
}

const active = new Map<string, AttachedChat>()
const operations = new KeyedLock()
let quitting = false

function sourceKey(workspaceId: string, panelId: string): string {
  return `${workspaceId}\0${panelId}`
}

export function attachedChatForSession(workspaceId: string, key: string): Chat | undefined {
  return [...active.values()].find(entry => entry.workspaceId === workspaceId && !entry.closing && keyFor(entry.chat) === key)?.chat
}

function panelEntries(workspaceId: string, panelId: string) {
  return [...active.values()].filter(e => e.workspaceId === workspaceId && e.chat.attachedToPanelId === panelId && !e.closing)
}

export function attachedChatSessionsForPanel(workspaceId: string, panelId: string): string[] {
  return panelEntries(workspaceId, panelId).map(e => keyFor(e.chat))
}

export async function markQuickPrompt(workspaceId: string, key: string): Promise<void> {
  const entry = [...active.values()].find(e => e.workspaceId === workspaceId && keyFor(e.chat) === key)
  if (!entry) return
  const lastMessageAt = Date.now()
  await updateProjectChats(entry.root, chats => chats.map(c => c.id === entry.chat.id ? { ...c, lastMessageAt } : c))
  entry.chat = { ...entry.chat, lastMessageAt }
}

export async function replaceAttachedChatHistory(workspaceId: string, key: string, sessionFile: string): Promise<boolean> {
  const entry = [...active.values()].find(candidate => candidate.workspaceId === workspaceId && !candidate.closing && keyFor(candidate.chat) === key)
  if (!entry) return false
  await updateProjectChats(entry.root, chats => chats.map(c => c.id === entry.chat.id ? { ...c, sessionFile } : c))
  entry.chat = { ...entry.chat, sessionFile }
  return true
}

function transcriptRoot(runtimeId: string, root: string): string {
  // Installed, development and driver profiles can share a workspace. Each
  // only sweeps its own transcripts, including on a shared remote runtime.
  return hostJoin(runtimeId, hostCodingDir(runtimeId, root), 'sessions', transcriptFolder, profileId())
}

function profileId() {
  return createHash('sha256').update(hostname()).update('\0').update(app.getPath('userData')).digest('hex')
}

export function attachedChatDirectory(runtimeId: string, root: string, chat: Chat): string {
  return hostJoin(runtimeId, transcriptRoot(runtimeId, root), chat.id)
}

export function transferAttachedChats(snapshot: PanelTransferSnapshot, from: number, to: number): void {
  const moved = new Set([snapshot.panel.id, ...Object.keys(snapshot.canvasState?.childPanels ?? {})])
  for (const entry of active.values()) {
    const source = entry.chat.attachedToPanelId
    if ((entry.destinationWindowId ?? entry.windowId) !== from || !source || !moved.has(source)) continue
    entry.destinationWindowId = to
    const settings = snapshot.attachedChats?.[entry.chat.id] ?? snapshot.attachedChats?.[source]
    if (settings?.id === entry.chat.id) entry.chat = { ...entry.chat, model: settings.model, worktreeId: settings.worktreeId }
  }
}

function subjectOf(workspaceId: string, panelId: string, source?: QuickChatSource): QuickChatSubject {
  const panel = source ?? getWindowPanels().find(p => p.panelId === panelId && (!p.workspaceId || p.workspaceId === workspaceId))
  const name = panel?.title || panel?.name || t('canvas:attachedChat.title')
  if (panel?.filePath) return { kind: 'file', id: panel.filePath, name: panel.filePath.split(/[\\/]/).pop() || name }
  if (panel?.boardId) return { kind: 'board', id: panel.boardId, name }
  if (panel?.mapId) return { kind: 'map', id: panel.mapId, name }
  if (panel?.artifactId) return { kind: 'artifact', id: panel.artifactId, name }
  if (panel?.extensionItemId) return { kind: 'extension', id: panel.extensionItemId, name }
  return { kind: 'panel', id: panelId, name }
}

async function startQuick(root: string, panelId: string, quickSubject: QuickChatSubject, source?: Chat['quickSource']): Promise<Chat> {
  const now = Date.now()
  const chat: Chat = { id: randomUUID(), title: t('canvas:attachedChat.title'), quick: true,
    quickSubject, quickOriginPanelId: panelId, quickResumePanelId: panelId, quickProfile: profileId(), lastMessageAt: 0, createdAt: now, updatedAt: now }
  await updateProjectChats(root, chats => {
    if (source) {
      const parent = chats.find(c => c.id === source.chatId)
      if (!parent || parent.archivedAt || parent.quick) throw new Error(t('canvas:attachedChat.workspaceUnavailable'))
      chat.title = source.instruction
      chat.quickSource = source
      chat.quickSubject = {kind:'chat', id:parent.id, name:parent.title, entryId:source.entryId}
      if (parent.private) chat.private = true
    } else if (quickSubject.kind === 'panel') {
      // Resolve the chat on the workspace host, including for a joined screen.
      const owner = chats.find(c => c.hostPanelId === panelId && !c.quick)
      if (owner) {
        chat.quickSubject = { kind: 'chat', id: owner.id, name: owner.title || quickSubject.name }
        if (owner.private) chat.private = true
      }
    }
    return [...chats, chat]
  })
  return { ...chat, attachedToPanelId: panelId }
}

async function continueReport(entry: AttachedChat, index: number, entryId?: string) {
  if (entry.chat.quickSource && entry.chat.quickContinueAt === undefined && Number.isSafeInteger(index) && index >= 0) {
    await updateProjectChats(entry.root, chats => chats.map(c=>c.id===entry.chat.id ? {...c,quickContinueAt:index,quickContinueEntryId:entryId} : c))
    entry.chat = {...entry.chat,quickContinueAt:index,quickContinueEntryId:entryId}
  }
  return entry.chat
}

function reportArchive(ws: string, reason: 'quick-chat-closed' | 'quick-chat-recovered') {
  if (optimizationCaptureActive()) recordJournalEvent({ kind: 'chat.archive', ws, data: { reason, workers: 0 } })
}

async function archiveQuick(entry: AttachedChat, resume = false) {
  let archived = false
  let empty = false
  await updateProjectChats(entry.root, chats => chats.flatMap(c => {
    if (c.id !== entry.chat.id) return [c]
    if (!c.lastMessageAt) {
      empty = true
      return []
    }
    archived = true
    return [{ ...c, quickOutcome: entry.chat.quickOutcome ?? c.quickOutcome, quickResumePanelId: resume ? c.quickResumePanelId : undefined, archivedAt: Date.now() }]
  }))
  if (empty) {
    const { runtime, path } = workspaceFileRuntime(entry.root)
    const folder = attachedChatDirectory(runtime.id, path, entry.chat)
    await runtime.file.remove(folder).catch(error => {
      if (!/ENOENT|no such file/i.test(String(error))) throw error
    })
  }
  if (archived) reportArchive(entry.workspaceId, 'quick-chat-closed')
}

// A relaunch recovers the same ids after quit or crash cleanup archived them.
// The old boolean pane had no id and requests one new chat on first mount.
async function restorePanel(workspaceId: string, root: string, panelId: string, saved: QuickChatState[]) {
  if (!saved.length || panelEntries(workspaceId, panelId).length) return
  if (saved.length === 1 && !saved[0].chatId) {
    const chat = await startQuick(root, panelId, subjectOf(workspaceId, panelId))
    active.set(chat.id, { chat, workspaceId, root })
    return
  }
  const restored = new Map<string, Chat>()
  const ids = new Set(saved.map(q => q.chatId))
  const profile = profileId()
  const missing = new Set(ids)
  await updateProjectChats(root, chats => {
    const updated = chats.map(c => {
      missing.delete(c.id)
      if (!ids.has(c.id) || !c.quick || c.quickResumePanelId !== panelId || c.quickProfile !== profile || active.has(c.id)) return c
      // A session path is allocated before the first message writes a transcript.
      const chat = { ...c, archivedAt: undefined, sessionFile: c.lastMessageAt === 0 ? undefined : c.sessionFile }
      restored.set(chat.id, chat)
      return chat
    })
    return restored.size ? updated : chats
  })
  for (const id of ids) {
    // Layouts keep frame geometry when an empty session is discarded at quit.
    // Reopen that frame with a new identity. Never unarchive a non-resumable chat.
    const chat = missing.has(id) ? await startQuick(root, panelId, subjectOf(workspaceId, panelId)) : restored.get(id)
    if (chat) active.set(chat.id, { chat: { ...chat, attachedToPanelId: panelId }, workspaceId, root })
  }
}

export async function servedQuickChat(manager: ServedChatDriver, workspaceId: string, root: string,
  method: 'quickAct' | 'quickContinue' | 'quickOpen' | 'quickOpenNew' | 'quickList' | 'quickClose' | 'quickBusy', panelId: string, value: unknown) {
  return operations.run(sourceKey(workspaceId, panelId), async () => {
    if (method === 'quickList') {
      if (Array.isArray(value)) await restorePanel(workspaceId, root, panelId, value)
      return panelEntries(workspaceId, panelId).map(e => e.chat)
    }
    const entries = panelEntries(workspaceId, panelId)
    if (method === 'quickOpen' || method === 'quickOpenNew' || method === 'quickAct') {
      if (method === 'quickOpen' && entries.length) return entries.at(-1)!.chat
      const chat = method === 'quickAct'
        ? await startQuick(root, panelId, subjectOf(workspaceId,panelId), value as Chat['quickSource'])
        : await startQuick(root, panelId, value as QuickChatSubject)
      active.set(chat.id, { chat, root, workspaceId })
      return chat
    }
    const request = value as {chatId:string; index:number; entryId?:string; resume?:boolean; outcome?:Chat['quickOutcome']}
    const entry = entries.find(e => e.chat.id === (typeof value === 'string' ? value : request?.chatId))
    if (!entry) return false
    if (method === 'quickContinue') return continueReport(entry,request.index,request.entryId)
    if (method === 'quickClose' && request.outcome) entry.chat.quickOutcome = request.outcome
    const busy = manager.isAttachedChatBusy(keyFor(entry.chat))
    if (method === 'quickBusy' || busy) return busy
    entry.closing = true
    try {
      await manager.dispose(keyFor(entry.chat), { stopCodingAgents: true, cause: 'view-closed' })
      await archiveQuick(entry, request.resume)
      active.delete(entry.chat.id)
      return false
    } finally {
      entry.closing = false
    }
  })
}

/** Recover only this profile. A saved but never prompted chat may have no directory. */
export async function cleanStaleAttachedChats(root: string): Promise<void> {
  const { runtime, path, workspaceId } = workspaceFileRuntime(root)
  if (joinedServeFor(workspaceId)) return
  const parent = transcriptRoot(runtime.id, path)
  const entries = await runtime.file.readDir(parent).catch(error => {
    if (/ENOENT|no such file/i.test(String(error))) return []
    throw error
  })
  const profile = profileId()
  const live = (id: string) => [...active.values()].some(e => e.root === root && e.chat.id === id)
  // Only orphaned folders need their transcript read to reconstruct metadata.
  const known = new Set(entries.length
    ? (await loadChats(root, false)).filter(chat => chat.sessionFile || chat.archivedAt).map(chat => chat.id)
    : [])
  const recovered = new Map<string, Chat>()
  for (const entry of entries) {
    if (!entry.isDirectory || !uuid.test(entry.name) || live(entry.name) || known.has(entry.name)) continue
    const folder = hostJoin(runtime.id, parent, entry.name)
    const files = (await runtime.file.readDir(folder)).filter(f => !f.isDirectory && f.name.endsWith('.jsonl') && !f.name.endsWith(chatEventsSuffix))
    const file = files.sort((a,b) => b.name.localeCompare(a.name))[0]
    if (!file) continue
    const full = hostJoin(runtime.id, folder, file.name)
    const text = await runtime.file.readFile(full)
    let first = 0, last = 0
    for (const line of text.split('\n')) {
      try {
        const at = Date.parse(JSON.parse(line).timestamp)
        if (Number.isFinite(at)) { first ||= at; last = at }
      } catch { /* interrupted last line */ }
    }
    recovered.set(entry.name, { id: entry.name, quick: true, quickProfile: profile, title: t('canvas:attachedChat.title'),
      createdAt: first, updatedAt: last, lastMessageAt: last, sessionFile: formatLocator({ runtimeId: runtime.id, path: full }) })
  }
  let count = 0
  await updateProjectChats(root, chats => {
    const now = Date.now()
    const updated = chats.map(chat => {
      const file = recovered.get(chat.id)
      recovered.delete(chat.id)
      if (!chat.quick || chat.quickProfile !== profile || chat.archivedAt || live(chat.id)) return chat
      count++
      return { ...chat, sessionFile: chat.sessionFile ?? file?.sessionFile, archivedAt: now }
    })
    for (const chat of recovered.values()) if (!live(chat.id)) updated.push({ ...chat, archivedAt: now })
    count += updated.length - chats.length
    return updated.length === chats.length && updated.every((c,i) => c === chats[i]) ? chats : updated
  })
  for (let i = 0; i < count; i++) reportArchive(workspaceId, 'quick-chat-recovered')
}

async function closeChat(manager: CodingManager, key: string, entry: AttachedChat, sender?: WebContents, resume = false): Promise<void> {
  entry.closing = true
  if (entry.joined) {
    const joined = joinedServeFor(entry.workspaceId)
    const request = resume || entry.chat.quickOutcome
      ? { chatId: entry.chat.id, outcome: entry.chat.quickOutcome, resume }
      : entry.chat.id
    if (!joined || await callServer(joined, 'chat', 'quickClose', [entry.chat.attachedToPanelId, request])) {
      entry.closing = false
      throw new Error(t('canvas:attachedChat.closeBusy'))
    }
    active.delete(key)
    return
  }
  await manager.dispose(keyFor(entry.chat), {
    stopCodingAgents: true, workspaceId: entry.workspaceId, cause: 'view-closed',
  }, sender)
  await archiveQuick(entry, resume)
  active.delete(key)
}

export async function closeAttachedChatsAtQuit(manager: CodingManager): Promise<void> {
  await Promise.all([...active].map(([key, entry]) =>
    operations.run(sourceKey(entry.workspaceId, entry.chat.attachedToPanelId!), async () => {
      if (active.get(key) === entry) await closeChat(manager, key, entry, undefined, true)
    }).catch(error => log.warn('[attached chat] transcript cleanup failed: %O', error))))
}

function prepareClose(manager: CodingManager, entries: AttachedChat[], reserve: boolean): AttachedChatCloseResult {
  const busy = entries.find(entry => manager.isAttachedChatBusy(keyFor(entry.chat)))
  if (busy) return { status: 'busy', panelId: busy.chat.attachedToPanelId! }
  if (reserve) {
    // Reserve the entire close before any disposal can await. Turn admission
    // uses attachedChatForSession, which excludes these sessions immediately.
    for (const entry of entries) entry.closing = true
  }
  return { status: 'ok' }
}

async function closeTargets(
  manager: CodingManager, targets: AttachedChatCloseTarget[], checkOnly = false, sender?: WebContents,
): Promise<AttachedChatCloseResult> {
  const entries = [...active].filter(([, entry]) => targets.some(target => target.workspaceId === entry.workspaceId
    && (!target.panelIds || target.panelIds.includes(entry.chat.attachedToPanelId!))))
  for (const [, entry] of entries) {
    const joined = entry.joined && joinedServeFor(entry.workspaceId)
    if (joined && await callServer(joined, 'chat', 'quickBusy', [entry.chat.attachedToPanelId, entry.chat.id])) {
      return { status: 'busy', panelId: entry.chat.attachedToPanelId! }
    }
  }
  const result = prepareClose(manager, entries.map(([, entry]) => entry), !checkOnly)
  if (checkOnly || result.status === 'busy') return result
  await Promise.all(entries.map(([key, entry]) => operations.run(sourceKey(entry.workspaceId, entry.chat.attachedToPanelId!), async () => {
    if (active.get(key) === entry) await closeChat(manager, key, entry, sender)
  })))
  return result
}

/** A native close/quit must be rejected before Electron tears down any window. */
export function guardAttachedChatShutdown(
  manager: CodingManager, event: { preventDefault(): void }, parent: BrowserWindow | null | undefined,
  options: { windowIds?: number[]; reserve?: boolean } = {},
): boolean {
  const entries = [...active.values()].filter(entry => !options.windowIds
    || options.windowIds.includes(entry.destinationWindowId ?? entry.windowId ?? -1))
  const result = prepareClose(manager, entries, options.reserve ?? false)
  if (result.status === 'ok') {
    if (!options.windowIds && options.reserve) quitting = true
    return true
  }
  event.preventDefault()
  const name = getWindowPanels().find(panel => panel.panelId === result.panelId)?.title
  const message = name ? t('canvas:attachedChat.closeBusySubject', { name }) : t('canvas:attachedChat.closeBusyTitle')
  const box = { type: 'info' as const, message, detail: t('canvas:attachedChat.closeBusy') }
  void (parent ? dialog.showMessageBox(parent, box) : dialog.showMessageBox(box))
    .catch(error => log.warn('[attached chat] could not show close notice: %O', error))
  return false
}


export function registerAttachedChatHandler(manager: CodingManager): void {
  setWorkspaceAttachedChatLifecycle({
    load: root => cleanStaleAttachedChats(root),
    close: async workspaceId => (await closeTargets(manager, [{ workspaceId }])).status === 'ok',
  })
  ipcMain.handle(ATTACHED_CHAT_CLOSE, (event, targets: AttachedChatCloseTarget[], checkOnly?: boolean) =>
    closeTargets(manager, targets, checkOnly, event.sender))
  ipcMain.handle(ATTACHED_CHAT, async (event, workspaceId: string, panelId: string,
    action: 'list' | 'get' | 'open' | 'openNew' | 'close' | 'act' | 'continue', source?: QuickChatSource | Chat['quickSource'] | Chat['quickOutcome'] | {index:number;entryId?:string}, target?: string | QuickChatState[]) => {
    const root = getWorkspaceInfo(workspaceId)?.rootPath
    if (!root) throw new Error(t('canvas:attachedChat.workspaceUnavailable'))
    const windowId = windowFromEvent(event)?.id
    return operations.run(sourceKey(workspaceId, panelId), async () => {
      const joined = joinedServeFor(workspaceId)
      if (action === 'list' && !quitting) {
        const saved = Array.isArray(target) ? target : []
        if (joined) {
          const chats = await callServer(joined, 'chat', 'quickList', [panelId, saved]) as Chat[]
          const ids = new Set(chats.map(c => c.id))
          for (const e of panelEntries(workspaceId, panelId)) if (!ids.has(e.chat.id)) active.delete(e.chat.id)
          for (const chat of chats) {
            if (!active.has(chat.id)) active.set(chat.id, { chat, workspaceId, root, windowId, joined: true })
          }
        } else await restorePanel(workspaceId, root, panelId, saved)
      }
      const entries = panelEntries(workspaceId, panelId)
        .filter(e => e.destinationWindowId === undefined || e.destinationWindowId === windowId)
      const entry = typeof target === 'string' ? entries.find(e => e.chat.id === target) : entries.at(-1)
      if (action === 'continue' && entry && source && 'index' in source) {
        if (!joined) return continueReport(entry,source.index,source.entryId)
        const chat = await callServer(joined,'chat','quickContinue',[panelId,{chatId:entry.chat.id,index:source.index,entryId:source.entryId}]) as Chat
        if (!chat) return null
        entry.chat = chat
        return chat
      }
      if (action === 'close') {
        if (entry) {
          if (prepareClose(manager, [entry], true).status === 'busy') throw new Error(t('canvas:attachedChat.closeBusy'))
          try {
            if (source && 'line' in source) entry.chat.quickOutcome = source
            await closeChat(manager, entry.chat.id, entry, event.sender)
          } finally {
            entry.closing = false
          }
        }
        return null
      }
      if (action === 'act' || action === 'openNew' || (action === 'open' && !entry)) {
        if (quitting) throw new Error(t('canvas:attachedChat.workspaceUnavailable'))
        const selection = action === 'act' && source && 'instruction' in source ? source : undefined
        const subject = subjectOf(workspaceId, panelId, selection ? undefined : source as QuickChatSource)
        const chat = joined
          ? await callServer(joined, 'chat', selection ? 'quickAct' : action === 'openNew' ? 'quickOpenNew' : 'quickOpen', [panelId, selection ?? subject]) as Chat
          : await startQuick(root, panelId, subject, selection)
        active.set(chat.id, { chat, workspaceId, root, windowId, joined: !!joined })
        return chat
      }
      // Only adopt on a real move. A remount must not replace a live stream.
      for (const e of entries) {
        if (e.windowId === windowId) continue
        const moved = e.windowId !== undefined
        e.windowId = windowId
        e.destinationWindowId = undefined
        if (!moved) continue
        const file = await manager.adoptAttachedChat(keyFor(e.chat), event.sender)
        if (file && await checkSessionReadable(file, { scopeId: workspaceId, ownerWindowId: windowId }).then(() => true, () => false)) {
          e.chat = { ...e.chat, sessionFile: file }
        }
      }
      return action === 'list' ? entries.map(e => e.chat) : entry?.chat ?? null
    })
  })
  onWindowClosed(windowId => {
    // The server app outliving its windows (a screen joined, or keep-running
    // mode) ends no chat with them (Always-On Server REQ-006 AC7).
    if (keepAppWithoutWindows()) return
    for (const [key, entry] of active) {
      if ((entry.destinationWindowId ?? entry.windowId) !== windowId) continue
      void operations.run(sourceKey(entry.workspaceId, entry.chat.attachedToPanelId!), async () => {
        if (active.get(key) === entry && (entry.destinationWindowId ?? entry.windowId) === windowId) {
          await closeChat(manager, key, entry, undefined, quitting)
        }
      }).catch(error => log.warn('[attached chat] window cleanup failed: %O', error))
    }
  })
}
