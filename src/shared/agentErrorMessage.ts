import { englishText, t, type MessageRef } from './i18n'
import { taggedRef } from './i18n/messageError'

/** Stable codes for the bounded agent-failure copy. The copy itself lives in
 *  the `agent:errors` resources; code never matches on its wording. */
export const AGENT_ERROR_CODES = [
  'generic',
  'toolsLoadFailed',
  'stopped',
  'authFailed',
  'rateLimited',
  'planLimit',
  'modelUnavailable',
  'contextLimit',
  'providerUnreachable',
  'startFailedNewChat',
  'startFailedResend',
  'couldNotStart',
  'startFailedRetry',
  'workspaceAccessDenied',
  'unrecoverableToolCall',
  'connectionDropped',
] as const

export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number]

/** Failures the agent host itself reports, shown as written. Each is created
 *  with its code, so nothing downstream recognises one by its wording. */
export const AGENT_HOST_FAILURE_CODES = [
  'processExited',
  'processEnded',
  'agentError',
  'modelGone',
  'piExited',
  'piExitedDuringStartup',
  'piStopped',
  'piStartupCancelled',
  'piResumedDifferent',
  'piTimeout',
  'piRpcError',
  'workerPanelClosed',
  'noSession',
  'queuedSessionEnded',
  'sessionEndedBeforeQueue',
] as const

export type AgentHostFailureCode = (typeof AGENT_HOST_FAILURE_CODES)[number]
export type AgentFailureCode = AgentErrorCode | AgentHostFailureCode

/** Host failures that carry the process's stderr as `params.detail`. */
type DetailCode = 'processExited' | 'piExited'
const DETAIL_CODES: readonly string[] = ['processExited', 'piExited'] satisfies DetailCode[]
/** Host failures that mean the agent's process is gone. */
const EXIT_CODES: readonly AgentFailureCode[] = ['processExited', 'piExited', 'piExitedDuringStartup']

const ALL_CODES: readonly string[] = [...AGENT_ERROR_CODES, ...AGENT_HOST_FAILURE_CODES]
const KEY_PREFIX = 'agent:errors.'
const DETAIL_SUFFIX = 'WithDetail'

/** What crosses a process boundary for an agent failure: the code for logic,
 *  the message as a resource key plus parameters for display. Raw technical
 *  detail (stderr) is the `detail` parameter. */
export interface AgentFailureInfo {
  code: AgentFailureCode
  messageRef: MessageRef
}

/** The user-facing message for a code. */
export function agentErrorText(code: AgentErrorCode): string {
  return t(`agent:errors.${code}`)
}

/** The resource for a failure. A non-empty `detail` selects the wording that
 *  shows it. */
export function agentFailureRef(code: AgentFailureCode, params?: Record<string, string | number>): MessageRef {
  const withDetail = DETAIL_CODES.includes(code) && params?.detail !== undefined && params.detail !== ''
  const key = withDetail ? (`agent:errors.${code as DetailCode}WithDetail` as const) : (`agent:errors.${code}` as const)
  return params ? { key, params } : { key }
}

export function agentFailure(code: AgentFailureCode, params?: Record<string, string | number>): AgentFailureInfo {
  return { code, messageRef: agentFailureRef(code, params) }
}

/** A failure thrown with its code. `message` is the English wording, for logs
 *  and agents; `ref` is what a window shows. */
export class AgentFailure extends Error {
  readonly code: AgentFailureCode
  readonly ref: MessageRef
  constructor(code: AgentFailureCode, params?: Record<string, string | number>) {
    const ref = agentFailureRef(code, params)
    super(englishText(ref))
    this.code = code
    this.ref = ref
  }
  get info(): AgentFailureInfo { return { code: this.code, messageRef: this.ref } }
  /** A fresh error with the same content, for a caller that will alter it. */
  copy(): AgentFailure { return new AgentFailure(this.code, this.ref.params) }
}

function isFailureCode(value: unknown): value is AgentFailureCode {
  return typeof value === 'string' && ALL_CODES.includes(value)
}

function codeOfKey(key: string): AgentFailureCode | undefined {
  if (!key.startsWith(KEY_PREFIX)) return undefined
  const name = key.slice(KEY_PREFIX.length)
  if (isFailureCode(name)) return name
  const base = name.endsWith(DETAIL_SUFFIX) ? name.slice(0, -DETAIL_SUFFIX.length) : name
  return DETAIL_CODES.includes(base) && isFailureCode(base) ? base : undefined
}

function refIn(value: unknown): MessageRef | undefined {
  const ref = value as MessageRef | null | undefined
  return ref && typeof ref === 'object' && typeof ref.key === 'string' ? ref : undefined
}

function rawMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message
  }
  return ''
}

/** The coded failure on a thrown error, a result or event that carries
 *  `code` (+ `messageRef`), or the text of a rejected invoke. Undefined for
 *  anything that did not start as a coded failure. */
export function failureOf(error: unknown): AgentFailureInfo | undefined {
  if (error && typeof error === 'object') {
    const { code, ref, messageRef } = error as { code?: unknown; ref?: unknown; messageRef?: unknown }
    const carried = refIn(messageRef) ?? refIn(ref)
    if (isFailureCode(code)) return { code, messageRef: carried ?? agentFailureRef(code) }
    const fromRef = carried && codeOfKey(carried.key)
    if (fromRef && carried) return { code: fromRef, messageRef: carried }
  }
  const tagged = taggedRef(rawMessage(error))
  const code = tagged && codeOfKey(tagged.key)
  return tagged && code ? { code, messageRef: tagged } : undefined
}

const TOOLS_LOAD_FAILED = /failed to load extension|extension runtime not initialized|extension[_\s-]error/i

/** Classify the text of a failure that came from a provider, Pi or the OS.
 *  Undefined when nothing matches. */
function classify(message: string): AgentErrorCode | undefined {
  if (/model output contains an unrecoverable tool call/i.test(message)) return 'unrecoverableToolCall'
  if (/Access denied:.*outside allowed directories/i.test(message)) return 'workspaceAccessDenied'
  if (TOOLS_LOAD_FAILED.test(message)) return 'toolsLoadFailed'
  // Explicit exhaustion signals only. A Claude subscription's
  // 429 body is indistinguishable from throttling without Pi's lost headers.
  if (/insufficient_quota|usage[_ -]?(?:limit|exhausted)|quota[_ -]?(?:exceeded|exhausted)|billing[_ -]?(?:limit|hard_limit)|credit balance|available balance|out of budget|GoUsageLimitError|FreeUsageLimitError|\b(?:HTTP|status)\s+402\b/i.test(message)) return 'planLimit'
  if (/authentication|unauthorized|invalid api key|HTTP 401|HTTP 403/i.test(message)) return 'authFailed'
  if (/rate.?limit|too many requests|HTTP 429/i.test(message)) return 'rateLimited'
  if (/model not supported|unknown model|model .* not found/i.test(message)) return 'modelUnavailable'
  if (/context length|context window|too many tokens|maximum context/i.test(message)) return 'contextLimit'
  // "Connection error." and "Request timed out." are the OpenAI SDK's wording for a
  // server it couldn't reach or that never answered; the E-codes are Node's.
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|connection refused|network|socket hang up|fetch failed|^connection error\.?$|^request timed out\.?$/i.test(message)) return 'providerUnreachable'
  return undefined
}

/** The bounded code a coded failure belongs to. Undefined when it has none. */
function boundedCode(failure: AgentFailureInfo): AgentErrorCode | undefined {
  const { code } = failure
  if ((AGENT_ERROR_CODES as readonly string[]).includes(code)) return code as AgentErrorCode
  // A model the agent no longer has: the model-unavailable card (Always-On Server Fixes REQ-006 AC5).
  if (code === 'modelGone') return 'modelUnavailable'
  if (!EXIT_CODES.includes(code)) return undefined
  // The process's own output says when it died loading the tools.
  return TOOLS_LOAD_FAILED.test(String(failure.messageRef.params?.detail ?? '')) ? 'toolsLoadFailed' : 'stopped'
}

/** The bounded code for any agent/runtime failure. */
export function agentErrorCode(error: unknown, fallback: AgentErrorCode = 'generic'): AgentErrorCode {
  const failure = failureOf(error)
  if (failure) return boundedCode(failure) ?? fallback
  const message = rawMessage(error).trim()
  return (message ? classify(message) : undefined) ?? fallback
}

/** Convert agent/runtime failures into bounded user-facing copy. Technical
 * details stay in logs; unknown messages are never echoed into the chat UI. */
export function agentErrorMessage(error: unknown, fallback: AgentErrorCode = 'generic'): string {
  return agentErrorText(agentErrorCode(error, fallback))
}

export function hasFailureCard(code: AgentErrorCode): boolean {
  return code === 'authFailed' || code === 'planLimit' || code === 'providerUnreachable' || code === 'connectionDropped'
}

/** Whether an error row shows its failure card. A model's card needs the model
 *  it names; a dropped connection names the server instead. */
export function showsFailureCard(code: AgentErrorCode, hasModel: boolean): boolean {
  return hasFailureCard(code) && (hasModel || code === 'connectionDropped')
}
