// How an install card stands (Extensions REQ-011), worked out from the persisted
// `extension_add` result, the live request and the live installed list. No UI
// here, so the rules can be read and tested on their own.
import type { AccessEntry } from '../../shared/extensionDeclaration'
import type { ExtensionAddResult, ExtensionView, InstallCardState, ServedApproval, ServedExtensions, StoredApproval } from '../../shared/extensionData'
import { activityResult } from '../../shared/agentActivity'
import type { ToolMessage } from './codingStore'

export type CardAccess = AccessEntry & { added?: true }

/** The persisted `extension_add` result, or null when it isn't one a card can be built from. */
export function installCardResult(msg: ToolMessage): ExtensionAddResult | null {
  if (msg.status !== 'success') return null
  const result = activityResult(msg.result)
  const extension = result.extension as { id?: unknown; name?: unknown; icon?: unknown } | undefined
  if (result.status !== 'pending' && result.status !== 'installed') return null
  if (!extension || typeof extension.id !== 'string' || !extension.id || typeof extension.name !== 'string') return null
  if (typeof result.newVersion !== 'number' || !Array.isArray(result.accessEntries)) return null
  if (result.status === 'pending' && typeof result.requestId !== 'string') return null
  return {
    ...(result as unknown as ExtensionAddResult),
    extension: { id: extension.id, name: extension.name, icon: typeof extension.icon === 'string' ? extension.icon : null },
    installedVersion: typeof result.installedVersion === 'number' ? result.installedVersion : null,
    accessEntries: (result.accessEntries as unknown[]).filter((entry): entry is CardAccess => !!entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string'),
  }
}

/** What one card shows: the state, and the request's own content. */
export interface InstallCardView {
  state: InstallCardState
  kind: 'install' | 'replace'
  installedVersion: number | null
  /** The version on the card's version line. */
  version: number
  accessEntries: CardAccess[]
  /** The request the buttons answer; absent when this card can no longer answer one. */
  requestId?: string
}

/** How the card stands (REQ-011): the persisted result, the live request and the live installed list. */
export function installCardView(result: ExtensionAddResult, approval: ServedApproval | undefined, view: ExtensionView | undefined, loaded: boolean, newerWaiting = false): InstallCardView {
  // The live request's content wins: Install after Not now may have found newer code.
  const content = approval ?? result
  const installedVersion = content.installedVersion
  const base = { kind: installedVersion === null ? 'install' as const : 'replace' as const, installedVersion, version: content.newVersion, accessEntries: content.accessEntries }
  const installed = !!view && !view.removed
  // Until the installed list has loaded there is nothing to press.
  if (!loaded) return { ...base, state: 'checking' }
  // A request still waiting wins over a removed entry: asking again after a remove is a fresh install, and
  // a request a newer one withdrew shows the withdrawn state (REQ-018). A request the Remove itself withdrew
  // stays "was removed". The removed entry stays, as open panels rely on it.
  const asking = result.status === 'pending' && (approval?.state === 'pending' || (approval?.state === 'superseded' && newerWaiting))
  if (view?.removed && !asking) return { ...base, state: 'removed' }
  // A withdrawn request's card shows how the extension stands now (REQ-011.11). An installed extension
  // is never "not installed": ready is Ready; one still being checked was installed by the newer request
  // (its outcome), unless the version this card meant to replace is still the one installed.
  const current = (): InstallCardView => {
    if (!installed) return { ...base, state: 'not-installed' }
    if (view!.updatePendingVersion === base.version) return { ...base, state: 'checking' }
    if (view!.state === 'ready') return { ...base, state: 'ready', version: view!.version }
    return installedVersion !== null && view!.version === installedVersion ? { ...base, state: 'not-replaced', version: view!.version } : { ...base, state: 'checking' }
  }
  if (result.status === 'pending') {
    if (!approval || approval.state === 'superseded') return current()
    if (approval.state === 'pending') return { ...base, state: base.kind, requestId: approval.requestId }
    // Not now on a replace: the installed version stays, and the card can still be used to replace it (Matt's ruling, 2026-11-12).
    if (approval.state === 'declined') return installed
      ? { ...base, state: 'not-replaced', version: view!.version, ...(view!.state === 'ready' ? { requestId: approval.requestId } : {}) }
      : { ...base, state: 'not-installed', requestId: approval.requestId }
  }
  // A replacement's own card waits for that version's checked reload.
  if (installed && view?.updatePendingVersion === base.version) return { ...base, state: 'checking' }
  // Approved, or a replace that needed no approval.
  if (!installed) return { ...base, state: 'removed' }
  return { ...base, state: view?.state === 'ready' ? 'ready' : 'checking' }
}

/** The lists a card is judged against (Always-On Server Fixes REQ-003, Spec §7.2). */
export interface CardLists {
  approvals: ReadonlyArray<ServedApproval>
  installed: ReadonlyArray<ExtensionView>
  loaded: boolean
  /** The lists are the joined server's: the card's answer is given there. */
  served: boolean
}

/** Which lists the card reads: a joined workspace whose server serves its requests reads the server's
 *  (never this computer's, INV-01), and waits while they aren't here; a local workspace, or a server
 *  without served requests (an older one), reads this computer's as before (AC6, AC7). `servedAnswer`
 *  is the workspace's served answer; `servedViews` its list as the frame reads extensions. */
export function installCardLists(own: { approvals: ReadonlyArray<StoredApproval>; installed: ReadonlyArray<ExtensionView>; loaded: boolean },
  joined: boolean, servedAnswer: ServedExtensions | undefined, servedViews: ReadonlyArray<ExtensionView>): CardLists {
  const local = { approvals: own.approvals, installed: own.installed, loaded: own.loaded, served: false }
  if (!joined) return local
  if (!servedAnswer || servedAnswer.kind === 'unreachable') return { approvals: [], installed: [], loaded: false, served: true }
  if (servedAnswer.kind === 'local' || !servedAnswer.approvals) return local
  return { approvals: servedAnswer.approvals, installed: servedViews, loaded: true, served: true }
}
