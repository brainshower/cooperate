// =============================================================================
// The app's side of the server-program contract (phase 23 REQ-020, Remote
// Connection Requirements §7.2). Whether this computer and a server program work
// together is decided by the server program's contract version alone, never by
// the two releases (INV-07). The rules for raising the version, and the record
// of every raise of the oldest end, live beside RUNTIME_PROTOCOL_VERSION in
// src/runtime/protocol.ts.
// =============================================================================

import { Methods, RUNTIME_PROTOCOL_VERSION, type HelloFrame } from '../../runtime/protocol'
import { MessageError } from '../../shared/i18n/messageError'

/** The join channel's terminal attach (Always-On Server REQ-008). */
export const PTY_ATTACH_FEATURE = 'pty.attach'
/** The server app's own services on the join channel: chats, questions, the
 *  server's sign-ins and model servers (Always-On Server REQ-006, REQ-012, REQ-013). */
export const SERVE_SERVICES_FEATURE = 'serve.services'
/** The server app holds the joined workspace's layout and sends its changes live (Always-On Server REQ-019). */
export const SERVE_LAYOUT_FEATURE = 'serve.layout'
export const SERVE_SECTIONS_FEATURE = 'serve.layout.sections'
/** The server app serves its app settings to a joined screen (Always-On Server REQ-026). */
export const SERVE_SETTINGS_FEATURE = 'serve.settings'
/** The server app answers "do you trust this folder" for a joined screen, once, on the server (Always-On Server REQ-026 AC5). */
export const SERVE_TRUST_FEATURE = 'serve.trust'
/** The server app serves its saved layouts, one list for every screen (Always-On Server REQ-022 AC1). */
export const SERVE_SAVED_LAYOUTS_FEATURE = 'serve.savedLayouts'
/** The server app serves the person's name and colour, its own (Always-On Server; configuration-ownership.md Q-23). */
export const SERVE_IDENTITY_FEATURE = 'serve.identity'
/** The server app serves its Extensions and External tools lists, read only (Always-On Server REQ-026, Parked 30 B). */
export const SERVE_LISTS_FEATURE = 'serve.lists'
/** The server app serves its agent overview of a joined screen's workspace, read only (Always-On Server REQ-006; GAP-055). */
export const SERVE_OVERVIEW_FEATURE = 'serve.overview'
/** The server app serves its web search keys: status, set and clear, never a key back (Always-On Server REQ-026, Q-3). */
export const SERVE_KEYS_FEATURE = 'serve.keys'
/** The server app starts the workers a joined screen's Spawn workers dialog asks for: its own
 *  roles, models and rules (Always-On Server REQ-026 AC5, REQ-012). */
export const SERVE_SPAWN_FEATURE = 'serve.spawn'
/** The server app serves its own extensions to a joined screen: its install, its proxy, its
 *  programs (Always-On Server REQ-030, Spec §7.9). */
export const SERVE_EXTENSIONS_FEATURE = 'serve.extensions'
/** Whether this server app offers `serve.extensions` in a screen's hello: always (GAP-060),
 *  except that a test run (`CATE_E2E=1`, or vitest) may withhold it with
 *  `CATE_E2E_SERVE_WITHHOLD=serve.extensions` (a comma-separated list of features), so a server
 *  copy stands in for an older server (Test Plan §4.11, T-E-23.2.53). Read only in a test run:
 *  a shipped app ignores the variable. */
export function serveExtensionsAdvertised(): boolean {
  return serveFeatureAdvertised(SERVE_EXTENSIONS_FEATURE)
}

/** Whether this server app offers `feature` in a screen's hello: always, except that a test run
 *  (`CATE_E2E=1`, or vitest) may withhold it with `CATE_E2E_SERVE_WITHHOLD` (a comma-separated
 *  list of features), so a server copy stands in for an older server (Remote Works Like Local
 *  INV-05). Read only in a test run: a shipped app ignores the variable. */
export function serveFeatureAdvertised(feature: string): boolean {
  const testRun = process.env.CATE_E2E === '1' || process.env.VITEST === 'true'
  if (!testRun) return true
  const withheld = (process.env.CATE_E2E_SERVE_WITHHOLD ?? '').split(',').map(entry => entry.trim())
  return !withheld.includes(feature)
}

/** The server app serves the boards of a screen's workspace: their state, changes, history and
 *  read marks, done here with its own locks (Remote Works Like Local REQ-001, Spec §7.1). */
export const SERVE_BOARDS_FEATURE = 'serve.boards'
/** The server app serves the maps of a screen's workspace (Remote Works Like Local REQ-002). */
export const SERVE_MAPS_FEATURE = 'serve.maps'
/** The server app serves the artifacts of a screen's workspace: the list, each page, and the
 *  person's changes to one (Remote Works Like Local REQ-003). */
export const SERVE_ARTIFACTS_FEATURE = 'serve.artifacts'
/** The server app gives a screen's search what only it knows: the board, map, extension item and
 *  artifact folders to read, and the names on the hits (Remote Works Like Local REQ-004). */
export const SERVE_SEARCH_FEATURE = 'serve.search'
/** The server app keeps a screen's voice log in the workspace's folder (Remote Works Like Local REQ-005). */
export const SERVE_VOICE_LOG_FEATURE = 'serve.voiceLog'
/** The server app reads an agent's skills from its saved conversation for a screen's activity
 *  overview (Remote Works Like Local REQ-039): the `overview` service's `skills`. */
export const SERVE_OVERVIEW_SKILLS_FEATURE = 'serve.overviewSkills'
/** The server app serves its canvas wallpaper images: one from its own wallpaper folder, and a new
 *  one a screen in control picks, kept there (Remote Works Like Local REQ-037). */
export const SERVE_WALLPAPERS_FEATURE = 'serve.wallpapers'
/** The server app serves its saved website sign-ins: the list, import, remove and clear, and fills
 *  a sign-in on its own pages; a password never goes to a screen (Remote Works Like Local REQ-038). */
export const SERVE_BROWSER_SIGN_INS_FEATURE = 'serve.browserSignIns'
/** The server app serves the file access it has given the agent: the list, a grant and a removal
 *  from a screen in control (Remote Works Like Local REQ-040). */
export const SERVE_GRANTS_FEATURE = 'serve.grants'

/** The server app serves its install requests for a screen's workspace and takes the screen's
 *  answer (Always-On Server Fixes REQ-003, Spec §7.2): the screen's install card is the server's. */
export const SERVE_EXTENSION_APPROVALS_FEATURE = 'serve.extensionApprovals'
/** Whether this server app offers `serve.extensionApprovals`: with `serve.extensions`, unless a
 *  test run withholds it as `serveExtensionsAdvertised` lets one (an older server). */
export function serveExtensionApprovalsAdvertised(): boolean {
  if (!serveExtensionsAdvertised()) return false
  return serveFeatureAdvertised(SERVE_EXTENSION_APPROVALS_FEATURE)
}

/** The contract versions this app connects to, oldest to newest. */
export interface ContractRange {
  oldest: number
  newest: number
}

/** This app's supported range. See protocol.ts before changing `oldest`. */
export const RUNTIME_CONTRACT_RANGE: ContractRange = { oldest: 3, newest: RUNTIME_PROTOCOL_VERSION }

/** Features every server program of a contract version has, whether or not it
 *  lists them. A program without a feature list gets its version's baseline. */
export const CONTRACT_BASELINE_FEATURES: Readonly<Record<number, readonly string[]>> = { 3: [] }

/** Methods that exist only when the server program lists a feature: method →
 *  feature. A method added after contract 3 is entered here with the feature
 *  that introduced it (protocol.ts, RUNTIME_FEATURES). */
export const SERVE_CAPTURE_FEATURE = 'serve.capture'

export const OPTIONAL_METHOD_FEATURES: Readonly<Record<string, string>> = {
  [Methods.clock]: 'clock',
  [Methods.fileItemModifiedTimes]: 'file.itemModifiedTimes',
  // A runtime's CPU time and memory for the journal (phase 24 REQ-074). Without it the
  // runtime is left out of the journal's process samples.
  [Methods.processUsage]: 'process.usage',
  // A remote workspace's browser route (phase 23 REQ-015). Without it the
  // route refuses every connection: the browser loads nothing (INV-03).
  [Methods.tunnelConnect]: 'browser.route',
  // A terminal already running in a joined server app's workspace, shown with
  // its recent output (Always-On Server REQ-008). Offered by the join channel,
  // not by a back end; without it a screen starts a new terminal as before.
  [Methods.ptyAttach]: PTY_ATTACH_FEATURE,
  // A joined server app's chats and its other services. Without them a screen
  // runs its chats itself, as before (Always-On Server REQ-006).
  [Methods.serveCall]: SERVE_SERVICES_FEATURE,
  [Methods.serveEvents]: SERVE_SERVICES_FEATURE,
}

export type ContractFit = 'compatible' | 'older' | 'newer'

/** Where a contract version falls against the supported range. */
export function contractFit(version: number, range: ContractRange = RUNTIME_CONTRACT_RANGE): ContractFit {
  if (!Number.isInteger(version) || version < range.oldest) return 'older'
  if (version > range.newest) return 'newer'
  return 'compatible'
}

/** The connect decision from the server program's first message. */
export function helloContractFit(hello: Pick<HelloFrame, 'protocolVersion'>, range: ContractRange = RUNTIME_CONTRACT_RANGE): ContractFit {
  return contractFit(hello.protocolVersion, range)
}

/** The features a connected server program offers: its list, or its contract
 *  version's baseline when it sent none. */
export function serverFeatures(
  hello: Pick<HelloFrame, 'protocolVersion' | 'features'>,
  baseline: Readonly<Record<number, readonly string[]>> = CONTRACT_BASELINE_FEATURES,
): ReadonlySet<string> {
  return new Set(hello.features ?? baseline[hello.protocolVersion] ?? [])
}

/** The feature `method` needs that the server program didn't list, or null when
 *  the method may be called. */
export function missingFeature(
  method: string,
  hello: Pick<HelloFrame, 'protocolVersion' | 'features'> | null,
  optional: Readonly<Record<string, string>> = OPTIONAL_METHOD_FEATURES,
): string | null {
  const feature = optional[method]
  if (!feature || !hello) return null
  return serverFeatures(hello).has(feature) ? null : feature
}

/** What a feature the server lacks says, in that feature's own place (REQ-020 AC4). */
export function serverNeedsUpdate(feature: string): MessageError {
  return new MessageError({ key: 'workspace:runtime.errors.serverNeedsUpdate' }, `runtime-feature-missing:${feature}`)
}
