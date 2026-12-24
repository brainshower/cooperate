// =============================================================================
// The creator chat (REQ-024): the chat that made an artifact stays its chat,
// for Open its chat, Ask the agent to fix and Send. One place finds it, reopens
// it when its window was closed, or replaces it when it was deleted, and then
// delivers a user message, so every caller follows the same rules and none of
// them ever does nothing silently.
// =============================================================================

import type { Chat } from '../../shared/types'
import { nativeActorId } from '../../shared/nativeActorId'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { openChat } from '../lib/agent/openChat'
import { resolvePanelLocation } from '../lib/workspace/panelReveal'
import { placementBesideOrigin } from '../lib/workspace/besideOrigin'
import { useCodingStore, forgetOwnSend } from '../../agent/renderer/codingStore'
import { codingClient } from '../../agent/renderer/codingClient'
import { directAgentKey, ensureDirectChatSession, promptDirectChat } from '../../agent/renderer/directChatSession'
import { findArtifactPanel } from './openArtifact'

export interface CreatorChatTarget {
  workspaceId: string
  artifactId: string
  label: string
  /** Actor id of the creator chat, or null when there never was one. */
  creatorChat: string | null
}

/** How long a reopened chat's window gets to start its own session (in the
 *  chat's own folder) before the message starts one itself. */
export const CHAT_START_WAIT_MS = 2000

const rootOf = (workspaceId: string) => useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? ''

async function loadedChats(rootPath: string): Promise<Chat[]> {
  if (!useChatsStore.getState().loadedRoots[rootPath]) await useChatsStore.getState().loadChats(rootPath)
  return useChatsStore.getState().getChats(rootPath)
}

/** The creator chat among the chats already loaded, or undefined when it was
 *  deleted (or there never was one). For menus, which build without waiting. */
export function creatorChatOf(workspaceId: string, creatorChat: string | null): Chat | undefined {
  if (!creatorChat) return undefined
  return useChatsStore.getState().getChats(rootOf(workspaceId)).find(chat => nativeActorId(workspaceId, chat) === creatorChat)
}

/** Whether a window shows this chat, in this app window or another. */
function hasWindow(workspaceId: string, chat: Chat): boolean {
  const panelId = chat.hostPanelId
  if (!panelId) return false
  return !!resolvePanelLocation(workspaceId, panelId)
    || useWindowPanelStore.getState().panels.some(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)
}

/** A closed chat reopens beside the artifact's viewer when one is open,
 *  otherwise where chats usually open (the canvas in view, or a tab). */
function reopen(target: CreatorChatTarget, rootPath: string, chat: Chat): Promise<string | null> {
  const viewer = findArtifactPanel(target.workspaceId, target.artifactId)
  const placement = viewer && resolvePanelLocation(target.workspaceId, viewer) ? placementBesideOrigin(target.workspaceId, viewer, 'cateAgent') : undefined
  return openChat(target.workspaceId, rootPath, chat.id, placement ? { placement } : {})
}

/** Open its chat: bring the creator chat's window forward, reopening it when
 *  it was closed. False when the chat no longer exists. */
export async function openCreatorChat(target: CreatorChatTarget): Promise<boolean> {
  const rootPath = rootOf(target.workspaceId)
  if (!rootPath || !target.creatorChat) return false
  try {
    const chat = (await loadedChats(rootPath)).find(candidate => nativeActorId(target.workspaceId, candidate) === target.creatorChat)
    return !!chat && !!await reopen(target, rootPath, chat)
  } catch { return false }
}

function waitForSessionStart(agentKey: string): Promise<void> {
  const started = () => { const panel = useCodingStore.getState().panels[agentKey]; return !!panel && (panel.sessionReady || panel.sessionStarting) }
  if (started()) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); off(); resolve() }
    const timer = setTimeout(done, CHAT_START_WAIT_MS)
    const off = useCodingStore.subscribe(() => { if (started()) done() })
  })
}

/** The creator chat with a window showing it: an open chat as it is, a closed
 *  one reopened, a deleted one (or none) replaced by a new chat about the
 *  artifact, which becomes its creator chat. Null when that cannot be done. */
/** One new chat per artifact at a time: a Send and Ask the agent to fix
 *  pressed together, or two viewers of the artifact, share it. */
const adopting = new Map<string, Promise<Chat | null>>()

/** A new chat about the artifact, which becomes its creator chat. Main keeps
 *  a creator chat that still exists (another window may have just made one);
 *  then the chat made here is dropped and that one used. Null when the
 *  artifact is gone. */
function adoptNewChat(target: CreatorChatTarget, rootPath: string): Promise<Chat | null> {
  const key = `${target.workspaceId}:${target.artifactId}`
  const running = adopting.get(key)
  if (running) return running
  const adopt = (async (): Promise<Chat | null> => {
    const { workspaceId } = target
    const chat = useChatsStore.getState().createChat(rootPath, target.label)
    const actorId = nativeActorId(workspaceId, chat)
    const adopted = await window.electronAPI.artifactSetCreatorChat({ workspaceId, artifactId: target.artifactId, actorId })
    // The artifact is gone: no chat is left behind for it.
    if (!adopted.ok) { useChatsStore.getState().removeChat(rootPath, chat.id); return null }
    if (adopted.creatorChat === actorId) return chat
    useChatsStore.getState().removeChat(rootPath, chat.id)
    const kept = (candidate: Chat) => nativeActorId(workspaceId, candidate) === adopted.creatorChat
    // Made in another window, perhaps after this one read its chats: read them again once.
    return (await loadedChats(rootPath)).find(kept)
      ?? (await useChatsStore.getState().loadChats(rootPath).then(() => useChatsStore.getState().getChats(rootPath)).catch(() => [] as Chat[])).find(kept) ?? null
  })().finally(() => { if (adopting.get(key) === adopt) adopting.delete(key) })
  adopting.set(key, adopt)
  return adopt
}

async function settledCreatorChat(target: CreatorChatTarget, rootPath: string): Promise<{ chat: Chat; agentKey: string } | null> {
  const { workspaceId } = target
  let chat = target.creatorChat ? (await loadedChats(rootPath)).find(candidate => nativeActorId(workspaceId, candidate) === target.creatorChat) : undefined
  let reopened = false
  if (!chat) {
    chat = await adoptNewChat(target, rootPath) ?? undefined
    if (!chat) return null
  }
  if (!hasWindow(workspaceId, chat)) {
    if (!await reopen(target, rootPath, chat)) return null
    reopened = true
  }
  const agentKey = directAgentKey(chat.id)
  // The reopened window starts the chat's session where the chat works (its
  // worktree); what follows then joins that start instead of racing it.
  if (reopened) await waitForSessionStart(agentKey)
  return { chat, agentKey }
}

/** Delivers `text` to the creator chat as the user's message. An open chat
 *  just receives it; a closed one is reopened first; a deleted one (or none)
 *  is replaced by a new chat about the artifact, which becomes its creator
 *  chat. Resolves true only once the message was really sent. */
export async function deliverToCreatorChat(target: CreatorChatTarget, text: string): Promise<boolean> {
  const { workspaceId } = target
  const rootPath = rootOf(workspaceId)
  if (!rootPath) return false
  try {
    const settled = await settledCreatorChat(target, rootPath)
    if (!settled) return false
    const { chat, agentKey } = settled
    const panel = useCodingStore.getState().panels[agentKey]
    if (panel?.sessionReady) {
      // A live session takes the message as a typed one: it steers a turn in progress.
      const steering = panel.running ?? false
      const messageId = useCodingStore.getState().appendUser(agentKey, text, steering ? 'sending' : undefined)
      try {
        if (steering) await codingClient.steer(agentKey, text, undefined, messageId)
        else await codingClient.prompt(agentKey, text)
        return true
      } catch {
        forgetOwnSend(agentKey)
        if (steering) useCodingStore.getState().setUserDelivery(agentKey, messageId, 'failed')
        return false
      }
    }
    return await promptDirectChat(useChatsStore.getState().getChat(rootPath, chat.id) ?? chat, workspaceId, rootPath, text)
  } catch { return false }
}

/** Send (REQ-029.6): a release brief is not the user's message, so the main
 *  process delivers it, as it does for boards and maps. It can only reach a
 *  chat whose session is running; this makes that so, under the same rules
 *  as above (reopened when closed, replaced when deleted). Resolves the
 *  chat's actor id, or null when the chat could not be opened and started. */
export async function readyCreatorChat(target: CreatorChatTarget): Promise<string | null> {
  const { workspaceId } = target
  const rootPath = rootOf(workspaceId)
  if (!rootPath) return null
  try {
    const settled = await settledCreatorChat(target, rootPath)
    if (!settled) return null
    const { chat, agentKey } = settled
    if (!useCodingStore.getState().panels[agentKey]?.sessionReady
      && !await ensureDirectChatSession(useChatsStore.getState().getChat(rootPath, chat.id) ?? chat, workspaceId, rootPath, rootPath)) return null
    return nativeActorId(workspaceId, chat)
  } catch { return null }
}
