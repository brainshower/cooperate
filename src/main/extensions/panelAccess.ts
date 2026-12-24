import { englishT } from '../../shared/i18n'
import type { Actor, WindowPanelInfo } from '../../shared/types'
import { agentBrowserCommandAccess } from '../../shared/agentBrowserCommand'
import { getWindowPanels } from '../windowPanels'
import { getActiveMainWindow, listWindows } from '../windowRegistry'
import { layoutPanels } from '../workspaceModel/modelPanels'
import { actorWouldSeePanel, runPanelGates, type PanelActionKind } from '../panelVisibility'
import { matchingNamedPanelIds, matchingPanelIds } from '../../shared/panels'
import { BRAND } from '../../shared/brand'

export interface PanelGateError {
  ok: false
  code: string
  message: string
}

export type PanelAccess =
  | { ok: true; panel: WindowPanelInfo }
  | { ok: false; error: PanelGateError }

export interface PanelAccessContext {
  workspaceId: string
  actor: Actor | undefined
  checkClaim?: (panelId: string, actor: Actor) => PanelGateError | null
}

export interface PanelAccessRequest {
  panelId: string
  action: PanelActionKind
}

const NO_ACTOR_BINDING = 'This terminal has no actor identity yet; a detected agent acquires one'

export function panelGateError(code: string, message: string): PanelGateError {
  return { ok: false, code, message }
}

/** The panels the gates know: every window's, and with no window open the
 *  saved layout's (Always-On Server REQ-007: the agent works with nobody there). */
export function knownPanels(): WindowPanelInfo[] {
  const reported = getWindowPanels()
  let nobodyThere = false
  try { nobodyThere = !getActiveMainWindow() && listWindows().length === 0 } catch { /* a registry without windows */ }
  if (!nobodyThere) return reported
  const seen = new Set(reported.map(panel => `${panel.workspaceId}\0${panel.panelId}`))
  return [...reported, ...layoutPanels().filter(panel => !seen.has(`${panel.workspaceId}\0${panel.panelId}`))]
}

/** Resolve aliases only among visible panels, before the normal write/claim gate. */
export function visiblePanelMatches(workspaceId: string, actor: Actor | undefined, target: string): string[] {
  return matchingPanelIds(knownPanels().filter(panel => panel.workspaceId === workspaceId && actorWouldSeePanel(actor, panel)), target)
}

/** One normative visibility -> action-kind -> claim resolver for both ingresses. */
export function resolvePanelAccess(
  context: PanelAccessContext,
  panelId: string,
  action: PanelActionKind,
): PanelAccess {
  const panel = knownPanels().find((candidate) =>
    candidate.panelId === panelId && candidate.workspaceId === context.workspaceId,
  )
  if (!panel) return { ok: false, error: panelGateError('no-such-panel', englishT('extensions:panelAccess.panelMissing')) }
  const gates = runPanelGates(context.actor, panel, action, () => {
    if (!context.actor) return panelGateError('no-actor-binding', NO_ACTOR_BINDING)
    if (context.checkClaim) return context.checkClaim(panelId, context.actor)
    return panelGateError('no-claim', englishT('extensions:panelAccess.claimFirst', { panel: String(panelId), command: String(BRAND.pinned.cliCommand), target: String(panelId) }))
  })
  if (!gates.visible) {
    return { ok: false, error: panelGateError('no-such-panel', englishT('extensions:panelAccess.panelMissing')) }
  }
  if (gates.claimRejection) return { ok: false, error: gates.claimRejection }
  return { ok: true, panel }
}

const BROWSER_READ_METHODS = new Set([
  'cate.browser.search',
  'cate.browser.readCommand',
  'cate.browser.screenshot',
  'cate.browser.snapshot',
  'cate.browser.tabs',
  'cate.browser.wait',
])

/** Enumerates addressed methods. Unaddressed create/self-control calls return null. */
export function panelAccessForInvoke(
  method: string,
  args: unknown,
  workspaceId?: string,
  actor?: Actor,
): PanelAccessRequest | null {
  const record = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  const panelId = typeof record.panelId === 'string' ? record.panelId : ''

  if (method.startsWith('cate.browser.')) {
    if (!panelId || (method === 'cate.browser.open' && record.newPanel === true)) return null
    if (method === 'cate.browser.readCommand') {
      const command = record.command
      const readOnly = Array.isArray(command)
        && command.every((part): part is string => typeof part === 'string')
        && agentBrowserCommandAccess(command) === 'Read'
      // The shared command classifier is allowlist-based: malformed, unknown,
      // Navigate, and Control argv all fail into claim-protected write access.
      return { panelId, action: readOnly ? 'read' : 'write' }
    }
    return { panelId, action: BROWSER_READ_METHODS.has(method) ? 'read' : 'write' }
  }

  if (method.startsWith('cate.terminal.')) {
    if (!panelId) return null
    return { panelId, action: method === 'cate.terminal.read' ? 'read' : 'write' }
  }

  if (method.startsWith('cate.codingAgent.')) {
    if (!panelId) return null
    return {
      panelId,
      action: method === 'cate.codingAgent.list' || method === 'cate.codingAgent.inspect' ? 'read' : 'write',
    }
  }

  switch (method) {
    case 'cate.panel.focus':
    case 'cate.panel.target.set':
      return panelId ? { panelId, action: 'target' } : null
    case 'cate.panel.claim':
    case 'cate.panel.release':
    case 'cate.panel.history':
      return panelId ? { panelId, action: 'read' } : null
    case 'cate.panel.messages': {
      const matches = panelId ? matchingPanelIds(getWindowPanels().filter(panel => panel.workspaceId === workspaceId && actorWouldSeePanel(actor, panel)), panelId) : []
      return { panelId: matches.length === 1 ? matches[0] : '', action: 'read' }
    }
    case 'cate.panel.find': {
      const name = typeof record.name === 'string' ? record.name : ''
      const matches = matchingNamedPanelIds(getWindowPanels().filter(panel => panel.workspaceId === workspaceId && actorWouldSeePanel(actor, panel)), name)
      return { panelId: matches.length === 1 ? matches[0] : '', action: 'read' }
    }
    case 'cate.panel.close': {
      const matches = panelId && workspaceId ? visiblePanelMatches(workspaceId, actor, panelId) : []
      return panelId ? { panelId: matches.length === 1 ? matches[0] : panelId, action: 'write' } : null
    }
    case 'cate.panel.rename':
      return panelId ? { panelId, action: 'write' } : null
    case 'cate.panel.setTitle':
      // No panelId is the extension panel changing its own title, not targeting
      // another panel. The targeted form is a write and requires a claim.
      return panelId ? { panelId, action: 'write' } : null
    default:
      return null
  }
}

const panelAccessProofs = new WeakMap<object, PanelAccessRequest>()

/** Return a derived internal scope carrying an unforgeable proof for one exact call. */
export function withPanelAccessProof<T extends object>(scope: T, proof: PanelAccessRequest): T {
  const derived = { ...scope }
  panelAccessProofs.set(derived, proof)
  return derived
}

export function hasPanelAccessProof(scope: object, request: PanelAccessRequest): boolean {
  const proof = panelAccessProofs.get(scope)
  return proof?.panelId === request.panelId && proof.action === request.action
}
