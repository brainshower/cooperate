// Where a browser panel runs (Always-On Server REQ-025; Spec §7.5): the record
// says it, from the start. In this sub-phase every browser panel runs on the
// server (the computer that holds the workspace); a panel that belongs to one
// screen only is allowed by the model, and other screens show it as open
// there rather than a copy (no UI is built for it yet).

import type { BrowserRunsOn, ProjectPanelRef } from './types'

/** Where the panel's page runs; absent means the server. */
export function browserRunsOn(ref: Partial<ProjectPanelRef>): BrowserRunsOn {
  return ref.runsOn === 'device' ? 'device' : 'server'
}

/** What screen `screen` shows for the panel: the page, or "open on <screen>". */
export function browserShownOn(ref: Partial<ProjectPanelRef>, screen: string): { kind: 'page' } | { kind: 'openOn'; screen: string } {
  if (browserRunsOn(ref) === 'device' && ref.onlyOn && ref.onlyOn !== screen) return { kind: 'openOn', screen: ref.onlyOn }
  return { kind: 'page' }
}

/** The browser an agent's browser command means (REQ-025 AC3): the one it
 *  names, else the server's. */
export function agentBrowserTarget(params: { browser?: unknown } | null | undefined): BrowserRunsOn {
  return params?.browser === 'device' ? 'device' : 'server'
}
