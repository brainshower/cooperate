// =============================================================================
// agentFailureReply — a failed host reply to one of CoOperate's own agent tools,
// completed before it leaves the reverse endpoint (24c REQ-071).
//
// Main knows what the pack can't: the panel a call resolved to, its page's host,
// and how long the call waited. Known codes get their sentence, a next step and,
// for a refusal, what is accepted. The code itself never changes: it is the
// failure's fingerprint (REQ-065).
// =============================================================================

import { cliText } from '../../shared/i18n/cliText'
import { completeToolFailure, hostOf, isToolFailure, toolFailureCode, WAIT_CODES, type ToolFailure } from '../../shared/toolFailure'
import { ACCEPTED_KEY_FORMS } from '../../shared/terminalKeys'
import { NAVIGATION_WAIT_MS, PAGE_LOAD_WAIT_MS } from '../../shared/browserPageSearch'

export interface AgentFailureContext {
  /** The host method called (`cate.browser.search`). */
  method: string
  /** The panel the call resolved to, if any. */
  panelId?: string
  /** That panel's page address; only its host reaches the reply. */
  pageAddress?: string
  /** How long the call took. */
  elapsedMs: number
  /** The call's own time limit, for a `timeout`; asked only when one is reported. */
  limitMs?: () => number
  /** The panels the caller could have named, for a panel it named that isn't there (REQ-071 AC3). */
  panelChoices?: () => Array<{ panelId: string; type: string; name?: string }>
}

/** Refusals of a panel the caller named that isn't there: they list the panels there are. */
const UNKNOWN_PANEL = new Set(['no-such-panel', 'no-target-panel', 'panel-not-in-window', 'no-such-browser', 'terminal-not-found'])

/** Each known code's sentence; a wait's says how long. */
const CODE_MESSAGES: Record<string, (seconds: number) => string> = {
  'timeout': (seconds) => cliText('toolFailure.codes.timeout', { seconds }),
  'page-loading': (seconds) => cliText('toolFailure.codes.page-loading', { seconds }),
  'stale-section': (_seconds) => cliText('toolFailure.codes.stale-section'),
  'navigation-timeout': (seconds) => cliText('toolFailure.codes.navigation-timeout', { seconds }),
  'element-not-found': (_seconds) => cliText('toolFailure.codes.element-not-found'),
  'element-not-editable': (_seconds) => cliText('toolFailure.codes.element-not-editable'),
  'page-script-failed': (_seconds) => cliText('toolFailure.codes.page-script-failed'),
  'no-owner': (_seconds) => cliText('toolFailure.codes.no-owner'),
  'no-host-window': (_seconds) => cliText('toolFailure.codes.no-host-window'),
  'panel-not-mounted': (_seconds) => cliText('toolFailure.codes.panel-not-mounted'),
  'webview-not-ready': (_seconds) => cliText('toolFailure.codes.webview-not-ready'),
  'panel-not-in-window': (_seconds) => cliText('toolFailure.codes.panel-not-in-window'),
  'unsupported-key': (_seconds) => cliText('toolFailure.codes.unsupported-key'),
  'forward-failed': (_seconds) => cliText('toolFailure.codes.forward-failed'),
  'consent-denied': (_seconds) => cliText('toolFailure.codes.consent-denied'),
  'agent-browser-unavailable': (_seconds) => cliText('toolFailure.codes.agent-browser-unavailable'),
  'guest-dom-unavailable': (_seconds) => cliText('toolFailure.codes.guest-dom-unavailable'),
  'page-too-large': (_seconds) => cliText('toolFailure.codes.page-too-large'),
  'no-such-panel': (_seconds) => cliText('toolFailure.codes.no-such-panel'),
  'command-failed': (_seconds) => cliText('toolFailure.codes.command-failed'),
}
/** What the agent can do next, by code (`panel`: the panel or its window wasn't ready). */
const NEXT_STEPS: Record<string, () => string> = {
  'timeout': () => cliText('toolFailure.next.timeout'),
  'page-loading': () => cliText('toolFailure.next.page-loading'),
  'stale-section': () => cliText('toolFailure.next.stale-section'),
  'navigation-timeout': () => cliText('toolFailure.next.navigation-timeout'),
  'element-not-found': () => cliText('toolFailure.next.element-not-found'),
  'element-not-editable': () => cliText('toolFailure.next.element-not-editable'),
  'page-script-failed': () => cliText('toolFailure.next.page-script-failed'),
  'panel': () => cliText('toolFailure.next.panel'),
  'unsupported-key': () => cliText('toolFailure.next.unsupported-key'),
  'no-claim': () => cliText('toolFailure.next.no-claim'),
  'no-such-panel': () => cliText('toolFailure.next.no-such-panel'),
  'page-too-large': () => cliText('toolFailure.next.page-too-large'),
}

/** Codes whose reply says the panel or its window wasn't ready. */
const PANEL_NOT_READY = new Set(['no-owner', 'no-host-window', 'panel-not-mounted', 'webview-not-ready', 'panel-not-in-window', 'forward-failed'])

/** Codes whose text after the colon is a cause from elsewhere (the page, the automation service). */
const CAUSE_CODES = new Set(['page-script-failed', 'command-failed'])

/** Methods whose results are someone else's data. */
const OK_FALSE_ONLY = /^cate\.(?:extension\.call|data\.|tools\.)/

/** Electron's words when a script run in a page throws or returns what it can't copy. */
const PAGE_SCRIPT = /Script failed to execute|could not be cloned/i

function waitSeconds(code: string, context: AgentFailureContext): number {
  if (code === 'page-loading') return PAGE_LOAD_WAIT_MS / 1000
  if (code === 'navigation-timeout') return NAVIGATION_WAIT_MS / 1000
  return Math.round((context.limitMs?.() ?? context.elapsedMs) / 1000)
}

/** `cate.browser.readCommand` → `read-command-failed`: a code for a failure that states none. */
function methodCode(method: string): string {
  const verb = method.split('.').at(-1) ?? 'call'
  const code = `${verb.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}-failed`
  return code.slice(0, 40)
}

function prose(reply: Record<string, unknown>): string | undefined {
  return typeof reply.error === 'string' && !toolFailureCode(reply) ? reply.error : undefined
}

/** The failure in the one shape, or the reply untouched when it didn't fail. */
export function completeAgentFailure(result: unknown, context: AgentFailureContext): unknown {
  // An extension's or a data item's answer, or an external tool's, may carry data named `error`:
  // only CoOperate's own `ok: false` is a failure there.
  const okFalseOnly = OK_FALSE_ONLY.test(context.method)
  if (okFalseOnly ? (result as { ok?: unknown } | null)?.ok !== false : !isToolFailure(result)) return result
  const reply = { ...(result as Record<string, unknown>) }
  const unstated = prose(reply)
  // A page script's own error, or the automation service's prose, is the cause of a coded failure.
  if (unstated) reply.error = `${PAGE_SCRIPT.test(unstated) ? 'page-script-failed' : context.method.startsWith('cate.browser.') ? 'command-failed' : methodCode(context.method)}: ${unstated}`
  const code = toolFailureCode(reply) ?? methodCode(context.method)
  const error = typeof reply.error === 'string' ? reply.error : ''
  const afterColon = error.startsWith(`${code}:`) ? error.slice(code.length + 1).trim() : undefined
  const catalogued = Object.hasOwn(CODE_MESSAGES, code) ? CODE_MESSAGES[code] : undefined
  const ownMessage = typeof reply.message === 'string' && reply.message.trim() && reply.message.trim() !== code
  const waits = WAIT_CODES.includes(code)
  const message = ownMessage ? undefined
    : catalogued ? catalogued(waitSeconds(code, context))
    : undefined
  if (message !== undefined) {
    reply.message = message
    if (afterColon && CAUSE_CODES.has(code) && reply.cause === undefined) reply.cause = afterColon
  }
  const nextKey = Object.hasOwn(NEXT_STEPS, code) ? code : PANEL_NOT_READY.has(code) ? 'panel' : undefined
  const host = typeof reply.host === 'string' ? reply.host : hostOf(reply.url) ?? hostOf(context.pageAddress)
  const completed: ToolFailure = completeToolFailure(reply, {
    fallbackMessage: cliText('toolFailure.generic', { code }),
    fallbackCode: code,
    ...(context.panelId ? { panelId: context.panelId } : {}),
    ...(host ? { host } : {}),
    ...(waits ? { waitedMs: Math.round(context.elapsedMs) } : {}),
    ...(nextKey ? { next: NEXT_STEPS[nextKey]() } : {}),
    ...(code === 'unsupported-key' ? { accepted: ACCEPTED_KEY_FORMS } : {}),
    ...(UNKNOWN_PANEL.has(code) && context.panelChoices ? { accepted: context.panelChoices() } : {}),
  })
  if (context.method && completed.method === undefined) completed.method = context.method
  return completed
}
