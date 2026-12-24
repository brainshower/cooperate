// =============================================================================
// The opening frames of the join channel (Always-On Server REQ-001, REQ-005,
// Spec §7.2 "Hello"). LF-JSON, one frame per line, as the back end's protocol.
//
//   server → screen  join-hello     who the server is, its release, join contract, features
//   screen → server  join           the contract it speaks, the folder, the screen's name and kind
//   server → screen  join-ok        the screen's id (fresh per join)  — or —
//   server → screen  join-refused   a reason code, then the server closes
//
// After `join-ok` the channel carries the back end's own protocol (its `hello`,
// then `req` / `res` / `evt`) mixed with the join's own control frames, whose
// `t` always starts with `join-` (liveness.ts, joinServer.ts).
//
// Instead of `join`, a screen may send one of two requests the server answers
// whatever the join contract, then closes (REQ-005 AC2, AC3): they let a newer
// joining app see what runs on a server too old to join, and ask it to update.
// Like `join-hello` they are frozen: a new join contract never changes them.
//
//   screen → server  join-work       what runs here now?
//   server → screen  join-work       the running chats and terminals
//   screen → server  join-update     update yourself (stopping running work, or only if none)
//   server → screen  join-update-result   updating / busy / unavailable
//
// Reason codes, never words, cross the channel: the joining app says each in
// its own language, with no internal id in the text (INV-11).
// =============================================================================

import type { ServerUpdateResult, ServerWorkItem } from '../../shared/types'
import type { JoinContractRange } from './joinContract'
import { SERVER_ID_PATTERN } from './serverIdentity'

export interface JoinHelloFrame {
  t: 'join-hello'
  /** The server's persistent identity (serverIdentity.ts). */
  serverId: string
  /** The server app's release; shown to people, never decides compatibility. */
  release: string
  /** The join contract range the server speaks (joinContract.ts). */
  contract: JoinContractRange
  features: string[]
  /** The server's platform (Matt, 2026-12-08): a joining app keeps it, so the
   *  asleep card can name the server's sleep setting when it can't be asked
   *  (REQ-003 AC2). Optional: a server without it is "unknown". */
  platform?: 'darwin' | 'linux'
}

export type ScreenKind = 'computer' | 'phone'

export interface JoinFrame {
  t: 'join'
  contract: JoinContractRange
  /** The workspace's folder on the server, absolute. */
  folder: string
  screen: { name: string; kind: ScreenKind }
  /** The joining app's id for this back end. Calls it makes in that scope (its
   *  `RemoteRuntime`'s default for main-process calls) run in the server back
   *  end's own scope (joinServer.ts, "Scopes"). */
  runtimeId?: string
}

export interface JoinOkFrame {
  t: 'join-ok'
  /** This join's screen; a rejoin gets a new one (REQ-016 AC2). */
  screenId: string
  /** The folder as the server resolved it (symlinks followed). */
  folder: string
  /** The server's computer name (Matt, 2026-12-08): the joining app keeps it
   *  with the server's address entry and names the server so. Optional: an
   *  older server sends none (then it's named by what we connect with). */
  serverName?: string
}

export type JoinRefusedReason =
  /** The two join contracts don't overlap. */
  | 'contract'
  /** The folder isn't a folder the server can open. */
  | 'folder'
  /** Another copy of the app on the server holds the folder (its lock; REQ-001
   *  AC2): nothing was opened. An older joining app reads it as malformed. */
  | 'folder-locked'
  /** The first frame wasn't a `join` this server understands. */
  | 'malformed'
  /** The server couldn't open the workspace (its back end isn't running). */
  | 'unavailable'
  /** "Let other computers connect" is off there (REQ-029 AC4): checked first,
   *  before the folder or the contract; nothing was opened. */
  | 'serving-off'

export interface JoinRefusedFrame {
  t: 'join-refused'
  reason: JoinRefusedReason
}

/** The longest screen name kept (a computer's name; shown to people). */
export const SCREEN_NAME_MAX = 100

const SCREEN_KINDS: readonly ScreenKind[] = ['computer', 'phone']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRange(value: unknown): JoinContractRange | null {
  if (!isRecord(value)) return null
  const { oldest, newest } = value
  if (!Number.isInteger(oldest) || !Number.isInteger(newest)) return null
  if ((oldest as number) < 1 || (oldest as number) > (newest as number)) return null
  return { oldest: oldest as number, newest: newest as number }
}

export function joinHello(fields: Omit<JoinHelloFrame, 't'>): JoinHelloFrame {
  return { t: 'join-hello', ...fields, features: [...fields.features] }
}

/** The server's hello, checked field by field; null when any is wrong. */
export function parseJoinHello(value: unknown): JoinHelloFrame | null {
  if (!isRecord(value) || value.t !== 'join-hello') return null
  const { serverId, release, features } = value
  if (typeof serverId !== 'string' || !SERVER_ID_PATTERN.test(serverId)) return null
  if (typeof release !== 'string' || release.length === 0 || release.length > 64) return null
  const contract = parseRange(value.contract)
  if (!contract) return null
  if (!Array.isArray(features) || !features.every(feature => typeof feature === 'string')) return null
  const platform: { platform?: 'darwin' | 'linux' } = value.platform === 'darwin' || value.platform === 'linux' ? { platform: value.platform } : {}
  return { t: 'join-hello', serverId, release, contract, features: [...features] as string[], ...platform }
}

/** A screen's name as shown to people: control characters dropped, trimmed, capped. */
export function cleanScreenName(name: string): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  return name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, SCREEN_NAME_MAX)
}

/** The screen's `join`, checked; null when malformed. */
export function parseJoin(value: unknown): JoinFrame | null {
  if (!isRecord(value) || value.t !== 'join') return null
  const contract = parseRange(value.contract)
  if (!contract) return null
  const { folder, screen, runtimeId } = value
  if (typeof folder !== 'string' || folder.length === 0 || folder.length > 4096 || folder.includes('\0')) return null
  if (!isRecord(screen) || typeof screen.name !== 'string') return null
  const kind = screen.kind as ScreenKind
  if (!SCREEN_KINDS.includes(kind)) return null
  const name = cleanScreenName(screen.name)
  if (!name) return null
  if (runtimeId !== undefined && (typeof runtimeId !== 'string' || runtimeId.length === 0 || runtimeId.length > 128)) return null
  return {
    t: 'join',
    contract,
    folder,
    screen: { name, kind },
    ...(runtimeId !== undefined ? { runtimeId: runtimeId as string } : {}),
  }
}

/** `join-ok` or `join-refused`, checked; null otherwise. */
export function parseJoinAnswer(value: unknown): JoinOkFrame | JoinRefusedFrame | null {
  if (!isRecord(value)) return null
  if (value.t === 'join-ok') {
    if (typeof value.screenId !== 'string' || !value.screenId) return null
    if (typeof value.folder !== 'string' || !value.folder) return null
    const serverName = typeof value.serverName === 'string' ? cleanScreenName(value.serverName) : ''
    return { t: 'join-ok', screenId: value.screenId, folder: value.folder, ...(serverName ? { serverName } : {}) }
  }
  if (value.t === 'join-refused') {
    const reasons: readonly JoinRefusedReason[] = ['contract', 'folder', 'folder-locked', 'malformed', 'unavailable', 'serving-off']
    return reasons.includes(value.reason as JoinRefusedReason) ? { t: 'join-refused', reason: value.reason as JoinRefusedReason } : null
  }
  return null
}

/** Server → a joined screen, before it closes the channel: the join ended
 *  because "Let other computers connect" was turned off there (REQ-029 AC6). The
 *  screen shows the serving-off card and doesn't try again by itself. */
export interface JoinEndedFrame {
  t: 'join-ended'
  reason: 'serving-off'
}

/** `join-ended`, checked; null otherwise. */
export function parseJoinEnded(value: unknown): JoinEndedFrame | null {
  if (!isRecord(value) || value.t !== 'join-ended') return null
  return value.reason === 'serving-off' ? { t: 'join-ended', reason: 'serving-off' } : null
}

export interface JoinWorkRequestFrame { t: 'join-work' }
export interface JoinWorkFrame {
  t: 'join-work'
  work: ServerWorkItem[]
  /** Its updater has an update downloaded (REQ-005 AC6). Absent: none. */
  updateReady?: boolean
  /** The quit gate that stopped its last update's restart (REQ-005 AC7). */
  updateBlocked?: 'chat' | 'extension'
}

/** What a server too old to join says about updating it. */
export interface JoinUpdateState {
  ready: boolean
  blocked?: 'chat' | 'extension'
}

/** The update part of a `join-work` answer; absent fields mean not ready, not blocked. */
export function parseWorkUpdate(value: unknown): JoinUpdateState {
  if (!isRecord(value)) return { ready: false }
  const blocked = value.updateBlocked === 'chat' || value.updateBlocked === 'extension' ? value.updateBlocked : undefined
  return { ready: value.updateReady === true, ...(blocked ? { blocked } : {}) }
}
export interface JoinUpdateFrame {
  t: 'join-update'
  /** Update even though work runs, stopping it ("Update now and stop this
   *  work"); false: only if nothing runs now ("Wait until it's idle"). */
  stopWork: boolean
}
export type JoinUpdateAnswer = Exclude<ServerUpdateResult, 'unreachable'>
export interface JoinUpdateResultFrame { t: 'join-update-result'; result: JoinUpdateAnswer }

/** The most work items a server lists, and the longest name kept. */
export const WORK_ITEMS_MAX = 50
const WORK_NAME_MAX = 200

/** A work list as received, checked item by item; null when it isn't one. */
export function parseWork(value: unknown): ServerWorkItem[] | null {
  if (!isRecord(value) || value.t !== 'join-work' || !Array.isArray(value.work)) return null
  const out: ServerWorkItem[] = []
  for (const item of value.work.slice(0, WORK_ITEMS_MAX)) {
    if (!isRecord(item)) return null
    const { kind, name, state, process: proc } = item
    if (kind !== 'chat' && kind !== 'terminal') return null
    if (state !== 'answering' && state !== 'waitingForYou' && state !== 'running') return null
    if (typeof name !== 'string') return null
    out.push({
      kind, state, name: cleanScreenName(name).slice(0, WORK_NAME_MAX),
      ...(typeof proc === 'string' && proc ? { process: cleanScreenName(proc) } : {}),
    })
  }
  return out
}

/** The server's answer to `join-update`; null otherwise. */
export function parseUpdateResult(value: unknown): JoinUpdateAnswer | null {
  if (!isRecord(value) || value.t !== 'join-update-result') return null
  const result = value.result
  return result === 'updating' || result === 'busy' || result === 'unavailable' ? result : null
}

// -----------------------------------------------------------------------------
// Pre-join requests (Remote Works Like Local REQ-008, REQ-009, REQ-010; Spec
// §7.3 "a server session"). Instead of `join`, a screen may ask the server about
// its workspaces and folders with no folder joined, in the style of `join-work`,
// but on a connection that stays open for as many asks as it sends:
//
//   screen → server  join-ask      { id, ask, folder?, name? }
//   server → screen  join-answer   { id, ok: true, value } | { id, ok: false, reason }
//
// Offered only by a server whose hello lists the feature (joinContract.ts
// `workspace-list`, `folders`); a screen never sends one to a server without it
// (an older server shows only this computer's history, REQ-008 AC8). Reasons are
// codes, never words. A connection that asked never joins: it is the session.
// -----------------------------------------------------------------------------

/** The asks of the `workspace-list` feature (REQ-008). */
export const WORKSPACE_LIST_ASKS = ['workspaces', 'remove-workspace'] as const
/** The asks of the `folders` feature (REQ-009, REQ-010 AC5). */
export const FOLDER_ASKS = ['home', 'folders', 'check-folder', 'make-folder', 'make-workspace'] as const
/** The asks of the `computer-keys` feature (Forget, REQ-018 AC1). */
export const COMPUTER_KEY_ASKS = ['forget-key'] as const
export type JoinAskName = (typeof WORKSPACE_LIST_ASKS)[number] | (typeof FOLDER_ASKS)[number] | (typeof COMPUTER_KEY_ASKS)[number]

export interface JoinAskFrame {
  t: 'join-ask'
  /** The screen's number for the ask; the answer carries it back. */
  id: number
  ask: JoinAskName
  /** The folder the ask is about, absolute on the server. */
  folder?: string
  /** `make-folder`: the new folder's name. */
  name?: string
  /** `forget-key`: the asking computer's public key, `type base64`. */
  key?: string
}

export type JoinAnswerReason =
  /** The server's folder answers (serverFolders.ts). */
  | 'cant-open' | 'not-found' | 'exists' | 'bad-name' | 'cant-write'
  /** The ask wasn't one the server understands, or lacked what it needs. */
  | 'malformed'
  /** The server couldn't answer it now. */
  | 'unavailable'

export type JoinAnswerFrame =
  | { t: 'join-answer'; id: number; ok: true; value: unknown }
  | { t: 'join-answer'; id: number; ok: false; reason: JoinAnswerReason }

const ASKS: readonly string[] = [...WORKSPACE_LIST_ASKS, ...FOLDER_ASKS, ...COMPUTER_KEY_ASKS]
const ANSWER_REASONS: readonly JoinAnswerReason[] = ['cant-open', 'not-found', 'exists', 'bad-name', 'cant-write', 'malformed', 'unavailable']
const ASK_ID_MAX = 2 ** 31

/** A screen's `join-ask`, checked; null when malformed. */
export function parseJoinAsk(value: unknown): JoinAskFrame | null {
  if (!isRecord(value) || value.t !== 'join-ask') return null
  const { id, ask, folder, name, key } = value
  if (!Number.isInteger(id) || (id as number) < 0 || (id as number) > ASK_ID_MAX) return null
  if (typeof ask !== 'string' || !ASKS.includes(ask)) return null
  if (folder !== undefined && (typeof folder !== 'string' || folder.length === 0 || folder.length > 4096 || folder.includes('\0'))) return null
  if (name !== undefined && (typeof name !== 'string' || name.length > 1024)) return null
  if (key !== undefined && (typeof key !== 'string' || key.length > 8192 || !/^\S+ [A-Za-z0-9+/=]+$/.test(key))) return null
  return {
    t: 'join-ask', id: id as number, ask: ask as JoinAskName,
    ...(folder !== undefined ? { folder: folder as string } : {}),
    ...(name !== undefined ? { name: name as string } : {}),
    ...(key !== undefined ? { key: key as string } : {}),
  }
}

/** The server's `join-answer`, checked; null otherwise. The value is checked by the asker. */
export function parseJoinAnswerToAsk(value: unknown): JoinAnswerFrame | null {
  if (!isRecord(value) || value.t !== 'join-answer') return null
  if (!Number.isInteger(value.id)) return null
  const id = value.id as number
  if (value.ok === true) return { t: 'join-answer', id, ok: true, value: value.value }
  if (value.ok === false && ANSWER_REASONS.includes(value.reason as JoinAnswerReason)) {
    return { t: 'join-answer', id, ok: false, reason: value.reason as JoinAnswerReason }
  }
  return null
}
