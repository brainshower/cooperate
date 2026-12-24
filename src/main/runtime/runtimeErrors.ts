// =============================================================================
// Coded runtime errors, and the form they take on the daemon wire.
//
// Electron-free: the daemon bundle imports this too. A first-party failure is a
// `MessageError` (English message for logs, the CLI and agents; a resource ref
// for the screen; a stable `code` for control flow). The main↔daemon RPC
// carries a failure as one string, so a daemon-side error with a ref or code
// leaves with metadata appended after a separator, and the RPC client rebuilds
// the error on the main side.
// =============================================================================

import { i18n, type MessageRef } from '../../shared/i18n'
import { MessageError, refOf } from '../../shared/i18n/messageError'

export const RUNTIME_NOT_REGISTERED = 'runtime-not-registered'
export const RUNTIME_DISPOSED = 'runtime-disposed'
export const ACCESS_DENIED = 'access-denied'

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null | undefined)?.code
}

/** `runtimes.resolve(id)` found nothing for the id. */
export function runtimeNotRegistered(id: string): MessageError {
  return new MessageError({ key: 'workspace:runtime.errors.notRegistered', params: { id } }, RUNTIME_NOT_REGISTERED)
}
export function isRuntimeNotRegistered(error: unknown): boolean {
  return codeOf(error) === RUNTIME_NOT_REGISTERED
}

/** A connection was torn down on purpose while a request was in flight. */
export function runtimeDisposed(): MessageError {
  return new MessageError({ key: 'workspace:runtime.errors.disposed' }, RUNTIME_DISPOSED)
}
export function isRuntimeDisposed(error: unknown): boolean {
  return codeOf(error) === RUNTIME_DISPOSED
}

/** A path refused by the allowed-roots check. */
export class AccessDeniedError extends MessageError {
  constructor(ref: MessageRef) {
    super(ref, ACCESS_DENIED)
  }
}
export function isAccessDenied(error: unknown): boolean {
  return codeOf(error) === ACCESS_DENIED
}

/** The message and, when it is a first-party one, its ref. */
export function describeError(error: unknown): { message: string; ref?: MessageRef } {
  const ref = refOf(error)
  return { message: error instanceof Error ? error.message : String(error), ...(ref ? { ref } : {}) }
}

// U+001F (unit separator) cannot occur in a resource value or a path.
const WIRE_MARK = '\u001fcate-error:'

/** Daemon side: preserve error metadata in the one-string RPC error. */
export function toWireError<T>(error: T): T {
  const ref = refOf(error)
  const code = codeOf(error)
  if ((ref || typeof code === 'string') && error instanceof Error && !error.message.includes(WIRE_MARK)) {
    error.message += WIRE_MARK + JSON.stringify({ ...(ref ? { ref } : {}), ...(typeof code === 'string' ? { code } : {}) })
  }
  return error
}

/** Main side: the error for an RPC failure string. */
export function fromWireError(text: string): Error {
  const at = text.indexOf(WIRE_MARK)
  // Older runtimes sent Node's OS errors as plain text without their code.
  if (at === -1) return /^ENOENT: no such file or directory\b/.test(text)
    ? Object.assign(new Error(text), { code: 'ENOENT' })
    : new Error(text)
  const english = text.slice(0, at)
  try {
    const { ref, code } = JSON.parse(text.slice(at + WIRE_MARK.length)) as { ref?: MessageRef; code?: string }
    if (ref && typeof ref.key === 'string' && i18n.exists(ref.key)) {
      return code === ACCESS_DENIED ? new AccessDeniedError(ref) : new MessageError(ref, code)
    }
    if (typeof code === 'string') return Object.assign(new Error(english), { code })
  } catch { /* not ours: keep the text */ }
  return new Error(english)
}

/** Wrap a daemon capability so every error it lets out is wire-ready. Sync
 *  members (watch, validatePath) stay sync. */
export function wireErrors<T extends object>(host: T): T {
  const out = {} as Record<string, unknown>
  for (const [key, member] of Object.entries(host)) {
    if (typeof member !== 'function') {
      out[key] = member
      continue
    }
    out[key] = (...args: unknown[]) => {
      try {
        const result = (member as (...a: unknown[]) => unknown).apply(host, args)
        return result instanceof Promise ? result.catch((error) => { throw toWireError(error) }) : result
      } catch (error) {
        throw toWireError(error)
      }
    }
  }
  return out as T
}
