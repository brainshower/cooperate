// Background events (REQ-038, REQ-040 c2): a conversation finishing, failing
// or needing the user is heard and seen in place. Each transition plays its
// tone once, only in the workspace the user is in, and nothing here changes
// what the view shows: this module has no way to watch a conversation.
import type { VoiceSound } from '../../../shared/voice'

export type BackgroundEvent = 'finished' | 'failed' | 'needs-you'

export interface Transition {
  wsId: string
  chatId: string
  event: BackgroundEvent
  /** What makes this transition this one and no other: the settle it came
   *  from, or the question's id. Two signals for one transition share it. */
  key: string
}

/** The tone of each event (Requirements §7.11). */
export function toneOf(event: BackgroundEvent): VoiceSound {
  return event
}

/** How many transitions are remembered per conversation. */
const REMEMBERED = 64

export interface Announcer {
  /** Play the transition's tone, once. Returns whether it played. */
  announce(transition: Transition): boolean
  forget(chatId?: string): void
}

export function createAnnouncer(options: { play(sound: VoiceSound): void; currentWorkspace(): string | null | undefined }): Announcer {
  const heard = new Map<string, string[]>()
  return {
    announce(transition) {
      const keys = heard.get(transition.chatId) ?? []
      if (keys.includes(transition.key)) return false
      // Remembered either way: a transition in another workspace is not
      // played late when the user comes back to it.
      keys.push(transition.key)
      if (keys.length > REMEMBERED) keys.shift()
      heard.set(transition.chatId, keys)
      // REQ-040 c2: another workspace's events play no tone.
      if (transition.wsId !== options.currentWorkspace()) return false
      options.play(toneOf(transition.event))
      return true
    },
    forget(chatId) {
      if (chatId === undefined) heard.clear()
      else heard.delete(chatId)
    },
  }
}

/** The ids in `next` that were not in `previous`. */
export function arrivals(previous: readonly string[], next: readonly string[]): string[] {
  return next.filter(id => !previous.includes(id))
}
