// The "Cate quit before this finished" marker (Voice Interface REQ-031 c2).
//
// A voice conversation that was working when Cate quit comes back as Failed.
// The marker is written at quit for every working voice chat, and derived at
// start-up for a chat whose last persisted turn has no settle record, which
// covers a crash. The renderer clears it when the next turn starts.
import type { Chat } from '../../shared/types'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { stripContextBlocks } from '../../shared/contextCapture'
import { agentMessageText } from '../../shared/agentMessages'

export interface WorkingVoiceChat { rootPath: string; chatId: string; lastUserMessage: string }

export function markInterrupted(chats: Chat[], working: readonly Pick<WorkingVoiceChat, 'chatId' | 'lastUserMessage'>[], at: number): Chat[] {
  return chats.map((chat) => {
    const turn = working.find(candidate => candidate.chatId === chat.id)
    if (!turn || !chat.voice) return chat
    return { ...chat, voice: { ...chat.voice, interrupted: { at, lastUserMessage: turn.lastUserMessage } } }
  })
}

/** Applies a change to a root's chats through the chats store's write queue. */
export type QuitChatsMarker = (rootPath: string, mark: (chats: Chat[]) => Chat[]) => Promise<void>

/** The quit path. It runs while the sessions are still alive, and the quit
 *  waits for it. The marker goes through the chats write queue, so a save
 *  queued before it, or arriving during the quit, cannot overwrite it (GAP-036).
 *  Local workspaces only; a remote one is covered by the start-up derivation. */
export async function markInterruptedAtQuit(working: readonly WorkingVoiceChat[], markChats: QuitChatsMarker, at = Date.now()): Promise<void> {
  const roots = [...new Set(working.map(turn => turn.rootPath))].filter(root => root && isLocalLocator(root))
  await Promise.all(roots.map(root => markChats(root, chats => markInterrupted(chats, working.filter(turn => turn.rootPath === root), at))
    .catch(() => { /* No chats file, or an unreadable one: start-up derives the marker. */ })))
}

/** The last turn of a Pi session file, when nothing records that it settled:
 *  the prompt is there and the final message is not an assistant message that
 *  ended the turn. */
export function unsettledTurn(sessionText: string): { at: number; lastUserMessage: string } | null {
  let prompt: { at: number; lastUserMessage: string } | null = null
  let settled = true
  for (const line of sessionText.split('\n')) {
    if (!line) continue
    let entry: { type?: unknown; timestamp?: unknown; message?: { role?: unknown; stopReason?: unknown; content?: unknown } }
    try { entry = JSON.parse(line) } catch { continue }
    if (entry?.type !== 'message' || !entry.message) continue
    const { role, stopReason, content } = entry.message
    if (role === 'user') {
      const text = typeof content === 'string' ? content : agentMessageText(entry.message)
      const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
      prompt = { at: Number.isFinite(at) ? at : 0, lastUserMessage: text }
      settled = false
    } else if (role === 'assistant') {
      settled = stopReason !== 'toolUse'
    } else {
      settled = false
    }
  }
  return prompt && !settled ? prompt : null
}

/** A line of a saved chat that is a prompt: what a turn's state can be told from, onwards. */
export function isPromptLine(line: string): boolean {
  try {
    const entry = JSON.parse(line) as { type?: unknown; message?: { role?: unknown } }
    return entry?.type === 'message' && entry.message?.role === 'user'
  } catch { return false }
}

/** Start-up derivation, one chat at a time. A chat with a live session is working, not interrupted.
 *  `readSession` needs only give the chat from its last prompt on. */
export async function deriveInterrupted(chats: Chat[], deps: {
  isLive(chatId: string): boolean
  readSession(sessionFile: string): Promise<string>
}): Promise<Chat[]> {
  const derived: Chat[] = []
  for (const chat of chats) derived.push(await derive(chat))
  return derived
  async function derive(chat: Chat): Promise<Chat> {
    if (!chat.voice || chat.voice.interrupted || !chat.sessionFile || deps.isLive(chat.id)) return chat
    try {
      const turn = unsettledTurn(await deps.readSession(chat.sessionFile))
      return turn ? { ...chat, voice: { ...chat.voice, interrupted: turn } } : chat
    } catch { return chat }
  }
}

/** The words of a prompt, without its context blocks. */
export function promptWords(text: string): string {
  return stripContextBlocks(text).trim()
}
