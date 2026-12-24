import { englishText, type MessageRef, englishT } from '../../shared/i18n'
import { tagErrors } from '../../shared/i18n/messageError'
import type { BoardFailure } from '../../shared/boards'
import { BRAND } from '../../shared/brand'

/** A refused board or map operation. `message` is always English: it goes to
 *  the CLI, agents and logs. A message the human can reach from the board or
 *  map UI is given as a resource reference instead of text, so the one copy of
 *  its wording lives in the `boards` resources; `message` is then that
 *  resource's English and `ref` lets the renderer show it in the display
 *  language. */
export class BoardError extends Error {
  readonly ref?: MessageRef
  constructor(readonly code: string, message: string | MessageRef) {
    super(typeof message === 'string' ? message : englishText(message))
    this.name = 'BoardError'
    if (typeof message !== 'string') this.ref = message
  }
}
export function badArgs(message: string | MessageRef): never { throw new BoardError('bad-args', message) }

export function privateAccessError(kind: 'board' | 'map', resource: { id: string; name: string }): BoardError {
  const label = kind === 'board' ? 'Board' : 'Map'
  return new BoardError('not-participant', englishT('main:workItemAccess.privateItem', { kind: String(label), name: String(JSON.stringify(resource.name)), id: String(resource.id), command: String(kind), cli: String(BRAND.pinned.cliCommand), kindName: String(kind) }))
}

/** The ordering key space between two neighbours is used up. Maps report it
 *  with their own wording, so it is told apart by class, not by its text. */
export class OrderingExhaustedError extends BoardError {
  constructor() { super('bad-args', { key: 'boards:errors.ordering.exhausted' }); this.name = 'BoardError' }
}

/** The failure result of a refused operation. `forDisplay` adds the message
 *  reference; only the human's IPC path asks for it, so what the CLI and
 *  agents receive is unchanged. */
/** Wraps an IPC handler whose rejection a window shows, so a refusal that
 *  carries a message reference reaches the renderer tagged with it. The tag is
 *  put on a copy: a failed workspace load is one error object shared with any
 *  CLI or agent call waiting on the same load, and theirs must stay plain
 *  English. `asked` limits tagging to requests that say they show the error
 *  through `shownText`. */
export function shownInWindow<A extends unknown[], R>(handler: (...args: A) => R | Promise<R>, asked: (...args: A) => boolean = () => true): (...args: A) => Promise<R> {
  const tagged = tagErrors(async (...args: A) => {
    try { return await handler(...args) }
    catch (error) { throw error instanceof BoardError && error.ref ? new BoardError(error.code, error.ref) : error }
  })
  return async (...args: A) => asked(...args) ? tagged(...args) : handler(...args)
}

export function failureOf(error: { code: string; message: string; ref?: MessageRef }, forDisplay = false): BoardFailure {
  return { ok: false, code: error.code, message: error.message, ...(forDisplay && error.ref ? { messageRef: error.ref } : {}) }
}
