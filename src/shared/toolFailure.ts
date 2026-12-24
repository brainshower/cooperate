// =============================================================================
// toolFailure — the one shape of a failure reply from CoOperate's own agent
// tools (24c REQ-071): `{ ok: false, code, message, …context }`.
//
// - `code`: a short token (`TOOL_FAILURE_CODE`), stable: the journal keys a
//   failure's fingerprint on it (REQ-065).
// - `message`: one plain sentence.
// - context where it applies: `action` (what the tool was doing), `panelId` and
//   `host` (the target; never a full address, path or query), `waitedMs` (how
//   long it waited), `accepted` (what a refusal accepts), `next` (what the
//   agent can do), `cause` (text from elsewhere, scrubbed and cut to 300).
//
// This file has NO imports: an installed tool pack runs from the workspace's
// agent folder, so `inlineToolFailure` writes this file into each pack in place
// of its import. Messages are never written here; callers pass them in.
// =============================================================================

/** A failure code: what REQ-065 records as the error code. */
export const TOOL_FAILURE_CODE = /^[a-z0-9][a-z0-9-]{0,39}$/

/** The most of a cause from elsewhere that a reply carries. */
export const CAUSE_LIMIT = 300

/** Codes for a wait that ran out: their replies say how long was waited. */
export const WAIT_CODES: readonly string[] = ['timeout', 'page-loading', 'navigation-timeout']

/** Refusals that list what is accepted. */
export const LISTING_CODES: readonly string[] = ['unsupported-key', 'model-ambiguous', 'model-unknown', 'unknown-deliverable', 'ambiguous-deliverable']

/** Codes about one panel: their replies name it. */
export const PANEL_CODES: readonly string[] = [
  'page-loading', 'stale-section', 'navigation-timeout', 'element-not-found', 'page-script-failed',
  'no-claim', 'claim-held-by-human', 'claim-held-by-other', 'unsupported-key',
]

export interface ToolFailureContext {
  action?: string
  panelId?: string
  host?: string
  waitedMs?: number
  /** What a refusal accepts: values, or the panels there were to pick from. */
  accepted?: readonly unknown[]
  next?: string
  /** Text (or an error) from elsewhere; carried scrubbed and cut to `CAUSE_LIMIT`. */
  cause?: unknown
}

export interface ToolFailure extends Omit<ToolFailureContext, 'cause'> {
  ok: false
  code: string
  message: string
  cause?: string
  [field: string]: unknown
}

type Fields = Record<string, unknown>

function fieldsOf(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** A reply that says the call failed: `ok: false`, or an `error` string without `ok: true`. */
export function isToolFailure(value: unknown): boolean {
  const reply = fieldsOf(value)
  if (!reply) return false
  return reply.ok === false || (reply.ok !== true && typeof reply.error === 'string')
}

/** The code a reply states, as REQ-065 reads it: `code`, else the token before a colon in
 *  `error`, else all of `error` when it is a token. Prose gives none. */
export function toolFailureCode(value: unknown): string | undefined {
  const reply = fieldsOf(value)
  if (!reply) return undefined
  const error = textOf(reply.error)
  return [textOf(reply.code), error?.includes(':') ? error.slice(0, error.indexOf(':')) : error]
    .find((candidate): candidate is string => !!candidate && TOOL_FAILURE_CODE.test(candidate))
}

/** The host of an address, or undefined when it has none (`about:blank`, a file). */
export function hostOf(address: unknown): string | undefined {
  if (typeof address !== 'string') return undefined
  try {
    const url = new URL(address)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname || undefined : undefined
  } catch { return undefined }
}

const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>`)\]]*/gi
const ABSOLUTE_PATH = /(?:[A-Za-z]:\\|\/)(?:[^\s'"<>`/\\:]+[/\\])+([^\s'"<>`/\\:]+)/g

/** Text with every address cut to its host and every absolute path to its last name. */
export function scrubText(text: string): string {
  return text
    .replace(ADDRESS, (address) => hostOf(address) ?? address.slice(0, address.indexOf(':')))
    .replace(ABSOLUTE_PATH, (_path, name: string) => name)
    .replace(/\s+/g, ' ')
    .trim()
}

/** A cause from elsewhere as a reply carries it: scrubbed and cut to `CAUSE_LIMIT`. */
export function clipCause(text: unknown): string | undefined {
  const raw = typeof text === 'string' ? text : text instanceof Error ? `${text.name}: ${text.message}` : undefined
  if (!raw) return undefined
  const scrubbed = scrubText(raw)
  return scrubbed ? Array.from(scrubbed).slice(0, CAUSE_LIMIT).join('') : undefined
}

function cleanContext(context: ToolFailureContext & Fields): Fields {
  const out: Fields = {}
  for (const [key, value] of Object.entries(context)) {
    if (value === undefined || value === null || value === '') continue
    if (key === 'cause') { const cause = clipCause(value); if (cause) out.cause = cause; continue }
    if (key === 'waitedMs') { if (typeof value === 'number' && Number.isFinite(value)) out.waitedMs = Math.max(0, Math.round(value)); continue }
    if (key === 'host') { if (typeof value === 'string' && !value.includes('/')) out.host = value; continue }
    if (typeof value === 'string') out[key] = scrubText(value)
    else out[key] = value
  }
  return out
}

/** A failure reply. A code that isn't a token falls back to `tool-error`. */
export function toolFailure(code: string, message: string, context: ToolFailureContext & Fields = {}): ToolFailure {
  return {
    ok: false,
    code: TOOL_FAILURE_CODE.test(code) ? code : 'tool-error',
    message: scrubText(message),
    ...cleanContext(context),
  } as ToolFailure
}

export interface CompleteFailureOptions extends ToolFailureContext {
  /** The sentence to use when the reply has none of its own. */
  fallbackMessage: string
  /** The code to use when the reply states none. */
  fallbackCode?: string
}

/**
 * Any failed reply in the one shape. Its own `code` and `message` stay (codes are
 * fingerprints); `error` gives the code and, after a colon, the message; prose in
 * `error` becomes the `cause`. A `url` becomes its `host`. The options fill only
 * what the reply lacks.
 */
export function completeToolFailure(reply: unknown, options: CompleteFailureOptions): ToolFailure {
  const record = fieldsOf(reply) ?? (typeof reply === 'string' ? { error: reply } : {})
  const { ok: _ok, error: rawError, code: _code, message: rawMessage, url, ...rest } = record
  const code = toolFailureCode(record) ?? options.fallbackCode ?? 'tool-error'
  const error = textOf(rawError)
  const afterColon = error && error.includes(':') && TOOL_FAILURE_CODE.test(error.slice(0, error.indexOf(':')))
    ? textOf(error.slice(error.indexOf(':') + 1))
    : undefined
  const prose = error && error !== code && !afterColon ? error : undefined
  const own = textOf(rawMessage)
  // Prose with no code of its own is the failure's own sentence; beside its own message it is a cause.
  const message = own && own !== code ? own : afterColon ?? prose ?? options.fallbackMessage
  const { fallbackMessage: _fallback, fallbackCode: _fallbackCode, ...defaults } = options
  const host = typeof rest.host === 'string' ? rest.host : hostOf(url) ?? defaults.host
  return toolFailure(code, message, {
    ...defaults,
    ...rest,
    ...(host ? { host } : {}),
    ...(rest.cause === undefined && prose && message !== prose ? { cause: prose } : {}),
  })
}

/** A thrown or rejected value as a failure: a thrown failure reply keeps its fields. */
export function toolFailureFromError(error: unknown, options: CompleteFailureOptions): ToolFailure {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined
  if (text?.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (fieldsOf(parsed)) return completeToolFailure({ ok: false, ...fieldsOf(parsed) }, options)
    } catch { /* not a reply: the text is the cause */ }
  }
  const aborted = error instanceof Error && error.name === 'AbortError'
  return completeToolFailure({ ok: false }, {
    ...options,
    fallbackCode: aborted ? 'aborted' : options.fallbackCode,
    ...(text && options.cause === undefined ? { cause: text } : {}),
  })
}

/** Throw a failure reply, so Pi records the call as failed and the model reads the JSON. */
export function throwToolFailure(failure: ToolFailure): never {
  throw new Error(JSON.stringify(failure))
}

/** Throw `result` as a failure when it is one; otherwise hand it back. With `okFalseOnly`, only
 *  `ok: false` is a failure: a tool whose results may carry data named `error` (an extension's own
 *  answer, a data item) keeps that data. */
export function refuseOnFailure<T>(result: T, options: CompleteFailureOptions, okFalseOnly = false): T {
  const failed = okFalseOnly ? (fieldsOf(result)?.ok === false) : isToolFailure(result)
  if (failed) throwToolFailure(completeToolFailure(result, options))
  return result
}

const LEAKED_ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/\S/i
const LEAKED_PATH = /(?:^|[\s'"(])(?:\/(?:Users|home|Volumes|private|tmp|var|etc)\/|[A-Za-z]:\\)/

/**
 * What a failure reply lacks (REQ-071 AC1, AC4), as problem codes; empty when it
 * is complete. Every reply needs a token `code`, a sentence `message` and an
 * `action`; a wait needs `waitedMs`, a listing refusal `accepted`, a panel's
 * failure its `panelId`. No value may carry a full address or an absolute path.
 */
export function toolFailureProblems(reply: unknown): string[] {
  const record = fieldsOf(reply)
  if (!record) return ['not-an-object']
  const problems: string[] = []
  const code = typeof record.code === 'string' ? record.code : ''
  if (record.ok !== false) problems.push('ok-not-false')
  if (!TOOL_FAILURE_CODE.test(code)) problems.push('code')
  const message = typeof record.message === 'string' ? record.message.trim() : ''
  if (!message || message === code || !/\s/.test(message)) problems.push('message')
  if (typeof record.action !== 'string' || !record.action) problems.push('action')
  if (WAIT_CODES.includes(code) && typeof record.waitedMs !== 'number') problems.push('waitedMs')
  if (LISTING_CODES.includes(code) && (!Array.isArray(record.accepted) || record.accepted.length === 0)) problems.push('accepted')
  if (PANEL_CODES.includes(code) && (typeof record.panelId !== 'string' || !record.panelId)) problems.push('panelId')
  if (typeof record.cause === 'string' && Array.from(record.cause).length > CAUSE_LIMIT) problems.push('cause-length')
  if ('url' in record) problems.push('url')
  const values = JSON.stringify(record)
  if (LEAKED_ADDRESS.test(values)) problems.push('address')
  if (LEAKED_PATH.test(values)) problems.push('path')
  return problems
}
