import type { Chat, VoiceChatRecord } from './types'

/** A chat with a voice record is a voice conversation; any other is a typed chat (§7.5). */
export function isVoiceChat(chat: Chat | undefined | null): chat is Chat & { voice: VoiceChatRecord } {
  return !!chat?.voice
}

/** The record once a new turn has started: the interrupted marker is cleared
 *  (REQ-031 c2) and the conversation counts as active now. */
export function voiceTurnStarted(voice: VoiceChatRecord, at: number): VoiceChatRecord {
  const { interrupted: _cleared, ...rest } = voice
  return { ...rest, lastActiveAt: at }
}
