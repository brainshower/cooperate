// =============================================================================
// The join contract (Always-On Server REQ-005, Spec §7.2 "Hello"): whether a
// joining app and a server app work together is decided by the join contract
// alone. It is versioned on its own, apart from the release and from the back
// end's contract (`RUNTIME_PROTOCOL_VERSION`, which the back end's own hello
// still carries after the join), and it changes only when it has to (AC5).
//
// Raised only for a breaking change to the join channel: removing or renaming a
// join frame or one of its fields, changing what a frame means, the framing, or
// the order of the opening frames. An addition the other side may ignore is a
// named entry in JOIN_FEATURES instead. Each side states the range it speaks,
// oldest to newest; the two work together when the ranges overlap.
//
// There is no outcome that falls back to a back end of the joining app's own
// (AC4, INV-01): outside the contract the join is refused, and the joining app
// shows the update choice (REQ-005 AC2, AC3).
// =============================================================================

import { compareSemver } from '../../shared/semver'

export interface JoinContractRange {
  oldest: number
  newest: number
}

/** The join contract this release speaks. See the header before changing it. */
// Version 2 requires revisioned, atomic geometry for section-bearing files.
// Version 1 remains available for folders without sections, including tabs.
export const JOIN_CONTRACT_VERSION = 2

/** Every join contract version this release can work with. The range only
 *  grows; raising `oldest` is recorded here with the reason:
 *   - oldest = 1 (2026-12): the join channel began here. */
export const JOIN_CONTRACT_RANGE: JoinContractRange = { oldest: 1, newest: JOIN_CONTRACT_VERSION }

/**
 * What the server app offers on the channel, sent in its hello:
 *   - `backend`: after `join-ok`, the back end's own protocol for the workspace
 *     (its `hello`, then `req` / `res` / `evt`), as `RemoteRuntime` speaks it.
 *   - `liveness`: `join-ping` / `join-pong` every 15 s both ways (REQ-016).
 *   (`sleep-offer`, which once let the server ask a screen to show the sleep
 *   offer, was retired 2026-12-08: the offer shows only at the server, REQ-011 AC5.)
 *   - `work-list`: it answers `join-work` with what runs there (REQ-005 AC2).
 *   - `update`: it answers `join-update` (REQ-005 AC2, AC3).
 *   - `workspace-list`: it answers `join-ask` for its list of workspaces and
 *     removes an entry, with no folder joined (Remote Works Like Local REQ-008).
 *   - `folders`: it answers `join-ask` for its home folder, a folder's folders,
 *     a folder check, making a folder and making a workspace in one, with no
 *     folder joined (REQ-009, REQ-010 AC5).
 *   - `computer-keys`: it answers `join-ask` to take a computer's own marked
 *     key line off this account's `authorized_keys` (Forget, REQ-018 AC1).
 * `work-list` and `update` are answered whatever the contract (joinHello.ts).
 */
export const WORKSPACE_LIST_FEATURE = 'workspace-list'
export const FOLDERS_FEATURE = 'folders'
// A check distinguishes absence from read errors and returns a custom saved name.
// Without this, the first layout save could rename the workspace to the folder name.
export const WORKSPACE_CHECK_FEATURE = 'workspace-check'
export const COMPUTER_KEYS_FEATURE = 'computer-keys'
export const JOIN_FEATURES: readonly string[] = ['backend', 'liveness', 'work-list', 'update', WORKSPACE_LIST_FEATURE, FOLDERS_FEATURE, WORKSPACE_CHECK_FEATURE, COMPUTER_KEYS_FEATURE]

/** What a joining app of this release can't do without. */
export const JOIN_REQUIRED_FEATURES: readonly string[] = ['backend', 'liveness']

export type JoinRefusal =
  /** The server speaks only versions older than this app's oldest. */
  | 'server-older'
  /** The server speaks only versions newer than this app's newest. */
  | 'server-newer'
  /** The server lacks a feature this app needs. */
  | 'missing-feature'

export type JoinFit =
  | { kind: 'join' }
  /** The server is older but within the contract (an older join contract, or
   *  an older release speaking this one): join, with a quiet note that an
   *  update is available for the server (REQ-005 AC1). */
  | { kind: 'join-with-update-note' }
  | { kind: 'refuse'; reason: JoinRefusal; feature?: string }

export interface JoinOwnTerms {
  range: JoinContractRange
  required: readonly string[]
  /** This app's release. When given, a server of an older release within the
   *  contract is joined with the update note too (REQ-005 AC1); the release
   *  never decides whether to join (AC5). */
  release?: string
}

const OWN: JoinOwnTerms = { range: JOIN_CONTRACT_RANGE, required: JOIN_REQUIRED_FEATURES }

function validRange(range: JoinContractRange | undefined): range is JoinContractRange {
  return !!range
    && Number.isInteger(range.oldest) && Number.isInteger(range.newest)
    && range.oldest >= 1 && range.oldest <= range.newest
}

/** The joining app's decision from the server's hello. */
export function joinContractFit(
  hello: { contract: JoinContractRange; features: readonly string[]; release?: string },
  own: JoinOwnTerms = OWN,
): JoinFit {
  const theirs = hello.contract
  if (!validRange(theirs) || theirs.newest < own.range.oldest) return { kind: 'refuse', reason: 'server-older' }
  if (theirs.oldest > own.range.newest) return { kind: 'refuse', reason: 'server-newer' }
  const offered = new Set(hello.features)
  const lacking = own.required.find(feature => !offered.has(feature))
  if (lacking) return { kind: 'refuse', reason: 'missing-feature', feature: lacking }
  if (theirs.newest < own.range.newest) return { kind: 'join-with-update-note' }
  return olderRelease(hello.release, own.release) ? { kind: 'join-with-update-note' } : { kind: 'join' }
}

/** True when both releases are known and the server's is the older one. */
function olderRelease(server: string | undefined, local: string | undefined): boolean {
  if (!server || !local) return false
  try { return compareSemver(server, local) < 0 } catch { return false }
}

/** The server's side: whether a joining app's stated range overlaps its own. */
export function screenContractFits(theirs: JoinContractRange | undefined, own: JoinContractRange = JOIN_CONTRACT_RANGE): boolean {
  return validRange(theirs) && theirs.newest >= own.oldest && theirs.oldest <= own.newest
}
