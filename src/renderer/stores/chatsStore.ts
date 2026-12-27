// =============================================================================
// chatsStore — renderer-side authority for per-workspace Cate Agent chats.
//
// Holds main-agent session metadata keyed by project rootPath and mirrors every
// mutation to `.cooperate/chats.json` via IPC.
// =============================================================================

import { create } from 'zustand'
import { useSettingsStore } from './settingsStore'
import type { AppSettings, CateAgentModelRef, Chat, ChatView } from '../../shared/types'
import { generateId } from './canvas/helpers'
import { t } from '../../shared/i18n'
import { countStoreUpdates } from '../lib/perf/workCounts'

export function chatView(
  chat: Chat | undefined,
  settings: Pick<AppSettings, 'agentDetailsDefault' | 'agentTextWidth'>,
): ChatView {
  return chat?.view ?? { details: settings.agentDetailsDefault, width: settings.agentTextWidth }
}

export function chatDotColor(_chat: Chat): string {
  return 'var(--surface-5)'
}

/** A chat not shown in any Pi window. */
export function isSidebarChat(chat: Chat): boolean {
  return !chat.hostPanelId && !chat.attachedToPanelId && !chat.quick && !chat.archivedAt
}

/** A voice conversation the Voice view shows: one not dragged into a Pi
 * window. Typed chats are never in the Voice view; the left sidebar lists them. */
export function isVoiceChat(chat: Chat): boolean {
  return !!chat.voice && !chat.hostPanelId
}

export function isPanelChat(chat: Chat, panelId: string): boolean {
  return chat.hostPanelId === panelId
}

interface ChatsStoreState {
  recoveryRevision: Record<string, number>
  /** Chats per project rootPath, oldest first. */
  chatsByRoot: Record<string, Chat[]>
  /** Roots whose list has been loaded from disk at least once. */
  loadedRoots: Record<string, boolean>
  /** Roots whose last load failed, with how many loads in a row failed.
   *  A failed root is not loaded: the list is retried, never shown as empty. */
  loadFailures: Record<string, number>
}

interface ChatsStoreActions {
  notifyRecovery: (root: string) => void
  /** Load `.cooperate/chats.json` for a root once; re-calls are cheap no-ops unless forced. */
  loadChats: (rootPath: string, force?: boolean) => Promise<void>
  /** Read the current list for a root (already-loaded; [] otherwise). */
  getChats: (rootPath: string) => Chat[]
  /** Find one chat by id (undefined if absent). */
  getChat: (rootPath: string, id: string) => Chat | undefined
  /** Create a fresh empty Cate Agent chat in the sidebar (default) or one panel. */
  continueMissingChat: (root: string, id: string) => void
  createChat: (rootPath: string, title: string, hostPanelId?: string, worktreeId?: string, options?: Pick<Chat, 'workerManaged' | 'model' | 'voice' | 'titleIsDefault' | 'pendingActorName'>) => Chat
  /** Move one chat to an Agent panel, or to the sidebar when panelId is null. */
  moveChat: (rootPath: string, id: string, panelId: string | null) => void
  restoreChatHosts: (rootPath: string, chats: readonly Chat[]) => Promise<void>
  /** Return every chat owned by any of these closing panels to the sidebar. */
  releasePanelChats: (rootPath: string, panelIds: Iterable<string>) => void
  /** Set a chat's per-chat model override and persist. null clears
   *  it, falling the chat back to the global default. */
  setChatModel: (rootPath: string, id: string, model: CateAgentModelRef | null) => void
  /** Patch durable chat metadata (session file or title). */
  patchChat: (rootPath: string, id: string, patch: Partial<Omit<Chat, 'hostPanelId'>>) => void
  /** Patch several chats at once, saved once (pin order). */
  patchChats: (rootPath: string, changes: Record<string, Partial<Omit<Chat, 'hostPanelId'>>>) => void
  /** Remove a chat and persist. */
  removeChat: (rootPath: string, id: string) => void
  setAttachedChat: (rootPath: string, panelId: string, chat: Chat | null, chatId?: string) => void
}

export type ChatsStore = ChatsStoreState & ChatsStoreActions

/** Roots changed in this window before their list was read. Their changes are
 *  saved only once the list loads, merged into it (REQ-001 c5/c6): a list that
 *  was never read is not "no chats", and saving it would replace the file. */
const unsavedRoots = new Set<string>()

/** Persist a root's list to disk. Fire-and-forget; main does the atomic write.
 *  A root whose list hasn't loaded is never written: it loads first. */
function persist(rootPath: string, chats: Chat[], deletedQuick?: string): void {
  const store = useChatsStore.getState()
  if (!store.loadedRoots[rootPath]) {
    unsavedRoots.add(rootPath)
    void store.loadChats(rootPath).catch(() => { /* retried by useChatsLoad */ })
    return
  }
  const saved = chats.filter(chat => !chat.attachedToPanelId || chat.quick)
  const write = Promise.resolve(deletedQuick ? window.electronAPI.projectChatsSave(rootPath, saved, true, deletedQuick)
    : window.electronAPI.projectChatsSave(rootPath, saved, true))
    .catch(async error => {
      console.warn('Could not save the chat list', rootPath, error)
      const current = useChatsStore.getState()
      if (current.chatsByRoot[rootPath] === chats) await current.loadChats(rootPath, true)
    })
  trackWrite(rootPath, write)
}

/** Coalesce panel/sidebar mounts that request the same root concurrently. Besides
 * avoiding duplicate IPC, this prevents a late stale load from undoing a chat
 * ownership move performed after the first load resolves. */
const pendingLoads = new Map<string, Promise<void>>()
const writing = new Map<string, Set<Promise<void>>>()
function trackWrite(root: string, write: Promise<void>) {
  const pending = writing.get(root) ?? new Set()
  writing.set(root, pending)
  pending.add(write)
  void write.finally(() => {
    pending.delete(write)
    if (!pending.size && writing.get(root) === pending) writing.delete(root)
  })
}

/** The promise itself identifies this opening. Old reads cannot populate a new window. */
export function retireChatList(root: string): Promise<void> | undefined {
  if (!root) return
  // If a user creates a chat before the initial read, its write depends on
  // merging with that read. Preserve the local rows on failure for retry.
  const loading = pendingLoads.get(root)
  if (loading && unsavedRoots.has(root)) {
    return loading.then(() => {
      if (useChatsStore.getState().loadedRoots[root]) return retireChatList(root)
    })
  }
  const pending = writing.get(root)
  const drain = pending?.size ? Promise.all(pending).then(() => undefined) : undefined
  pendingLoads.delete(root)
  unsavedRoots.delete(root)
  useChatsStore.setState(state => {
    const { [root]: _list, ...chatsByRoot } = state.chatsByRoot
    const { [root]: _loaded, ...loadedRoots } = state.loadedRoots
    const { [root]: _failure, ...loadFailures } = state.loadFailures
    return { chatsByRoot, loadedRoots, loadFailures }
  })
  return drain
}
let placeAgentTab: (rootPath: string, panelId: string) => string | undefined = () => undefined

/** Once per window: a chat list a joined screen changed (this app serves its
 *  folder) is read again, so a chat started there is listed here (Always-On
 *  Server REQ-006 AC4). Only lists this window has read are read again. */
export function followChatListChanges(): () => void {
  return window.electronAPI.onProjectChatsChanged(rootPath => {
    if (useChatsStore.getState().loadedRoots[rootPath]) void useChatsStore.getState().loadChats(rootPath, true)
  })
}

/** The window layout owns placement. The chat store only decides when it is needed. */
export function setAgentTabPlacement(place: typeof placeAgentTab): void {
  placeAgentTab = place
}

/** Immutably replace one chat in a root's list, stamping updatedAt. */
function withChat(list: Chat[], id: string, fn: (chat: Chat) => Chat): Chat[] {
  return list.map((c) => (c.id === id ? { ...fn(c), updatedAt: Date.now() } : c))
}

export const useChatsStore = create<ChatsStore>((set, get) => ({
  recoveryRevision: {},
  notifyRecovery(root) {
    set(state => ({ recoveryRevision: { ...state.recoveryRevision, [root]: (state.recoveryRevision[root] ?? 0) + 1 } }))
  },
  chatsByRoot: {},
  loadedRoots: {},
  loadFailures: {},

  async loadChats(rootPath, force = false) {
    if (!rootPath) return
    if (!force && get().loadedRoots[rootPath]) return
    const pending = pendingLoads.get(rootPath)
    if (pending) return pending
    const load = window.electronAPI.projectChatsLoad(rootPath).then((chats) => {
      if (pendingLoads.get(rootPath) !== load) return
      // Chats made here before the list was read join the list read; nothing
      // made here is lost, and nothing read is replaced.
      const unsaved = unsavedRoots.has(rootPath)
      unsavedRoots.delete(rootPath)
      set((s) => {
        const { [rootPath]: _cleared, ...failures } = s.loadFailures
        const local = s.chatsByRoot[rootPath] ?? []
        const read = new Set(chats.map(chat => chat.id))
        const madeHere = unsaved ? local.filter(chat => !chat.attachedToPanelId && !read.has(chat.id)) : []
        return {
          chatsByRoot: { ...s.chatsByRoot, [rootPath]: [...chats.filter(c => !local.some(l => l.attachedToPanelId && l.id === c.id)), ...madeHere, ...local.filter(chat => chat.attachedToPanelId)] },
          loadedRoots: { ...s.loadedRoots, [rootPath]: true },
          loadFailures: failures,
        }
      })
      if (unsaved) persist(rootPath, get().chatsByRoot[rootPath] ?? [])
    }, (error) => {
      if (pendingLoads.get(rootPath) !== load) return
      console.warn('Could not load the chat list', rootPath, error)
      set((s) => ({ loadFailures: { ...s.loadFailures, [rootPath]: (s.loadFailures[rootPath] ?? 0) + 1 } }))
    })
    pendingLoads.set(rootPath, load)
    try {
      await load
    } finally {
      if (pendingLoads.get(rootPath) === load) pendingLoads.delete(rootPath)
    }
  },

  getChats(rootPath) {
    return get().chatsByRoot[rootPath] ?? []
  },

  getChat(rootPath, id) {
    return (get().chatsByRoot[rootPath] ?? []).find((c) => c.id === id)
  },

  continueMissingChat(root, id) {
    const state = get()
    const original = state.getChat(root, id)
    if (!state.loadedRoots[root] || !original?.sessionFile || !original.hostPanelId || original.workerManaged || original.archivedAt) return
    const now = Date.now()
    const next: Chat = {
      id: generateId(), title: t('agent:chat.notices.continuation', { title: original.title }),
      continuedFromChatId: id, createdAt: now, updatedAt: now, lastMessageAt: now,
      private: original.private, view: original.view, model: original.model, hostPanelId: original.hostPanelId,
    }
    const rows = state.getChats(root).map(chat => chat === original
      ? { ...chat, hostPanelId: undefined, splitFromPanelId: undefined } : chat)
    rows.push(next)
    set({ chatsByRoot: { ...state.chatsByRoot, [root]: rows } })
    persist(root, rows)
  },

  createChat(rootPath, title, hostPanelId, worktreeId, options) {
    const occupied = hostPanelId && get().getChats(rootPath).find(chat => chat.hostPanelId === hostPanelId)
    if (occupied) {
      hostPanelId = placeAgentTab(rootPath, hostPanelId!)
      if (!hostPanelId) return occupied
    }
    const now = Date.now()
    const settings = useSettingsStore.getState()
    const chat: Chat = {
      view: chatView(undefined, settings),
      ...(settings.agentTimeline && !options?.workerManaged && !options?.voice ? { timeline: true } : {}),
      id: generateId(),
      title: title.slice(0, 80) || t('context:defaults.chatTitle'),
      createdAt: now,
      updatedAt: now,
      lastMessageAt: now,
      ...options,
      ...(hostPanelId ? { hostPanelId } : {}),
      ...(worktreeId ? { worktreeId } : {}),
    }
    const next = [...(get().chatsByRoot[rootPath] ?? []), chat]
    // The root stays "not loaded" until its list is read: persist loads first.
    set((s) => ({ chatsByRoot: { ...s.chatsByRoot, [rootPath]: next } }))
    persist(rootPath, next)
    return chat
  },

  moveChat(rootPath, id, panelId) {
    const current = get().chatsByRoot[rootPath]
    if (!current) return
    const target = current.find((chat) => chat.id === id)
    if (!target || target.attachedToPanelId || (target.hostPanelId ?? null) === panelId) return
    if (panelId && current.some(chat => chat.hostPanelId === panelId)) {
      const sibling = placeAgentTab(rootPath, panelId)
      if (!sibling) return
      panelId = sibling
    }
    const next = withChat(current, id, (chat) => ({
      ...chat,
      hostPanelId: panelId ?? undefined,
      splitFromPanelId: undefined,
    }))
    set((s) => ({ chatsByRoot: { ...s.chatsByRoot, [rootPath]: next } }))
    persist(rootPath, next)
  },

  async restoreChatHosts(rootPath, chats) {
    // Built from a list that was never read: saving it would replace the file.
    if (!get().loadedRoots[rootPath]) return
    const migrated = [...chats]
    // Detached windows read their own chat store from disk when they open.
    // A failed write leaves the existing layout and chat hosts intact.
    await window.electronAPI.projectChatsSave(rootPath, migrated.filter(chat => !chat.attachedToPanelId), true)
    set(state => ({ chatsByRoot: { ...state.chatsByRoot, [rootPath]: migrated } }))
  },

  releasePanelChats(rootPath, panelIds) {
    const current = get().chatsByRoot[rootPath]
    if (!current) return
    const closing = new Set(panelIds)
    if (!current.some((chat) => chat.hostPanelId && closing.has(chat.hostPanelId))) return
    const now = Date.now()
    const next = current.map((chat) => (
      chat.hostPanelId && closing.has(chat.hostPanelId)
        ? { ...chat, hostPanelId: undefined, splitFromPanelId: undefined, updatedAt: now }
        : chat
    ))
    set((s) => ({ chatsByRoot: { ...s.chatsByRoot, [rootPath]: next } }))
    persist(rootPath, next)
  },

  setChatModel(rootPath, id, model) {
    const current = get().chatsByRoot[rootPath]
    if (!current) return
    const next = withChat(current, id, (c) => ({ ...c, model: model ?? undefined }))
    set((s) => ({ chatsByRoot: { ...s.chatsByRoot, [rootPath]: next } }))
    if (!current.find(chat => chat.id === id)?.attachedToPanelId) persist(rootPath, next)
  },

  patchChat(rootPath, id, patch) {
    const current = get().chatsByRoot[rootPath]
    if (!current) return
    // Setting a title ends the placeholder: the marker never outlives it.
    const titled = patch.title !== undefined && patch.titleIsDefault === undefined
    const next = withChat(current, id, (chat) => ({ ...chat, ...patch, ...(titled && chat.titleIsDefault ? { titleIsDefault: false } : {}), id: chat.id }))
    set((s) => ({ chatsByRoot: { ...s.chatsByRoot, [rootPath]: next } }))
    if (!current.find(chat => chat.id === id)?.attachedToPanelId) persist(rootPath, next)
  },

  patchChats(rootPath, changes) {
    const current = get().chatsByRoot[rootPath]
    if (!current || !current.some(chat => changes[chat.id])) return
    const now = Date.now()
    const next = current.map(chat => changes[chat.id] ? { ...chat, ...changes[chat.id], id: chat.id, updatedAt: now } : chat)
    set((s) => ({ chatsByRoot: { ...s.chatsByRoot, [rootPath]: next } }))
    if (current.some(chat => changes[chat.id] && !chat.attachedToPanelId)) persist(rootPath, next)
  },

  removeChat(rootPath, id) {
    const current = get().chatsByRoot[rootPath]
    if (!current) return
    const next = current.filter((c) => c.id !== id)
    set((s) => ({ chatsByRoot: { ...s.chatsByRoot, [rootPath]: next } }))
    persist(rootPath, next, current.find(c => c.id === id)?.quick ? id : undefined)
  },

  setAttachedChat(rootPath, panelId, chat, chatId) {
    set(state => {
      const current = state.chatsByRoot[rootPath] ?? []
      if (chat && current.some(c => c.id === chat.id && c.attachedToPanelId === panelId)) return state
      const next = current.filter(c => chat ? c.id !== chat.id : c.attachedToPanelId !== panelId || (chatId && c.id !== chatId))
      if (chat) next.push(chat)
      return { chatsByRoot: { ...state.chatsByRoot, [rootPath]: next } }
    })
  },
}))

/** Stop a chat's agent process and keep everything needed to resume it.
 * Workers have their own lifetimes and are not ended here. */
function endChatSession(rootPath: string, chat: Chat): void {
  const end = async () => {
    const key = `cate-direct:${chat.id}`
    if (!chat.sessionFile) {
      // A first turn can finish before the normal session-state poll.
      // Save Pi's learned file before disposal makes it unavailable.
      try {
        const state = await window.electronAPI.agentGetState?.(key)
        if (state?.sessionFile) useChatsStore.getState().patchChat(rootPath, chat.id, { sessionFile: state.sessionFile })
      } catch { /* A chat that never started has no session to save. */ }
    }
    await window.electronAPI.agentDispose?.(key)
  }
  void end().catch(error => {
    console.error('Could not end the closed agent session', error)
  })
}

/** Close one chat's view (a tab's ×). The chat stays listed and can be
 * reopened from its saved session. */
export function closeChatView(rootPath: string, chatId: string): void {
  const chat = useChatsStore.getState().getChat(rootPath, chatId)
  if (!chat) return
  if (!chat.workerManaged) endChatSession(rootPath, chat)
  if (chat.hostPanelId) useChatsStore.getState().moveChat(rootPath, chatId, null)
}

/** Close lifecycle adapter. A mounted Agent panel already has chats loaded, but
 * cold/restored panels can be closed before mounting; load in that case so their
 * chats are not left pinned to a panel id that no longer exists. */
export function releasePanelChatsToSidebar(rootPath: string, panelIds: Iterable<string>): void {
  if (!rootPath) return
  const ids = [...panelIds]
  if (ids.length === 0) return
  const store = useChatsStore.getState()
  const release = () => {
    const current = useChatsStore.getState()
    // A regular native session belongs to the closed panel. Workers have
    // independent lifetimes and transfers never enter this close-only adapter.
    for (const chat of current.getChats(rootPath)) {
      if (!chat.workerManaged && chat.hostPanelId && ids.includes(chat.hostPanelId)) endChatSession(rootPath, chat)
    }
    current.releasePanelChats(rootPath, ids)
  }
  if (store.loadedRoots[rootPath]) {
    release()
    return
  }
  void store.loadChats(rootPath)
    .then(() => { if (useChatsStore.getState().loadedRoots[rootPath]) release() })
    .catch(() => {
      // Closing the panel must still succeed if its workspace is unavailable.
    })
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('chats', useChatsStore)
