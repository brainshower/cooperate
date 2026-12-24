// =============================================================================
// errorMessage — turn an unknown thrown value into a clean, human-readable
// string fit for the UI.
//
// Errors that cross Electron's IPC boundary arrive wrapped:
//   "Error invoking remote method 'git:init': Error: No runtime registered…"
// and internal errors often carry jargon the user can't act on. This strips the
// IPC plumbing and maps known technical messages to friendly equivalents so we
// never surface raw errors like that screenshot again.
//
// Two kinds of message arrive here:
//  - A first-party one carries its resource ref (as a tag on thrown text, or as
//    a `messageRef` / `errorRef` / `ref` field on an object). It is shown as
//    that message; the friendly table never rewrites it.
//  - Anything else is third-party text (git, gh, the OS, node) and goes through
//    the friendly table.
// =============================================================================

import { i18n, t, type AppKey, type MessageRef } from '../../shared/i18n'
import { refOf, shownText, taggedRef, untaggedText } from '../../shared/i18n/messageError'

// Electron prefixes every rejected ipcRenderer.invoke with this.
const IPC_WRAPPER = /^Error invoking remote method '[^']*':\s*/
// Leading "Error:" / "TypeError:" / "Error Error:" left over after unwrapping.
const ERROR_NAME_PREFIX = /^(?:[A-Z][a-zA-Z]*Error|Error):\s*/

// Third-party error text (git, gh, the OS, node) → what the user should
// actually read. First hit wins. Never matched against a first-party sentence.
const FRIENDLY: ReadonlyArray<{ match: RegExp; messageKey: AppKey }> = [
  {
    match: /rejected[\s\S]*non-fast-forward|non-fast-forward[\s\S]*failed to push some refs/i,
    messageKey: 'context:errors.friendly.remoteNewer',
  },
  {
    match: /diverging branches[\s\S]*fast-forward|not possible to fast-forward/i,
    messageKey: 'context:errors.friendly.branchDiverged',
  },
  {
    match: /a branch named .* already exists/i,
    messageKey: 'context:errors.friendly.branchExists',
  },
  {
    match: /not a valid branch name|invalid branch name/i,
    messageKey: 'context:errors.friendly.invalidBranchName',
  },
  {
    match: /not a valid object name|unknown revision|invalid reference|not a commit/i,
    messageKey: 'context:errors.friendly.baseBranchMissing',
  },
  {
    match: /authentication failed|not authenticated|could not read Username|permission denied.*publickey|HTTP 401|HTTP 403/i,
    messageKey: 'context:errors.friendly.githubRejected',
  },
  {
    match: /does not appear to be a git repository|no configured push destination|no such remote/i,
    messageKey: 'context:errors.friendly.noRemote',
  },
  {
    match: /ENOENT|no such file or directory/i,
    messageKey: 'context:errors.friendly.fileMissing',
  },
  {
    match: /EACCES|permission denied/i,
    messageKey: 'context:errors.friendly.permissionDenied',
  },
  {
    match: /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network|socket hang up/i,
    messageKey: 'context:errors.friendly.hostUnreachable',
  },
]

// First-party messages that the screen words differently from their English
// log text.
const SHOWN_AS: Readonly<Record<string, AppKey>> = {
  'workspace:runtime.errors.notRegistered': 'context:errors.friendly.runtimeNotConnected',
}

// OpenSSH failures already distinguish configuration/routing, authentication,
// host keys and a missing client. Their `detail` is OpenSSH's own output and is
// shown as it is, instead of being collapsed into a generic friendly message.
const DETAIL_SHOWN_VERBATIM: ReadonlySet<string> = new Set<AppKey>([
  'workspace:runtime.errors.ssh.authFailed',
  'workspace:runtime.errors.ssh.unresolved',
  'workspace:runtime.errors.ssh.hostKey',
  'workspace:runtime.errors.ssh.failed',
])

// Transitional. `runtimes.resolve()` is reached from IPC channels that do not
// tag their errors yet, so on those the coded error arrives as bare English.
// Remove once every such channel is wrapped with `tagErrors`.
const UNTAGGED_NOT_REGISTERED = /No runtime registered for id/i

function isRef(value: unknown): value is MessageRef {
  return !!value && typeof value === 'object' && typeof (value as MessageRef).key === 'string' && i18n.exists((value as MessageRef).key)
}

/** The ref a value carries: on an error object, on a result or event object,
 *  or as the tag on text that crossed IPC as a rejection. */
function carriedRef(err: unknown, raw: string): MessageRef | undefined {
  if (err && typeof err === 'object') {
    const held = err as { messageRef?: unknown; errorRef?: unknown }
    const ref = refOf(err) ?? held.messageRef ?? held.errorRef
    if (isRef(ref)) return ref
  }
  return taggedRef(raw)
}

function friendly(text: string): string | undefined {
  for (const { match, messageKey } of FRIENDLY) {
    if (match.test(text)) return t(messageKey)
  }
  return undefined
}

/** Pull a raw message string out of any thrown value. */
function rawMessage(err: unknown): string {
  if (err == null) return ''
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  if (typeof err === 'object' && 'message' in err && typeof (err as any).message === 'string') {
    return (err as any).message
  }
  return String(err)
}

/** Strip Electron IPC wrapping and any leftover "Error:" name prefixes. */
function unwrap(message: string): string {
  let out = message.replace(IPC_WRAPPER, '').trim()
  // Unwrapping the IPC layer can expose a stacked "Error: Error: …"; peel each.
  let prev: string
  do {
    prev = out
    out = out.replace(ERROR_NAME_PREFIX, '').trim()
  } while (out !== prev)
  return out
}

/**
 * Format an unknown error for display. Strips IPC noise, maps known technical
 * errors to friendly text, and falls back to the cleaned message. Pass
 * `fallback` for the empty / unrecognised case.
 */
export function errorMessage(err: unknown, fallback = t('context:errors.fallback')): string {
  const raw = rawMessage(err)
  const ref = carriedRef(err, raw)
  if (ref) {
    const shownAs = SHOWN_AS[ref.key]
    if (shownAs) return t(shownAs)
    // The one third-party part of a first-party message is its `detail`.
    const detail = ref.params?.detail
    if (typeof detail === 'string' && !DETAIL_SHOWN_VERBATIM.has(ref.key)) {
      const mapped = friendly(detail)
      if (mapped) return mapped
    }
    // Tagged text keeps whatever surrounds the message; an object shows it alone.
    return taggedRef(raw) ? unwrap(shownText(raw)) : (t(ref.key, ref.params ?? {}) as string)
  }
  const cleaned = unwrap(untaggedText(raw))
  if (!cleaned) return fallback
  if (UNTAGGED_NOT_REGISTERED.test(cleaned)) return t('context:errors.friendly.runtimeNotConnected')
  return friendly(cleaned) ?? cleaned
}
