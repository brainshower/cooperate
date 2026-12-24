import { create } from 'zustand'
import type { ServerUpdateResult, ServerWorkItem } from '../../shared/types'
import log from '../lib/logger'
import { useAppStore } from './appStore'
import { countStoreUpdates } from '../lib/perf/workCounts'

// The update choice of a joined server too old to join (Always-On Server
// REQ-005 AC2, AC3; Build Spec C-1, C-2). The choice lives on this computer
// only: closing the workspace or quitting abandons a wait, and nothing on the
// server changes until it is asked to update.
//
// - "Wait until it's idle" (`waiting`): every WAIT_POLL_MS the server is asked
//   to update only if nothing runs there now. While it answers `busy`, the
//   workspace's card is refreshed (an automatic retry: the refused join brings
//   the live work list, kept here); once it answers `updating`, the stage is
//   `updating`.
// - "Update now" / "Update now and stop this work": the server is asked to
//   update, stopping its work; `updating` at once.
// - `updating`: the workspace is retried every RECONNECT_POLL_MS until it
//   connects (the stage then clears), a retry brings the quit gate that stopped
//   the server's restart (`blocked`, REQ-005 AC7), or UPDATING_GIVE_UP_MS
//   passes (`blocked` for a reason it didn't say).
// - `unavailable`: the server has no update ready after all (the card is the
//   no-update-ready one, REQ-005 AC6); `unreachable`: no address answered.

export type ServerUpdateStage = 'waiting' | 'updating' | 'blocked' | 'unavailable' | 'unreachable'
/** What stopped the server's restart: its open chat, its extension, or unknown. */
export type ServerUpdateBlock = 'chat' | 'extension' | 'other'

export const WAIT_POLL_MS = 10_000
export const RECONNECT_POLL_MS = 5_000
export const UPDATING_GIVE_UP_MS = 5 * 60_000

interface ServerUpdateState {
  stages: Record<string, ServerUpdateStage>
  /** The last work list the server gave while waiting: kept while a refresh
   *  passes through connecting, so the list doesn't blink. */
  work: Record<string, ServerWorkItem[]>
  /** With `blocked`: why. */
  blocked: Record<string, ServerUpdateBlock>
}

export const useServerUpdateStore = create<ServerUpdateState>(() => ({ stages: {}, work: {}, blocked: {} }))

/** Each run of a workspace's choice; a newer one ends the older's loop. */
const runs = new Map<string, number>()
let nextRun = 0

function setStage(wsId: string, stage: ServerUpdateStage | null, block?: ServerUpdateBlock): void {
  useServerUpdateStore.setState(state => {
    const stages = { ...state.stages }
    const work = { ...state.work }
    const blocked = { ...state.blocked }
    if (stage) stages[wsId] = stage
    else { delete stages[wsId]; delete work[wsId] }
    if (stage === 'blocked' && block) blocked[wsId] = block
    else delete blocked[wsId]
    return { stages, work, blocked }
  })
}

/** The quit gate the server says stopped its restart, from the latest retry. */
function blockedBy(wsId: string): 'chat' | 'extension' | undefined {
  return workspace(wsId)?.runtime?.updateNeeded?.updateBlocked
}

/** Keep the server's latest list, when the workspace's status carries one. */
function keepWork(wsId: string): void {
  const latest = workspace(wsId)?.runtime?.updateNeeded?.work
  if (latest) useServerUpdateStore.setState(state => ({ work: { ...state.work, [wsId]: latest } }))
}

/** An automatic retry: it never starts the server app (run log Parked 4 A),
 *  so a poll can't open it while its update is being installed. */
function retry(wsId: string): Promise<boolean> {
  return useAppStore.getState().ensureWorkspaceRuntime(wsId, { origin: 'restore' })
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function workspace(wsId: string) {
  return useAppStore.getState().workspaces.find(w => w.id === wsId)
}

function connected(wsId: string): boolean {
  return workspace(wsId)?.runtime?.phase === 'connected'
}

async function ask(wsId: string, stopWork: boolean): Promise<ServerUpdateResult> {
  const connection = workspace(wsId)?.connection
  if (connection?.kind !== 'server') return 'unreachable'
  try {
    return await window.electronAPI.runtimeUpdateJoinedServer(connection, stopWork)
  } catch (error) {
    log.warn('[runtime] server update request failed:', error instanceof Error ? error.message : String(error))
    return 'unreachable'
  }
}

/** Start the person's choice for workspace `wsId`: `stopWork` true is "Update
 *  now" (and stop this work), false is "Wait until it's idle". */
export async function chooseServerUpdate(wsId: string, stopWork: boolean): Promise<void> {
  const run = ++nextRun
  runs.set(wsId, run)
  const current = () => runs.get(wsId) === run && workspace(wsId) !== undefined
  keepWork(wsId)
  setStage(wsId, stopWork ? 'updating' : 'waiting')
  for (;;) {
    const result = await ask(wsId, stopWork)
    if (!current()) return
    if (result === 'updating') break
    if (result === 'busy') {
      // Still working there: refresh the list on the card, then ask again.
      await retry(wsId)
      if (!current()) return
      if (connected(wsId)) { endServerUpdate(wsId); return }
      keepWork(wsId)
      await sleep(WAIT_POLL_MS)
      if (!current()) return
      continue
    }
    setStage(wsId, result)
    return
  }
  setStage(wsId, 'updating')
  const giveUpAt = Date.now() + UPDATING_GIVE_UP_MS
  while (Date.now() < giveUpAt) {
    await sleep(RECONNECT_POLL_MS)
    if (!current()) return
    if (connected(wsId)) { endServerUpdate(wsId); return }
    await retry(wsId)
    if (!current()) return
    if (connected(wsId)) { endServerUpdate(wsId); return }
    // Still the old release, and its own quit gate held (REQ-005 AC7).
    const gate = blockedBy(wsId)
    if (gate) { runs.delete(wsId); setStage(wsId, 'blocked', gate); return }
  }
  // Not back within the wait, for no reason it gave.
  runs.delete(wsId)
  setStage(wsId, 'blocked', 'other')
}

/** Forget a workspace's choice (connected, closed, or given up). */
export function endServerUpdate(wsId: string): void {
  runs.delete(wsId)
  setStage(wsId, null)
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('serverUpdate', useServerUpdateStore)
