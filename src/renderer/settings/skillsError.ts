import { i18n, messageText, type MessageRef } from '../../shared/i18n'

export function skillsError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The text of a message main sent as a key, or `fallback` (main's English
 *  detail) when it sent none or this build does not know the key. */
export function refText(ref: MessageRef | undefined, fallback: string): string {
  return ref && typeof ref.key === 'string' && i18n.exists(ref.key) ? messageText(ref) : fallback
}

/** The error a refused skills request is thrown as: its message is what the
 *  screen shows; the English detail rides along. */
export function skillsFailure(reply: { error?: string; messageRef?: MessageRef }): Error {
  return Object.assign(new Error(refText(reply.messageRef, reply.error ?? '')), { detail: reply.error })
}
