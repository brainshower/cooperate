import { recordJournalEvent } from '../journal/captureRuntime'
import { terminalAgentJournal, terminalJournalEvent } from '../journal/terminalEvents'
// =============================================================================
// Terminal IPC handlers — terminal session layer over a runtime ProcessHost.
//
// The PTY mechanics (spawn/write/resize/kill, data/exit, visibility-driven
// idle-suspend, process-group teardown) live in the runtime's ProcessHost —
// local or remote, identically; this module never branches on where a terminal
// runs. It owns only the SESSION concerns that are main-process / window-aware:
//   - which window owns each terminal (cross-window transfer)
//   - 16ms output coalescing → IPC to the owner window
//   - disk logging / scrollback
// A terminal id is mapped to its runtime so write/resize/kill route correctly.
// =============================================================================

import { getWorkspaceConfig } from '../workspaceConfigStore'
import { t, englishT } from '../../shared/i18n'
import { cliText } from '../../shared/i18n/cliText'
import { tagErrors } from '../../shared/i18n/messageError'
import { clipboard, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import {
  TERMINAL_CREATE,
  TERMINAL_WRITE,
  TERMINAL_RESIZE,
  TERMINAL_KILL,
  TERMINAL_DATA,
  TERMINAL_EXIT,
  TERMINAL_GET_CWD,
  TERMINAL_ATTACH,
  TERMINAL_LOG_READ,
  TERMINAL_SCROLLBACK_SAVE,
  TERMINAL_SET_VISIBILITY,
  TERMINAL_CLIPBOARD_WRITE,
  TERMINAL_CLIPBOARD_READ,
  WEBGL_REQUEST_GRANT,
  WEBGL_RELEASE_GRANT,
  PANEL_TRANSFER_ACK,
} from '../../shared/ipc-channels'
import {
  requestWebglGrant,
  releaseWebglGrant,
  reclaimWindowWebglGrants,
} from '../webglBudget'
import { getOrCreateLogger, removeLogger, flushAll as flushAllLoggers, disposeAll as disposeAllLoggers } from './terminalLogger'
import log from '../logger'
import { sendToWindow, windowFromEvent, onWindowClosed } from '../windowRegistry'
import { countTerminalData } from '../perf/perfMonitor'
import { LOCAL_RUNTIME_ID, parseLocator, type RuntimeId } from '../../shared/runtimeLocator'
import { terminalHub } from '../workspaceModel/terminals'
import { joinedServerApp } from '../serve/joinedRuntimes'
import { workspaceJoinedToServerApp } from '../serve/joinedWorkspace'
import { runtimes } from '../runtime/runtimeManager'
import type { Runtime, StreamEndReason } from '../runtime/types'
import { createStringDispatcher } from './batchedDispatcher'
import { toolAllowances } from '../externalTools/allowances'
import { workspaceCateApi } from '../extensions/workspaceHostApi'
import { getWorkspaceInfo } from '../workspaceManager'
import { syncWorkspaceSkills } from '../../skills/main/skillsMirror'
import { resolveWorktreeContext, validateWorktreeContext } from '../worktreeContext'
import { codingAgentCommand, type CodingAgentLaunch } from '../../shared/codingAgentRuns'
import { codingAgentRunBook } from '../workspaceModel/codingAgentRuns'
import { actorStore } from '../actorStore'
import { ActorStoreError } from '../actorStore'
import { actorOperations } from '../actorOperations'
import { getWindowPanels, upsertWindowPanel } from '../windowPanels'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { resolveTerminalCaller } from './terminalActor'
import { AGENTS, type AgentId } from '../../shared/agents'
import { ENV_NAMES } from '../../shared/processEnvNames'
import type { Actor } from '../../shared/types'

// Set true during app shutdown so PTY data/exit callbacks no-op instead of
// calling into a torn-down JS environment.
let shuttingDown = false

// Which window owns each terminal (windowId)
const terminalOwners: Map<string, number> = new Map()
const terminalContexts = new Map<string, Readonly<{ workspaceId: string; panelId: string }>>()

export function terminalContextForSession(sessionKey: string) {
  for (const [terminalId, boundSession] of terminalActorSessions) {
    if (boundSession === sessionKey) return terminalContexts.get(terminalId)
  }
}

export function getTerminalContext(terminalId: string): Readonly<{ workspaceId: string; panelId: string }> | undefined {
  return terminalContexts.get(terminalId)
}

// Which runtime hosts each terminal — routes write/resize/kill/getCwd.
const terminalRuntime: Map<string, RuntimeId> = new Map()
// Each terminal's 16 ms output batcher to its owner window, so one taken over
// by another window (attachTerminal) drops output already in its replay.
const terminalDispatchers = new Map<string, { cancel: (options?: { resetPending?: boolean }) => void }>()
// Terminals this app follows through the hub (started elsewhere): how to stop following.
const terminalFollows = new Map<string, () => void>()
const terminalActorSessions = new Map<string, string>()
const terminalRequestedActorNames = new Map<string, string>()
export function terminalActorForPanel(workspaceId: string, panelId: string): Actor | undefined {
  for (const [terminalId, context] of terminalContexts) {
    if (context.workspaceId !== workspaceId || context.panelId !== panelId) continue
    const sessionKey = terminalActorSessions.get(terminalId)
    return sessionKey ? actorStore.actorForSession(sessionKey) : undefined
  }
}
const workerSpawnMetadata = new Map<string, import('../../shared/types').ActorMetadata>()
const workerParentSessions = new Map<string, string>()
/** Main-only intent, registered before a worker's renderer panel is mounted. */
export function prepareTerminalWorker(workspaceId: string, name: string, metadata: import('../../shared/types').ActorMetadata, parentSessionKey?: string): () => void {
  const key = `${workspaceId}\0${name}`
  workerSpawnMetadata.set(key, metadata)
  if (parentSessionKey) workerParentSessions.set(key, parentSessionKey)
  return () => { workerSpawnMetadata.delete(key); workerParentSessions.delete(key) }
}
export function waitForTerminalWorker(workspaceId: string, panelId: string): Promise<{ terminalId: string; sessionKey: string; actor: Actor }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsubscribe(); reject(new Error(englishT('main:terminalRequests.workerNotReady'))) }, 30_000)
    const check = (): void => {
      for (const [terminalId, context] of terminalContexts) {
        if (context.workspaceId !== workspaceId || context.panelId !== panelId) continue
        const sessionKey = terminalActorSessions.get(terminalId)
        const actor = sessionKey && actorStore.actorForSession(sessionKey)
        if (!sessionKey || !actor) continue
        clearTimeout(timer); unsubscribe(); resolve({ terminalId, sessionKey, actor }); return
      }
    }
    const unsubscribe = onTerminalSessionsChanged(check)
    check()
  })
}
const sessionListeners = new Set<() => void>()

function emitSessionsChanged(): void {
  for (const listener of sessionListeners) listener()
}

export function onTerminalSessionsChanged(listener: () => void): () => void {
  sessionListeners.add(listener)
  return () => { sessionListeners.delete(listener) }
}

/** The runtime a terminal runs on, or undefined when unknown. */
export function terminalRuntimeOf(terminalId: string): string | undefined {
  return terminalRuntime.get(terminalId)
}

export function getTerminalIds(): string[] {
  return [...terminalRuntime.keys()]
}

/** Live terminals on any of these runtimes (phase 23 REQ-021 AC3). */
export function terminalCountForRuntimes(runtimeIds: readonly string[]): number {
  const wanted = new Set(runtimeIds)
  let count = 0
  for (const runtimeId of terminalRuntime.values()) if (wanted.has(runtimeId)) count++
  return count
}

/** Promote a normal terminal's session to an agent actor once an authenticated
 * agent hook identifies the process running in that PTY. */
export function bindDetectedTerminalAgent(terminalId: string, agentId: AgentId): Actor | undefined {
  const sessionKey = terminalActorSessions.get(terminalId)
  if (!sessionKey) return undefined
  const existing = actorStore.actorForSession(sessionKey)
  if (existing) return existing
  const requestedName = terminalRequestedActorNames.get(terminalId)
  const context = terminalContexts.get(terminalId)
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  const metadata = {
    host: 'terminal' as const,
    ...(context ? { workspaceId: context.workspaceId } : {}),
    ...(human ? { startedBy: { kind: 'actor' as const, actorId: human.id } } : {}),
  }
  let actor: Actor
  try {
    actor = actorStore.registerTerminalAgent(agentId, sessionKey, requestedName, metadata)
  } catch (error) {
    if (!requestedName || (error as { code?: unknown }).code !== 'name-taken') throw error
    terminalRequestedActorNames.delete(terminalId)
    actor = actorStore.registerTerminalAgent(agentId, sessionKey, undefined, metadata)
    const ownerWindowId = terminalOwners.get(terminalId)
    if (ownerWindowId != null) {
      try {
        sendToWindow(
          ownerWindowId,
          TERMINAL_DATA,
          terminalId,
          `\r\n${cliText('app.agentNameTaken', { requested: requestedName, registered: actor.displayName })}\r\n`,
        )
      } catch { /* window gone */ }
    }
  }
  actorStore.bind(sessionKey, actor.id)
  return actor
}

/** E2E only: a coding agent's terminal starts as a plain shell (the test types
 *  its stand-in). Never read outside an E2E run. */
export function e2eAgentShell(env: Record<string, string | undefined> = process.env): boolean {
  return env.CATE_E2E === '1' && env.CATE_E2E_AGENT_SHELL === '1'
}

function runtimeForTerminal(id: string): Runtime | null {
  const cid = terminalRuntime.get(id)
  if (!cid) return null
  try {
    return runtimes.resolve(cid)
  } catch {
    return null
  }
}

/** Resolve the runtime hosting a terminal — used by the shell process monitor
 *  (shell.ts) to route ps/lsof scans to the terminal's host (local or daemon). */
export function getRuntimeForTerminal(id: string): Runtime | null {
  return runtimeForTerminal(id)
}

// =============================================================================
// Terminal transfer buffering — holds PTY output during cross-window handoff
// =============================================================================

interface TerminalTransferState {
  buffer: Buffer[]
  bufferSize: number
  /** null while buffering ahead of a destination that doesn't exist yet
   *  (detach buffers BEFORE the new window is created). */
  targetWindowId: number | null
  /** Fallback timer (cleared on ack / retarget / completion / abort). */
  timer: ReturnType<typeof setTimeout>
}

const transferStates = new Map<string, TerminalTransferState>()
const MAX_TRANSFER_BUFFER = 64 * 1024
const TRANSFER_TIMEOUT_MS = 5000

/** Hand ownership to `targetWindowId`, flush the buffered output there, and end
 *  the transfer. Used by both the explicit ack and the fallback paths. The
 *  source's view is already gone by the time we transfer (detach releases the
 *  source xterm), so output always follows the panel to the target. */
function completeTerminalTransfer(ptyId: string, targetWindowId: number): void {
  const state = transferStates.get(ptyId)
  if (!state) return
  clearTimeout(state.timer)
  transferStates.delete(ptyId)
  terminalOwners.set(ptyId, targetWindowId)
  for (const chunk of state.buffer) {
    try { sendToWindow(targetWindowId, TERMINAL_DATA, ptyId, chunk.toString()) } catch { /* target gone */ }
  }
}

/** End a transfer WITHOUT moving ownership: flush the held output back to the
 *  current owner (the move never happened — window creation failed, the target
 *  died, or no destination ever arrived). The source xterm is still attached in
 *  the abort scenarios, so the bytes land where the panel still lives. */
export function abortTerminalTransfer(ptyId: string): void {
  const state = transferStates.get(ptyId)
  if (!state) return
  clearTimeout(state.timer)
  transferStates.delete(ptyId)
  const ownerId = terminalOwners.get(ptyId)
  if (ownerId == null) return
  for (const chunk of state.buffer) {
    try { sendToWindow(ownerId, TERMINAL_DATA, ptyId, chunk.toString()) } catch { /* owner gone */ }
  }
}

/** Start holding PTY output ahead of a move whose destination window does not
 *  exist yet (detach buffers BEFORE createWindow). Until a destination arrives
 *  via setTerminalTransferTarget, the fallback timer ABORTS back to the current
 *  owner — there is no window the transfer could legitimately complete toward. */
export function beginTerminalBuffering(ptyId: string): void {
  const existing = transferStates.get(ptyId)
  if (existing) clearTimeout(existing.timer)
  const timer = setTimeout(() => abortTerminalTransfer(ptyId), TRANSFER_TIMEOUT_MS)
  transferStates.set(ptyId, {
    buffer: existing?.buffer ?? [],
    bufferSize: existing?.bufferSize ?? 0,
    targetWindowId: null,
    timer,
  })
}

/** Point a transfer at its destination window, starting one if none is armed.
 *  Carries any already-buffered bytes forward and re-arms the fallback timer to
 *  COMPLETE toward the target (a missing ack must not strand the PTY on a dead
 *  source — ownership follows the panel). */
export function setTerminalTransferTarget(ptyId: string, targetWindowId: number): void {
  const existing = transferStates.get(ptyId)
  if (existing) clearTimeout(existing.timer)
  const timer = setTimeout(() => completeTerminalTransfer(ptyId, targetWindowId), TRANSFER_TIMEOUT_MS)
  transferStates.set(ptyId, {
    buffer: existing?.buffer ?? [],
    bufferSize: existing?.bufferSize ?? 0,
    targetWindowId,
    timer,
  })
}

/** Begin a transfer whose destination is already known (cross-window drop,
 *  dock-back): buffer + target in one step. */
export function beginTerminalTransfer(ptyId: string, targetWindowId: number): void {
  setTerminalTransferTarget(ptyId, targetWindowId)
}

export function acknowledgeTerminalTransfer(ptyId: string): void {
  const state = transferStates.get(ptyId)
  if (!state) return
  // An ack can only come from a wired receiver, which requires a destination —
  // ignore a stray ack while the transfer is still target-less.
  if (state.targetWindowId == null) return
  completeTerminalTransfer(ptyId, state.targetWindowId)
}

/** A window was destroyed. Any transfer whose SOURCE was that window is
 *  completed to its target now (the running PTY follows the panel instead of
 *  pointing at a dead owner); any transfer whose TARGET died is aborted back
 *  to the still-live owner. */
export function handleWindowClosedTerminalTransfers(windowId: number): void {
  for (const [ptyId, state] of [...transferStates]) {
    if (state.targetWindowId === windowId) {
      abortTerminalTransfer(ptyId)
    } else if (terminalOwners.get(ptyId) === windowId) {
      if (state.targetWindowId != null) {
        completeTerminalTransfer(ptyId, state.targetWindowId)
      } else {
        // Owner died while the transfer had no destination yet — nowhere to
        // flush, drop the held bytes with the window.
        clearTimeout(state.timer)
        transferStates.delete(ptyId)
      }
    }
  }
}

export function getTerminalOwner(terminalId: string): number | undefined {
  return terminalOwners.get(terminalId)
}

export function handleCrossWindowDropTerminalTransfer(ptyId: string | undefined, targetWindowId: number): void {
  if (!ptyId) return
  beginTerminalTransfer(ptyId, targetWindowId)
}

export function reassignTerminalWindow(terminalId: string, newWindowId: number): void {
  terminalOwners.set(terminalId, newWindowId)
}

// =============================================================================
// Spawn / lifecycle — routed through the resolved runtime's ProcessHost.
// =============================================================================

function cleanupTerminal(id: string): void {
  terminalAgentJournal.close(id)
  const actorSessionKey = terminalActorSessions.get(id)
  if (actorSessionKey) {
    toolAllowances.terminalHook(actorStore.actorForSession(actorSessionKey)?.id ?? actorSessionKey, 'session-end')
    toolAllowances.end(actorSessionKey)
    actorStore.endSession(actorSessionKey)
  }
  terminalActorSessions.delete(id)
  terminalRequestedActorNames.delete(id)
  terminalOwners.delete(id)
  terminalContexts.delete(id)
  terminalRuntime.delete(id)
  terminalDispatchers.get(id)?.cancel()
  terminalDispatchers.delete(id)
  terminalFollows.get(id)?.()
  terminalFollows.delete(id)
  emitSessionsChanged()
}

/** The CLI env of a terminal: the first-party endpoint, its token, the
 *  terminal's CLI session and that session's actor credential. */
function cliEnv(endpoint: { port: number; token: string }, sessionKey: string, panelId?: string, placementGroupId?: string): Record<string, string> {
  return {
    [ENV_NAMES.API]: `http://127.0.0.1:${endpoint.port}`,
    [ENV_NAMES.TOKEN]: endpoint.token,
    [ENV_NAMES.CLI_SESSION_ID]: sessionKey,
    [ENV_NAMES.ACTOR_TOKEN]: actorStore.issueCredential(sessionKey),
    ...(panelId ? { [ENV_NAMES.PANEL_ID]: panelId } : {}),
    ...(placementGroupId ? { [ENV_NAMES.PLACEMENT_GROUP]: placementGroupId } : {}),
  }
}

/** The CLI this app gives a terminal a joined screen starts (screenRuntime.ts). */
export interface ScreenTerminalCli {
  /** Merged into the shell's env, over what the screen sent (stripped first). */
  env: Record<string, string>
  /** The shell started as `ptyId`: its session is this terminal's. */
  started(ptyId: string): void
  /** The shell ended (or never started): its session and credential end. */
  ended(ptyId?: string): void
}

/**
 * The server app's side of a terminal a joined screen starts in one of its
 * workspaces (Always-On Server REQ-026 AC5, GAP-032): this app's own CLI
 * endpoint for the workspace, a CLI session and its credential, as its own
 * windows' terminals get them, so a `cooperate` command in that shell is
 * answered here, under this app's terminal-agents setting, agents and
 * capabilities. When this app's terminal agents are off (`ensureEndpoint` is
 * the gate) the shell gets no CLI at all: null for a plain shell. A coding agent
 * the screen starts (`codingAgentId`, a hint the screen sends) is registered
 * here as one of this app's agents, started by this app's person, whether or not
 * terminal agents are on (as in this app's own windows); off, its env is empty.
 */
/** True when `cwd` names a folder on a server app this computer has joined. */
function joinedServerTerminalCwd(cwd: string | undefined): boolean {
  if (!cwd) return false
  try { return joinedServerApp(parseLocator(cwd).runtimeId) } catch { return false }
}

export async function screenTerminalCli(request: { workspaceId: string; panelId?: string; codingAgentId?: unknown }): Promise<ScreenTerminalCli | null> {
  const { workspaceId, panelId } = request
  const agent = AGENTS.find(candidate => candidate.id === request.codingAgentId)
  const person = agent ? resolveTerminalCaller(undefined, actorStore) : null
  if (agent) {
    if (!person) throw new ActorStoreError('no-actor-binding', englishT('main:terminalRequests.spawnRequiresIdentity'))
    actorOperations.requireSpawn(person)
  }
  const endpoint = await workspaceCateApi.ensureEndpoint(workspaceId)
  // A plain shell with terminal agents off gets nothing; a coding agent is still this
  // app's agent, registered and bound as in its own windows (GAP-048), only without a CLI.
  if (!endpoint && !(agent && person)) return null
  const sessionKey = randomUUID()
  if (agent && person) {
    const actor = actorStore.registerTerminalAgent(agent.id, sessionKey, undefined,
      { host: 'terminal', workspaceId, startedBy: { kind: 'actor', actorId: person.id } })
    actorStore.bind(sessionKey, actor.id)
  }
  let pty: string | undefined
  let done = false
  return {
    env: endpoint ? cliEnv(endpoint, sessionKey, panelId) : {},
    started(ptyId) {
      if (done) return
      pty = ptyId
      terminalActorSessions.set(ptyId, sessionKey)
      if (panelId) terminalContexts.set(ptyId, { workspaceId, panelId })
      emitSessionsChanged()
    },
    ended() {
      if (done) return
      done = true
      if (pty && terminalActorSessions.get(pty) === sessionKey) cleanupTerminal(pty)
      else actorStore.endSession(sessionKey)
    },
  }
}

/** Ending terminal `id` as `callerActorId`: this app's capabilities are asked
 *  when an agent is bound to it (a terminal with none has no target to ask
 *  about). Throws when they refuse. */
export function requireTerminalEnd(id: string, callerActorId = HUMAN_PROCESS_SESSION_KEY): void {
  const targetSessionKey = terminalActorSessions.get(id)
  const targetActor = targetSessionKey ? actorStore.actorForSession(targetSessionKey) : undefined
  if (!targetActor) return
  const caller = callerActorId === HUMAN_PROCESS_SESSION_KEY
    ? actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
    : actorStore.getActor(callerActorId)
  if (!caller) {
    throw new ActorStoreError(
      'no-actor-binding',
      englishT('main:terminalRequests.terminateRequiresIdentity'),
    )
  }
  actorOperations.requireTerminate(caller, targetActor)
}

export async function spawnTerminal(
  options: {
    cols: number
    rows: number
    cwd?: string
    shell?: string
    workspaceId?: string
    panelId?: string
    placementGroupId?: string
    callerActorId?: string
    requestedActorName?: string
    spawnedAgent?: boolean
    codingAgentLaunch?: CodingAgentLaunch
  },
  ownerWindowId: number,
): Promise<string> {
  let caller = resolveTerminalCaller(options.callerActorId, actorStore)
  // A terminal restored in a workspace joined to a server app can carry the id of an
  // agent of the server's, which this computer never had (GAP-048). It runs on the
  // server under the server's rules and gets no identity from here (GAP-032), so it
  // starts as this screen's person. Never for a terminal that starts an agent.
  if (!caller && options.callerActorId && !options.spawnedAgent && !options.codingAgentLaunch
    && joinedServerTerminalCwd(options.cwd)) {
    caller = resolveTerminalCaller(undefined, actorStore)
  }
  if (!caller) {
    throw new ActorStoreError(
      'no-actor-binding',
      englishT('main:terminalRequests.spawnRequiresIdentity'),
    )
  }
  if (!caller.id.startsWith('cate-agent:') || options.spawnedAgent || options.codingAgentLaunch) actorOperations.requireSpawn(caller)

  const { runtimeId, path: cwdPath } = parseLocator(options.cwd ?? '')
  const runtime = runtimes.resolve(runtimeId)
  // A terminal on this app's own back end belongs to its workspace (Always-On
  // Server REQ-008): its output is kept, and any window or joined screen may show it.
  const held = runtimeId === LOCAL_RUNTIME_ID
  // A terminal of a workspace joined to a server app runs there, and its output
  // is kept there (Always-On Server Q-13, GAP-032): none of it goes in this
  // computer's TerminalLogs/, and so none is replayed from here.
  const logged = !joinedServerApp(runtimeId)

  // No client-side validation: the authoritative allowed-root check runs on
  // the daemon inside process.create (a bad cwd rejects the create). An empty
  // cwd is defaulted to the host's home dir inside the ProcessHost, so there's
  // nothing host-specific to decide here.
  const cwd = options.cwd ? cwdPath : ''

  // First-party CATE_API endpoint: give this terminal CATE_API/CATE_TOKEN in its
  // env so a `cate` CLI run inside it can reach the dispatch core. ensureEndpoint
  // returns null when the CLI setting is disabled (the gate) or has no workspace
  // to scope to — in which case we inject nothing (fail closed).
  let actorNameNotice: string | undefined
  let cateApiEnv: Record<string, string> | undefined
  let actorSessionKey: string | undefined
  let cliEndpoint: { port: number; token: string } | null = null
  // A terminal of a workspace joined to a server app runs on the server, under
  // the server's safety rules (Always-On Server REQ-026 AC5, GAP-032): this
  // computer issues it no agent identity or credential and gives it no CLI
  // endpoint (its `cooperate` would be answered here, under this computer's
  // cliEnabled, agents and capabilities). Until the server issues its own, a
  // joined terminal has no CLI access (fail closed).
  const joinedTerminal = !logged || workspaceJoinedToServerApp(options.workspaceId)
  if (options.workspaceId && !joinedTerminal) {
    const cliSessionId = randomUUID()
    actorSessionKey = cliSessionId
    cliEndpoint = await workspaceCateApi.ensureEndpoint(options.workspaceId)
  }

  // Instant-exit diagnostics (#401): a shell that exits cleanly within this
  // window without ever emitting a byte never became an interactive session
  // (shell startup files exiting, or a PTY that couldn't be allocated). Log it
  // with the resolved shell so the next report carries the cause; the renderer
  // shows the user-facing hint.
  const INSTANT_EXIT_THRESHOLD_MS = 1000
  const spawnedAt = Date.now()
  let sawData = false
  let resolvedShell = ''

  // Per-terminal output coalescing (16ms) → owner window. Owner is read at flush
  // time so a cross-window transfer reroutes in-flight output. The PTY only ever
  // invokes onData with this terminal's own id, so the id captured on first data
  // is the one used at flush.
  let terminalId = ''
  let exitedBeforeRegistration = false
  const dispatcher = createStringDispatcher(16, (dataBuffer) => {
    const windowId = terminalOwners.get(terminalId)
    if (windowId != null) {
      try { sendToWindow(windowId, TERMINAL_DATA, terminalId, dataBuffer) } catch { /* window gone */ }
    }
  })

  const onData = (id: string, data: string): void => {
    if (shuttingDown) return
    terminalId = id
    sawData = true
    countTerminalData(data.length)
    if (logged) getOrCreateLogger(id).append(data)
    if (held) terminalHub.output(id, data)
    codingAgentRunBook.output(id, data)

    const transferState = transferStates.get(id)
    if (transferState) {
      const chunk = Buffer.from(data)
      transferState.buffer.push(chunk)
      transferState.bufferSize += chunk.length
      while (transferState.bufferSize > MAX_TRANSFER_BUFFER && transferState.buffer.length > 1) {
        transferState.bufferSize -= transferState.buffer.shift()!.length
      }
      return
    }

    dispatcher.push(data)
  }

  // `reason` is 'connectionClosed' when the shell ended because the connection
  // to its server closed (INV-09). The records are cleared the same way, and the
  // renderer gets the reason so it can say so (REQ-011) instead of "[Process
  // exited]"; with the records gone, typing into it reaches no shell (REQ-012).
  const onExit = (id: string, exitCode: number, reason?: StreamEndReason): void => {
    recordJournalEvent(terminalJournalEvent({ ws: options.workspaceId, panel: options.panelId }, { kind: 'exit', exitCode }))
    if (shuttingDown) return
    if (exitCode === 0 && !sawData && Date.now() - spawnedAt < INSTANT_EXIT_THRESHOLD_MS) {
      log.warn(
        '[terminal] %s exited immediately (code 0) with no output — shell %s likely exited from its startup files or no PTY could be allocated',
        id,
        resolvedShell || '(unknown)',
      )
    }
    const windowId = terminalOwners.get(id)
    if (actorSessionKey && !terminalActorSessions.has(id)) {
      exitedBeforeRegistration = true
      actorStore.endSession(actorSessionKey)
    }
    cleanupTerminal(id)
    if (held) terminalHub.exit(id, exitCode, reason)
    codingAgentRunBook.ended(id, exitCode, Date.now())
    if (windowId != null) {
      if (reason) sendToWindow(windowId, TERMINAL_EXIT, id, exitCode, reason)
      else sendToWindow(windowId, TERMINAL_EXIT, id, exitCode)
    }
  }

  // The requested shell is the client's preference; each ProcessHost resolves it
  // for its own host (the local resolver, or the daemon's first-existing-of
  // [requested, $SHELL, bash, sh]) — so a path that only exists on the client is
  // handled there, not branched on here.
  // agentHooks: user terminals opt into agent hook injection (push-based agent
  // status/session events — see src/runtime/capabilities/agentHooks.ts).
  // agentHookConfig: this workspace's per-agent tri-state overrides (auto/on/off
  // for the repo-local file writes; missing agents default to 'auto').
  const agentHookConfig = options.workspaceId
    ? getWorkspaceConfig(getWorkspaceInfo(options.workspaceId)?.rootPath ?? '').terminalAgents.status
    : undefined
  const workspaceRoot = options.workspaceId
    ? getWorkspaceInfo(options.workspaceId)?.rootPath
    : undefined
  const unresolvedWorktree = workspaceRoot && options.cwd
    ? resolveWorktreeContext(workspaceRoot, options.cwd)
    : undefined
  const worktree = unresolvedWorktree && options.workspaceId
    ? await validateWorktreeContext(unresolvedWorktree, runtime, ownerWindowId, options.workspaceId)
    : undefined
  // Existing or externally-created worktrees may predate Cate's eager mirror
  // triggers. Hydrate managed skills before the shell can launch an agent.
  if (worktree) {
    try {
      await syncWorkspaceSkills(worktree.base.locator, worktree.checkout.locator)
    } catch (err) {
      log.warn('[terminal] worktree skill sync failed: %O', err)
    }
  }
  if (actorSessionKey) {
    if (options.codingAgentLaunch || options.spawnedAgent) {
      // REQ-027 / D-118: explicitly spawned agent shells bind before their PTY starts.
      const metadata = {
        host: 'terminal' as const,
        workspaceId: options.workspaceId,
        startedBy: { kind: 'actor' as const, actorId: caller.id },
        ...workerSpawnMetadata.get(`${options.workspaceId}\0${options.requestedActorName?.trim()}`),
      }
      let actor: Actor
      try { actor = actorStore.registerTerminalAgent(
        options.codingAgentLaunch?.agentId ?? 'pi', actorSessionKey,
        options.spawnedAgent ? options.requestedActorName?.trim() || undefined : undefined, metadata,
      )
      } catch (error) {
        if (!options.requestedActorName || (error as { code?: string }).code !== 'name-taken') throw error
        actor = actorStore.registerTerminalAgent(options.codingAgentLaunch?.agentId ?? 'pi', actorSessionKey, undefined, metadata)
        actorNameNotice = `\r\n${cliText('app.agentNameTaken', { requested: options.requestedActorName, registered: actor.displayName })}\r\n`
      }
      actorStore.bind(actorSessionKey, actor.id)
      if (metadata?.parentActorId && options.workspaceId && options.panelId) {
        const parentSessionKey = workerParentSessions.get(`${options.workspaceId}\0${options.requestedActorName?.trim()}`)
        if (!parentSessionKey) { actorStore.endSession(actorSessionKey); throw new Error(englishT('main:terminalRequests.parentSessionUnavailable')) }
        if (!getWindowPanels().some(panel => panel.workspaceId === options.workspaceId && panel.panelId === options.panelId)) {
          upsertWindowPanel(ownerWindowId, { panelId: options.panelId, workspaceId: options.workspaceId, type: 'terminal', title: actor.displayName, focused: false, creatorActorId: metadata.parentActorId })
        }
        const { claimWorkerHost } = await import('../extensions/extensionHostReverse')
        try { claimWorkerHost(options.workspaceId, options.panelId, { actorId: metadata.parentActorId, sessionKey: parentSessionKey }) }
        catch (error) { actorStore.endSession(actorSessionKey); throw error }
      }
    }
    if (cliEndpoint) cateApiEnv = cliEnv(cliEndpoint, actorSessionKey, options.panelId, options.placementGroupId)
  }
  const handle = await runtime.process.create(
    {
      // A coding agent started in a joined workspace: the server registers it as
      // one of its own agents (Always-On Server REQ-026 AC5, GAP-032).
      ...(joinedTerminal && options.codingAgentLaunch ? { codingAgentId: options.codingAgentLaunch.agentId } : {}),
      cols: options.cols,
      rows: options.rows,
      cwd,
      shell: options.shell,
      ...(options.codingAgentLaunch && !e2eAgentShell()
        ? { command: codingAgentCommand(options.codingAgentLaunch) }
        : {}),
      env: cateApiEnv,
      agentHooks: true,
      agentHookConfig,
      workspaceBaseCwd: worktree?.base.path,
      // The workspace whose root this cwd lives under — the daemon validates
      // against this scope, so a project outside the daemon's own root still
      // gets a terminal.
      scopeId: options.workspaceId,
      // The panel it shows in: a joined server app knows the terminal by it (REQ-008).
      ...(options.panelId ? { panelId: options.panelId } : {}),
    },
    onData,
    onExit,
  ).catch((error) => {
    if (actorSessionKey) {
      actorStore.endSession(actorSessionKey)
    }
    throw error
  })
  resolvedShell = handle.shell ?? ''
  recordJournalEvent(terminalJournalEvent({ ws: options.workspaceId, panel: options.panelId }, { kind: 'start', shell: resolvedShell }))

  terminalRuntime.set(handle.id, runtimeId)
  if (actorSessionKey && !exitedBeforeRegistration) terminalActorSessions.set(handle.id, actorSessionKey)
  if (options.requestedActorName?.trim()) {
    terminalRequestedActorNames.set(handle.id, options.requestedActorName.trim())
  }
  terminalOwners.set(handle.id, ownerWindowId)
  terminalDispatchers.set(handle.id, dispatcher)
  if (options.workspaceId && options.panelId && !exitedBeforeRegistration) {
    terminalContexts.set(handle.id, { workspaceId: options.workspaceId, panelId: options.panelId })
    if (held && workspaceRoot) terminalHub.place(handle.id, { folder: parseLocator(workspaceRoot).path, panelId: options.panelId })
    // A coding agent's run is kept by main whoever started it (Always-On Server REQ-007 AC3).
    if (options.codingAgentLaunch) {
      codingAgentRunBook.started({ workspaceId: options.workspaceId, panelId: options.panelId, ptyId: handle.id, cwd: options.cwd ?? '',
        launch: options.codingAgentLaunch, now: Date.now(), output: terminalHub.get(handle.id)?.output.buffer.text() })
    } else {
      codingAgentRunBook.terminalStarted(options.workspaceId, options.panelId, handle.id)
    }
  }
  emitSessionsChanged()
  if (actorNameNotice) {
    try { sendToWindow(ownerWindowId, TERMINAL_DATA, handle.id, actorNameNotice) } catch { /* window gone */ }
  }
  if (handle.shellFallback) {
    try {
      sendToWindow(ownerWindowId, TERMINAL_DATA, handle.id, `${t('workspace:terminal.shellFallback', handle.shellFallback)}\r\n`)
    } catch { /* window gone */ }
  }
  return handle.id
}

// =============================================================================
// Showing a terminal that is already running (Always-On Server REQ-008 AC2).
// =============================================================================

export interface TerminalAttachResult {
  ptyId: string
  /** Its recent output, oldest first; live output follows with no gap. */
  replay: string
}

/** Take a terminal this app follows into its session records, output to `ownerWindowId`. */
function followTerminal(id: string, runtimeId: RuntimeId, workspaceId: string, panelId: string, ownerWindowId: number): ReturnType<typeof createStringDispatcher> {
  const dispatcher = createStringDispatcher(16, (dataBuffer) => {
    const windowId = terminalOwners.get(id)
    if (windowId != null) {
      try { sendToWindow(windowId, TERMINAL_DATA, id, dataBuffer) } catch { /* window gone */ }
    }
  })
  terminalRuntime.set(id, runtimeId)
  terminalOwners.set(id, ownerWindowId)
  terminalDispatchers.set(id, dispatcher)
  terminalContexts.set(id, { workspaceId, panelId })
  emitSessionsChanged()
  return dispatcher
}

function followedExit(id: string, exitCode: number, reason?: StreamEndReason): void {
  if (shuttingDown) return
  const windowId = terminalOwners.get(id)
  cleanupTerminal(id)
  if (windowId == null) return
  try {
    if (reason) sendToWindow(windowId, TERMINAL_EXIT, id, exitCode, reason)
    else sendToWindow(windowId, TERMINAL_EXIT, id, exitCode)
  } catch { /* window gone */ }
}

/**
 * The terminal running for this panel, shown in `ownerWindowId` from now on:
 *   - on this app's own back end, found in the workspace's terminals (one this
 *     app started earlier, for a window since closed or for the agent with no
 *     window; or one a joined screen started), then its output goes to this
 *     window;
 *   - in a workspace joined from another computer, asked of the server app.
 * Null when none runs there (the caller starts a new one).
 */
export async function attachTerminal(workspaceId: string, panelId: string, ownerWindowId: number): Promise<TerminalAttachResult | null> {
  const root = getWorkspaceInfo(workspaceId)?.rootPath
  if (!root || !panelId) return null
  const { runtimeId, path: folder } = parseLocator(root)
  if (runtimeId === LOCAL_RUNTIME_ID) {
    const found = terminalHub.find({ folder, panelId })
    if (!found || found.output.exited) return null
    const id = found.id
    if (terminalRuntime.has(id)) {
      // Started here: what its batcher still holds is in the replay already.
      terminalDispatchers.get(id)?.cancel({ resetPending: true })
      terminalOwners.set(id, ownerWindowId)
      terminalContexts.set(id, { workspaceId, panelId })
      return { ptyId: id, replay: found.output.buffer.text() }
    }
    // Started by a joined screen: follow it. (Shown again later, it is in this
    // app's records then and takes the branch above, so it is followed once.)
    let dispatcher: ReturnType<typeof createStringDispatcher> | null = null
    const attached = terminalHub.attachId(id, {
      data: data => dispatcher?.push(data),
      exit: (code, reason) => followedExit(id, code, reason),
    })
    if (!attached) return null
    dispatcher = followTerminal(id, runtimeId, workspaceId, panelId, ownerWindowId)
    terminalFollows.set(id, attached.detach)
    return { ptyId: id, replay: attached.replay }
  }
  let runtime: Runtime
  try { runtime = runtimes.resolve(runtimeId) } catch { return null }
  if (!runtime.process.attach) return null
  // Output that arrives with the answer, before the session is set up here, goes after the replay.
  const early: string[] = []
  let dispatcher: ReturnType<typeof createStringDispatcher> | null = null
  let ended: { code: number; reason?: StreamEndReason } | null = null
  let attachedId = ''
  let result: Awaited<ReturnType<NonNullable<Runtime['process']['attach']>>>
  try {
    result = await runtime.process.attach({ panelId }, (_id, data) => {
      if (dispatcher) dispatcher.push(data)
      else early.push(data)
    }, (_id, code, reason) => {
      if (attachedId) followedExit(attachedId, code, reason)
      else ended = { code, reason }
    })
  } catch (error) {
    // A server without it, or a connection gone: start a new terminal as before.
    log.info('[terminal] no running terminal to show for %s: %O', panelId, error)
    return null
  }
  if (!result || ended) return null
  attachedId = result.id
  // Shown again (after a rebuild of the layout): the server moved its output to
  // this answer's stream (screenRuntime's attach), so the old follow's batcher goes.
  terminalDispatchers.get(result.id)?.cancel()
  dispatcher = followTerminal(result.id, runtimeId, workspaceId, panelId, ownerWindowId)
  return { ptyId: result.id, replay: result.replay + early.join('') }
}

/** Whether a person at this app's windows may type into a workspace's terminals
 *  (appControl.ts sets it: not while another screen is in control). */
let personMayType: (workspaceId: string) => boolean = () => true
export function setPersonTypingGate(gate: (workspaceId: string) => boolean): void { personMayType = gate }

/** Type into a terminal this app started; false when it doesn't know it. */
export function writeTerminal(id: string, data: string): boolean {
  const runtime = runtimeForTerminal(id)
  if (!runtime) return false
  runtime.process.write(id, data)
  return true
}

function resizeTerminal(id: string, cols: number, rows: number): void {
  runtimeForTerminal(id)?.process.resize(id, cols, rows)
}

/** True when a scrollback key (a panel id, or a pty id) is a terminal of a
 *  workspace joined to a server app, from any window, dock windows included:
 *  its output is the server's, so none of it is saved here or replayed from
 *  here (Always-On Server Q-13, GAP-032). */
function keyOfJoinedTerminal(key: string): boolean {
  const runtimeId = terminalRuntime.get(key)
  if (runtimeId && joinedServerApp(runtimeId)) return true
  for (const context of terminalContexts.values()) {
    if (context.panelId === key && workspaceJoinedToServerApp(context.workspaceId)) return true
  }
  const panel = getWindowPanels().find((candidate) => candidate.panelId === key)
  return !!panel && workspaceJoinedToServerApp(panel.workspaceId)
}

export function killTerminal(id: string, callerActorId = HUMAN_PROCESS_SESSION_KEY): void {
  // A joined server app's terminal: closing it is the server's to allow (its
  // screen runtime checks control there, REQ-020); this computer's
  // capabilities are never asked for it (REQ-026 AC5, GAP-032).
  const joinedRuntime = terminalRuntime.get(id)
  if (!(joinedRuntime && joinedServerApp(joinedRuntime))) requireTerminalEnd(id, callerActorId)
  const logger = getOrCreateLogger(id)
  logger.flush()
  removeLogger(id)
  const local = terminalRuntime.get(id) === LOCAL_RUNTIME_ID
  runtimeForTerminal(id)?.process.kill(id)
  cleanupTerminal(id)
  // A killed shell sends no exit of its own: any joined screen showing it is told.
  if (local) terminalHub.exit(id, -1)
}

/** End an actor's PTY without closing its panel. The renderer receives the
 * normal exit event, so its xterm buffer stays mounted and gains the visible
 * process-ended line. Capability authorization belongs to actorLifecycle. */
export function terminateTerminalActorProcess(actorId: string): boolean {
  for (const [terminalId, sessionKey] of terminalActorSessions) {
    if (actorStore.actorForSession(sessionKey)?.id !== actorId) continue
    return finishTerminalWorkerProcess(terminalId)
  }
  return false
}

/** Main-only worker teardown, including after actor bindings have been removed. */
export function finishTerminalWorkerProcess(terminalId: string): boolean {
  const runtime = runtimeForTerminal(terminalId)
  if (!runtime) return false
  const ownerWindowId = terminalOwners.get(terminalId)
  const logger = getOrCreateLogger(terminalId)
  logger.flush()
  removeLogger(terminalId)
  const local = terminalRuntime.get(terminalId) === LOCAL_RUNTIME_ID
  runtime.process.kill(terminalId)
  cleanupTerminal(terminalId)
  if (local) terminalHub.exit(terminalId, -1)
  if (ownerWindowId != null) {
    sendToWindow(ownerWindowId, TERMINAL_DATA, terminalId, '\r\n[Process ended]\r\n')
    sendToWindow(ownerWindowId, TERMINAL_EXIT, terminalId, -1)
  }
  return true
}

export function registerHandlers(): void {
  // Complete/abandon in-flight terminal transfers when a window closes so a
  // running PTY's ownership follows the panel instead of orphaning on a dead window.
  onWindowClosed(handleWindowClosedTerminalTransfers)

  // Reclaim a closed/crashed window's WebGL context grants — its renderer can no
  // longer release them, and a leaked grant would permanently shrink the budget.
  onWindowClosed(reclaimWindowWebglGrants)

  ipcMain.handle(PANEL_TRANSFER_ACK, async (_event, ptyId?: string) => {
    if (ptyId) acknowledgeTerminalTransfer(ptyId)
  })

  // Process-wide WebGL context budget (keyed by the sender window + panel).
  ipcMain.handle(WEBGL_REQUEST_GRANT, (event, panelId: string): boolean => {
    const win = windowFromEvent(event)
    if (!win || typeof panelId !== 'string' || !panelId) return false
    return requestWebglGrant(win.id, panelId)
  })

  ipcMain.handle(WEBGL_RELEASE_GRANT, (event, panelId: string): void => {
    const win = windowFromEvent(event)
    if (win && typeof panelId === 'string' && panelId) releaseWebglGrant(win.id, panelId)
  })

  // A first-party failure (no shell, no pty, a refused cwd) leaves with its
  // message ref; the one renderer caller shows it through `errorMessage`.
  ipcMain.handle(
    TERMINAL_CREATE,
    tagErrors(async (event: Electron.IpcMainInvokeEvent, options: {
      cols: number
      rows: number
      cwd?: string
      shell?: string
      workspaceId?: string
      panelId?: string
      placementGroupId?: string
      callerActorId?: string
      requestedActorName?: string
      spawnedAgent?: boolean
      codingAgentLaunch?: CodingAgentLaunch
    }): Promise<string> => {
      const win = windowFromEvent(event)
      const windowId = win?.id ?? -1
      return spawnTerminal(options, windowId)
    }),
  )

  ipcMain.handle(TERMINAL_ATTACH, async (event, workspaceId: unknown, panelId: unknown) => {
    if (typeof workspaceId !== 'string' || typeof panelId !== 'string') return null
    const win = windowFromEvent(event)
    if (!win) return null
    return attachTerminal(workspaceId, panelId, win.id)
  })

  ipcMain.handle(TERMINAL_WRITE, async (_event, terminalId: string, data: string, byPerson?: unknown) => {
    // Always-On Server REQ-020 AC2: a person's keys in this app's window on a
    // folder another screen controls reach nothing (the window refuses them
    // too; this holds when a renderer path doesn't). The agent's typing does.
    const context = terminalContexts.get(terminalId)
    if (byPerson === true && context && !personMayType(context.workspaceId)) {
      log.debug('[terminal] keys typed into %s refused: another screen is in control', terminalId)
      return
    }
    writeTerminal(terminalId, data)
  })

  ipcMain.handle(TERMINAL_RESIZE, async (_event, terminalId: string, cols: number, rows: number) => {
    resizeTerminal(terminalId, cols, rows)
  })

  ipcMain.handle(TERMINAL_KILL, async (
    _event,
    terminalId: string,
    callerActorId = HUMAN_PROCESS_SESSION_KEY,
  ) => {
    killTerminal(terminalId, callerActorId)
  })

  ipcMain.handle(TERMINAL_SET_VISIBILITY, async (_event, terminalId: string, visible: boolean) => {
    runtimeForTerminal(terminalId)?.process.setVisibility(terminalId, visible)
  })

  ipcMain.handle(TERMINAL_CLIPBOARD_WRITE, async (_event, text: string): Promise<void> => {
    if (typeof text !== 'string') {
      log.warn('[terminal] rejected non-string clipboard write payload')
      return
    }
    clipboard.writeText(text)
  })

  ipcMain.handle(TERMINAL_CLIPBOARD_READ, (event): string => {
    if (!windowFromEvent(event) || event.senderFrame !== event.sender.mainFrame) return ''
    return clipboard.readText()
  })

  ipcMain.handle(TERMINAL_GET_CWD, async (_event, ptyId: string): Promise<string | null> => {
    const runtime = runtimeForTerminal(ptyId)
    if (!runtime) return null
    return runtime.process.getCwd(ptyId)
  })

  // Scrollback/log file names are derived from ids supplied by the renderer
  // (and, on restore, from hand-editable session.json) and joined into log-dir
  // paths. Accept only a plain single-segment file name so a crafted id cannot
  // escape the log directory via path separators or dot-dot.
  function isSafeLogFileId(id: unknown): id is string {
    return (
      typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 256 &&
      !id.includes('/') &&
      !id.includes('\\') &&
      !id.includes('\0') &&
      id !== '.' &&
      id !== '..'
    )
  }

  ipcMain.handle(TERMINAL_LOG_READ, async (_event, terminalId: string): Promise<string | null> => {
    if (!isSafeLogFileId(terminalId)) {
      log.warn('[terminal] rejected unsafe terminal id for log read: %s', String(terminalId))
      return null
    }
    if (keyOfJoinedTerminal(terminalId)) return null
    const { TerminalLogger } = await import('./terminalLogger')
    const logDir = TerminalLogger.getLogDir()
    const scrollbackPath = path.join(logDir, `${terminalId}.scrollback`)
    try {
      const data = await fs.readFile(scrollbackPath, 'utf-8')
      if (data) return data
    } catch { /* fall through to raw log */ }

    const existing = getOrCreateLogger(terminalId)
    const data = existing.readAll()
    if (!terminalRuntime.has(terminalId)) {
      removeLogger(terminalId)
    }
    return data || null
  })

  ipcMain.handle(TERMINAL_SCROLLBACK_SAVE, async (_event, ptyId: string, content: string): Promise<void> => {
    if (!isSafeLogFileId(ptyId)) {
      log.warn('[terminal] rejected unsafe terminal id for scrollback save: %s', String(ptyId))
      return
    }
    if (keyOfJoinedTerminal(ptyId)) return
    const { TerminalLogger } = await import('./terminalLogger')
    const logDir = TerminalLogger.getLogDir()
    await fs.mkdir(logDir, { recursive: true })
    await fs.writeFile(path.join(logDir, `${ptyId}.scrollback`), content, 'utf-8')
  })
}

/**
 * Tear down all terminals on app quit. Local terminals now live in the local
 * runtime daemon subprocess, so disposing the runtime connections sends each
 * daemon SIGTERM and closes its stdin — its ProcessHost then group-kills its ptys
 * (reaping dev servers/watchers) and exits. Remote daemons are torn down the same
 * way. Fire-and-forget: quit must not block on a remote socket.
 */
export function killAllTerminals(): void {
  shuttingDown = true
  // A move in flight has nowhere to go: drop its held output and its fallback.
  for (const state of transferStates.values()) clearTimeout(state.timer)
  transferStates.clear()
  disposeAllLoggers()
  void runtimes.disposeAll()
  terminalOwners.clear()
  terminalContexts.clear()
  terminalRuntime.clear()
}

export { flushAllLoggers }
