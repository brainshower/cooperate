// =============================================================================
// First-party messages on a thrown error.
//
// A rejected `ipcRenderer.invoke` carries only the error's message string, so a
// resource key cannot ride beside it. An error that holds a `MessageRef` keeps
// English as its message (for logs, the CLI and agents); the IPC handler that
// lets it out to a window appends the ref as a tag, and the renderer swaps the
// English for the display text where it shows the error.
//
// Where a handler returns a result object instead of throwing, put a
// `messageRef` field beside the text; no tag is needed.
// =============================================================================

import { englishText, i18n, messageText, type MessageRef } from './index'

const TAG_OPEN = ' ⟪msg:'
const TAG_CLOSE = '⟫'
const TAG = /\s?⟪msg:([^⟫]*)⟫/

/** An error whose message is a resource. `message` is the English wording;
 *  `ref` is what the screen shows; `code` is a stable id for control flow. */
export class MessageError extends Error {
  readonly ref: MessageRef
  readonly code?: string
  constructor(ref: MessageRef, code?: string, cause?: unknown) {
    super(englishText(ref), { cause })
    this.ref = ref
    if (code !== undefined) this.code = code
  }
}

/** The ref on a thrown value, if it carries one. */
export function refOf(error: unknown): MessageRef | undefined {
  const ref = (error as { ref?: unknown } | null | undefined)?.ref
  return ref && typeof ref === 'object' && typeof (ref as MessageRef).key === 'string' ? (ref as MessageRef) : undefined
}

/** Main process, at an IPC handler whose rejection a window shows: an error
 *  that carries a ref leaves with the ref encoded after its English message.
 *  Use only on channels whose renderer callers show the error through
 *  `shownText` (or `errorMessage`, which calls it). */
export function tagErrors<A extends unknown[], R>(handler: (...args: A) => R | Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    try {
      return await handler(...args)
    } catch (error) {
      const ref = refOf(error)
      if (ref && error instanceof Error && !TAG.test(error.message)) {
        error.message += `${TAG_OPEN}${encodeURIComponent(JSON.stringify(ref))}${TAG_CLOSE}`
      }
      throw error
    }
  }
}

function parseTag(text: string): { ref?: MessageRef; index: number; length: number } | undefined {
  const match = TAG.exec(text)
  if (!match) return undefined
  try {
    const ref = JSON.parse(decodeURIComponent(match[1])) as MessageRef
    if (typeof ref?.key === 'string' && i18n.exists(ref.key)) return { ref, index: match.index, length: match[0].length }
  } catch { /* not ours: drop the tag, keep the text */ }
  return { index: match.index, length: match[0].length }
}

/** The ref tagged onto error text that crossed IPC as a rejection, if any. */
export function taggedRef(text: string): MessageRef | undefined {
  return parseTag(text)?.ref
}

/** Renderer: error text as it arrived (IPC wrapper and all) with a tagged
 *  English message replaced by its display text. Text without a tag is
 *  returned unchanged. */
export function shownText(text: string): string {
  const tag = parseTag(text)
  if (!tag) return text
  const before = text.slice(0, tag.index)
  const after = text.slice(tag.index + tag.length)
  if (!tag.ref) return before + after
  const english = englishText(tag.ref)
  const head = before.endsWith(english) ? before.slice(0, before.length - english.length) : before
  return head + messageText(tag.ref) + after
}

/** The English text with any tag removed: the technical detail. */
export function untaggedText(text: string): string {
  const tag = parseTag(text)
  return tag ? text.slice(0, tag.index) + text.slice(tag.index + tag.length) : text
}

/** Renderer: a caught rejection as it is logged. The same error without the
 *  tag, so a log line reads as it did before the channel was tagged. */
export function untaggedError(error: unknown): unknown {
  if (typeof error === 'string') return untaggedText(error)
  if (!(error instanceof Error)) return error
  const message = untaggedText(error.message)
  if (message === error.message) return error
  const plain = new Error(message)
  plain.name = error.name
  plain.stack = error.stack?.replace(error.message, message)
  return plain
}
