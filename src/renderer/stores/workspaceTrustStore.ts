// =============================================================================
// workspaceTrustStore — which projects the user has trusted to open.
//
// Trust is binary and it gates OPENING. A project is either trusted, in which
// case it opens normally with everything its layout asks for, or it is not
// opened at all. There is no restricted/partial mode: the user's two choices
// are "trust it and open it" and "don't open it".
//
// The authoritative list lives in the main process
// (userData/trusted-projects.json, see main/workspaceStateStore.ts). This store
// is a renderer-side mirror, hydrated once at startup, so the open path can
// answer without an IPC round-trip per workspace. Decisions write through.
//
// Deliberately NOT persisted per project: the whole point is that the project
// cannot influence its own trust state (GHSA-8769-jp52-985f).
//
// A folder joined on a server app (Always-On Server REQ-026 AC5) is answered once,
// on the server: the server is asked after the join, an answer given here is saved
// there, and this computer's list is neither read nor written for it. The server's
// "trusted" is held for this session only. A server that can't be asked counts as
// not trusted: nothing is opened, and it is asked again once it can be.
// =============================================================================

import { create } from 'zustand'
import log from '../lib/logger'
import type { RuntimeConnection } from '../../shared/types'
import { isRuntimeLocator, parseLocator } from '../../shared/runtimeLocator'
import { isRemoteRuntimeConnection, runtimeConnectionLabel } from '../../shared/runtimeConnection'
import { countStoreUpdates } from '../lib/perf/workCounts'

/** A folder this computer knows it joined on a server app (its connection recorded the server's identity). */
function joinedConnection(connection?: RuntimeConnection | null): boolean {
  return connection?.kind === 'server' && !!connection.serverId
}

/** What the dialog shows for a remote folder (phase 23 REQ-003): the server as
 *  the person entered it and the folder's path on it. Display only: trust stays
 *  keyed by the locator (INV-05). */
export interface TrustPromptDisplay {
  /** `runtimeConnectionLabel()`; absent when the connection isn't known (an old
   *  saved snapshot), and then only the path shows. */
  server?: string
  /** The folder's path on the server, never the raw locator. */
  path: string
}

/** One unanswered "do you trust this project?" question, waiting on the dialog. */
export interface TrustPrompt {
  locator: string
  /** Remote folders only. */
  display?: TrustPromptDisplay
  /** A joined folder: the answer is saved on the server, never in this computer's list. */
  onServer?: boolean
  resolve: (trusted: boolean) => void
}

/** The display info for a locator: none for a local folder; for a remote one the
 *  server label (when the connection is known) and the path parsed from the
 *  locator, so a `cooperate-runtime://` address never reaches the dialog. */
export function trustPromptDisplay(locator: string, connection?: RuntimeConnection | null): TrustPromptDisplay | undefined {
  if (!isRuntimeLocator(locator)) return undefined
  return {
    ...(isRemoteRuntimeConnection(connection) ? { server: runtimeConnectionLabel(connection) } : {}),
    path: parseLocator(locator).path,
  }
}

interface WorkspaceTrustState {
  /** Locators the user has explicitly trusted. Mirrors main. */
  trusted: string[]
  /** Joined folders the server trusts, as it answered this session (never saved here). */
  serverTrusted: string[]
  /** Whether the mirror has been hydrated from main yet. */
  hydrated: boolean
  /** FIFO of pending questions. Only the head is on screen; startup can enqueue
   *  one per project it wants to reopen and they are asked in turn. */
  queue: TrustPrompt[]
}

interface WorkspaceTrustActions {
  hydrate: () => Promise<void>
  isTrusted: (locator: string | undefined | null) => boolean
  /** Record a trust decision and write it through to main. */
  setTrusted: (locator: string, trusted: boolean) => Promise<void>
  /** Ask the user unless the project is already trusted. Resolves true when the
   *  project may be opened. `connection` names the server of a remote folder. */
  requestTrust: (locator: string | undefined | null, connection?: RuntimeConnection | null) => Promise<boolean>
  /** The dialog's answer to the question at the head of the queue. */
  answerTrustPrompt: (trusted: boolean) => Promise<void>
}

export const useWorkspaceTrustStore = create<WorkspaceTrustState & WorkspaceTrustActions>((set, get) => ({
  trusted: [],
  serverTrusted: [],
  hydrated: false,
  queue: [],

  hydrate: async () => {
    listenForTrustChanges(() => { void get().hydrate() })
    try {
      const trusted = (await window.electronAPI.projectTrustGet()) ?? []
      set({ trusted, hydrated: true })
    } catch (err) {
      // Fail CLOSED: an unreadable trust list means nothing is trusted, so every
      // project is re-asked rather than silently opened.
      log.warn('[trust] failed to load trusted projects — treating all as untrusted: %s', err)
      set({ trusted: [], hydrated: true })
    }
  },

  isTrusted: (locator) => !!locator && (get().trusted.includes(locator) || get().serverTrusted.includes(locator)),

  setTrusted: async (locator, trusted) => {
    // Update the mirror first so the caller can proceed immediately.
    set((s) => ({
      trusted: trusted ? [...s.trusted.filter((p) => p !== locator), locator] : s.trusted.filter((p) => p !== locator),
    }))
    try {
      const next = (await window.electronAPI.projectTrustSet(locator, trusted)) ?? []
      set({ trusted: next })
    } catch (err) {
      log.warn('[trust] failed to persist trust for %s: %s', locator, err)
    }
  },

  requestTrust: async (locator, connection) => {
    if (!locator) return false
    let onServer = false
    if (isRuntimeLocator(locator)) {
      const answer = await askServer(locator)
      if (answer === 'trusted') {
        set((s) => ({ serverTrusted: [...s.serverTrusted.filter((p) => p !== locator), locator] }))
        return true
      }
      if (answer === 'not-trusted') onServer = true
      // Can't be asked: not trusted, and nothing asked here (asked again once it can be).
      else if (answer === 'unreachable' && joinedConnection(connection)) return false
    }
    if (!onServer && get().trusted.includes(locator)) return true
    return new Promise<boolean>((resolve) => {
      // Duplicates for the same locator are fine — two open paths racing on one
      // folder both ride the single question, because answering resolves every
      // queued entry for that locator at once.
      const display = trustPromptDisplay(locator, connection)
      set((s) => ({ queue: [...s.queue, { locator, ...(display ? { display } : {}), ...(onServer ? { onServer } : {}), resolve }] }))
    })
  },

  answerTrustPrompt: async (answer) => {
    const head = get().queue[0]
    if (!head) return
    const onServer = get().queue.some((p) => p.locator === head.locator && p.onServer)
    let trusted = answer
    if (trusted && onServer) {
      // Saved on the server; when it can't be, the folder isn't opened.
      trusted = await trustOnServer(head.locator)
      if (trusted) set((s) => ({ serverTrusted: [...s.serverTrusted.filter((p) => p !== head.locator), head.locator] }))
    } else if (trusted) await get().setTrusted(head.locator, true)
    const answered = get().queue.filter((p) => p.locator === head.locator)
    set((s) => ({ queue: s.queue.filter((p) => p.locator !== head.locator) }))
    for (const prompt of answered) prompt.resolve(trusted)
  },
}))

type ServedTrustAnswer = 'trusted' | 'not-trusted' | 'unreachable' | 'local'

/** The server's answer for a folder on a runtime; `local` when this computer's list decides. */
async function askServer(locator: string): Promise<ServedTrustAnswer> {
  const api = window.electronAPI
  if (!api?.servedTrustGet) return 'local'
  try {
    return (await api.servedTrustGet(locator)) ?? 'local'
  } catch (err) {
    log.warn('[trust] could not ask the server about %s: %s', locator, err)
    return 'unreachable'
  }
}

async function trustOnServer(locator: string): Promise<boolean> {
  try {
    return (await window.electronAPI.servedTrustSet?.(locator)) === true
  } catch (err) {
    log.warn('[trust] the server did not save trust for %s: %s', locator, err)
    return false
  }
}

let trustChangesHeard = false
/** A joined screen trusted a folder of this app (it serves): read the list again. */
function listenForTrustChanges(read: () => void): void {
  if (trustChangesHeard || !window.electronAPI?.onProjectTrustChanged) return
  trustChangesHeard = true
  window.electronAPI.onProjectTrustChanged(read)
}

/** The server trusts this joined folder, as it answered this session (REQ-026 AC5). */
export function isServerTrusted(locator: string | undefined | null): boolean {
  return !!locator && useWorkspaceTrustStore.getState().serverTrusted.includes(locator)
}

/** Non-hook accessor for paths that run outside React. */
export function isProjectTrusted(locator: string | undefined | null): boolean {
  return useWorkspaceTrustStore.getState().isTrusted(locator)
}

/**
 * The gate every open path goes through: resolves true when `locator` may be
 * opened, either because it is already trusted or because the user just said so
 * in the dialog. Resolves false when the user declined — the caller must then
 * not open the project, and must not read anything out of it.
 */
export function ensureProjectTrusted(locator: string | undefined | null, connection?: RuntimeConnection | null): Promise<boolean> {
  return useWorkspaceTrustStore.getState().requestTrust(locator, connection)
}

/** The prompt on screen: the head of the queue, with the display info of any
 *  queued request for the same locator that has it (two open paths can race on
 *  one folder, and only one may know the connection). */
export function currentTrustPrompt(queue: readonly TrustPrompt[]): { locator: string; display?: TrustPromptDisplay } | null {
  const head = queue[0]
  if (!head) return null
  const display = queue.filter((p) => p.locator === head.locator && p.display)
    .map((p) => p.display!)
    .sort((a, b) => Number(!!b.server) - Number(!!a.server))[0]
  return { locator: head.locator, ...(display ? { display } : {}) }
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('workspaceTrust', useWorkspaceTrustStore)
