// =============================================================================
// Coding-agent runs, kept by the server app's main (Always-On Server REQ-007
// AC1, AC3; Spec §7.3).
//
// A run is recorded here when its terminal starts, whoever started it (a
// window, or the agent with nobody at a screen: ipc/terminal.ts
// `spawnTerminal`), and its end, its agent's state and its recent output
// follow that terminal. Every `cate.codingAgent.*` method is answered from
// this record, with or without a window; a window shows a copy of each run
// (`mirror`), so closing it loses nothing and opening one shows what ran while
// nobody was there.
//
// Everything that needs the app comes in through `CodingAgentDeps`, so the
// driver is tested with no Electron and no renderer.
// =============================================================================

import {
  MAX_CONCURRENT_CODING_AGENTS,
  codingAgentDisplayName,
  codingAgentSupportsFollowUp,
  deriveCodingAgentRunStatus,
  parseCodingAgentId,
  type CodingAgentLaunch,
  type CodingAgentRun,
  type CodingAgentRunSnapshot,
  type CodingAgentRunStatus,
} from '../../shared/codingAgentRuns'
import {
  actionableCodingAgentRunIds,
  changedCodingAgentRunIds,
  codingAgentWaitMs,
  compactCodingAgentSnapshot,
} from '../../shared/codingAgentWait'
import type { AgentId } from '../../shared/agents'
import type { AgentHookEventKind } from '../../shared/agentHooks'
import type { AgentState } from '../../shared/types'

export type CodingAgentOutcome = { ok: true; result: unknown } | { ok: false; error: string }

/** How much of a run's output is kept for `inspect` and a failure's reason. */
const OUTPUT_KEPT = 4_000

interface RunEntry {
  workspaceId: string
  run: CodingAgentRun
  cwd: string
  ptyId?: string
  started: boolean
  alive: boolean
  agentState?: AgentState
  agentPresent: boolean
  /** The program in the terminal asked for bracketed paste (a follow-up is framed as a paste). */
  bracketed: boolean
  output: string
}

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

function lastLines(output: string): string {
  return output.replace(ESCAPES, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/** The agent's state a hook event says (the same reading a window's terminal makes). */
function stateAfter(kind: AgentHookEventKind): AgentState {
  return kind === 'turn-start' || kind === 'turn-resume' ? 'running' : 'waitingForInput'
}

export function createCodingAgentRunBook() {
  const entries = new Map<string, RunEntry>()
  const byPty = new Map<string, string>()
  const listeners = new Set<(workspaceId: string, run: CodingAgentRun) => void>()
  const key = (workspaceId: string, runId: string) => `${workspaceId}\0${runId}`
  const changed = (entry: RunEntry) => { for (const listener of [...listeners]) listener(entry.workspaceId, entry.run) }
  const ofPanel = (workspaceId: string, panelId: string) =>
    [...entries.values()].find(entry => entry.workspaceId === workspaceId && entry.run.panelId === panelId)

  function output(ptyId: string, data: string): void {
    const entry = entries.get(byPty.get(ptyId) ?? '')
    if (!entry) return
    if (data.includes('\x1b[?2004h')) entry.bracketed = true
    if (data.includes('\x1b[?2004l')) entry.bracketed = false
    entry.output = (entry.output + data).slice(-OUTPUT_KEPT * 2)
  }

  return {
    /** A coding agent's terminal started (`launch` is its one-shot task). */
    started(start: { workspaceId: string; panelId: string; ptyId: string; cwd: string; launch: CodingAgentLaunch; now: number; output?: string }): void {
      const { launch } = start
      const entry: RunEntry = {
        workspaceId: start.workspaceId,
        run: {
          id: launch.runId, agentId: launch.agentId, panelId: start.panelId, ownerPanelId: launch.ownerPanelId,
          prompt: launch.prompt, createdAt: start.now, background: launch.background !== false,
          ...(launch.title ? { title: launch.title } : {}),
          ...(launch.worktreeId ? { worktreeId: launch.worktreeId } : {}),
          ...(launch.ownsWorktree ? { ownsWorktree: true } : {}),
        },
        cwd: start.cwd, ptyId: start.ptyId, started: true, alive: true, agentPresent: false, bracketed: false, output: '',
      }
      entries.set(key(start.workspaceId, launch.runId), entry)
      byPty.set(start.ptyId, key(start.workspaceId, launch.runId))
      // What it said before its start was known here (a CLI that fails at once says why).
      if (start.output) output(start.ptyId, start.output)
      changed(entry)
    },
    /** A terminal started in a run's panel after a restart (its agent resumed there). */
    terminalStarted(workspaceId: string, panelId: string, ptyId: string): void {
      const entry = ofPanel(workspaceId, panelId)
      if (!entry || entry.run.endedAt || entry.run.stoppedAt || entry.alive) return
      entry.ptyId = ptyId
      entry.alive = true
      byPty.set(ptyId, key(workspaceId, entry.run.id))
      changed(entry)
    },
    output,
    ended(ptyId: string, exitCode: number, now: number): void {
      const entry = entries.get(byPty.get(ptyId) ?? '')
      byPty.delete(ptyId)
      if (!entry || entry.ptyId !== ptyId) return
      entry.alive = false
      if (!entry.run.stoppedAt) entry.run = { ...entry.run, endedAt: now, exitCode }
      changed(entry)
    },
    agentEvent(ptyId: string, kind: AgentHookEventKind): void {
      const entry = entries.get(byPty.get(ptyId) ?? '')
      if (!entry) return
      entry.agentPresent = true
      const state = stateAfter(kind)
      if (state === entry.agentState) return
      entry.agentState = state
      changed(entry)
    },
    update(workspaceId: string, runId: string, patch: Partial<CodingAgentRun>): void {
      const entry = entries.get(key(workspaceId, runId))
      if (!entry) return
      entry.run = { ...entry.run, ...patch }
      changed(entry)
    },
    /** Runs a window saved before this app last started, added once (a run known here wins). */
    hydrate(workspaceId: string, runs: Array<{ run: CodingAgentRun; cwd: string }>): void {
      for (const { run, cwd } of runs) {
        if (entries.has(key(workspaceId, run.id))) continue
        entries.set(key(workspaceId, run.id), { workspaceId, run, cwd, started: true, alive: false, agentPresent: false, bracketed: false, output: '' })
      }
    },
    get: (workspaceId: string, runId: string) => entries.get(key(workspaceId, runId)),
    list: (workspaceId: string) => [...entries.values()].filter(entry => entry.workspaceId === workspaceId),
    subscribe(listener: (workspaceId: string, run: CodingAgentRun) => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    clear(): void { entries.clear(); byPty.clear() },
  }
}

export type CodingAgentRunBook = ReturnType<typeof createCodingAgentRunBook>

/** This app's one record of coding-agent runs. */
export const codingAgentRunBook: CodingAgentRunBook = createCodingAgentRunBook()

export interface WorktreeReview {
  branch: string
  baseBranch: string
  canApply: boolean
  message?: string
  [more: string]: unknown
}

export interface CodingAgentCall {
  /** The calling agent, recorded as the creator of a run's terminal. */
  actorId?: string
  /** With a window open: that window draws the new run's terminal (and makes its new worktree). */
  createInWindow?(args: Record<string, unknown>): Promise<CodingAgentOutcome | null>
}

export interface CodingAgentDeps {
  book: CodingAgentRunBook
  /** The runs a window saved for this workspace, read once (a restart keeps them). */
  saved(workspaceId: string): Promise<Array<{ run: CodingAgentRun; cwd: string }>>
  /** The workspace's folder locator, null when unknown. */
  workspaceRoot(workspaceId: string): string | null
  /** The workspace's registered worktrees (id and checkout locator). */
  worktrees(workspaceId: string): Promise<Array<{ id: string; path: string }>>
  /**
   * With no window: make a new branch and its worktree for a run, and save it
   * with the workspace (a window opened later shows it). Throws when git fails.
   */
  newWorktree(workspaceId: string, root: string, name: string, baseRef?: string): Promise<{ id: string; path: string }>
  /** A window of the app is open: it draws a new run's terminal (and makes its new worktree). */
  windowOpen(): boolean
  /** Start a run's terminal with nobody at a screen and place its panel in the workspace. */
  launch(workspaceId: string, start: { cwd: string; launch: CodingAgentLaunch; creatorActorId?: string }): Promise<{ panelId: string }>
  /** The agent CLI to run in `cwd` (the preferred one, or the first that reports its state), else an error code. */
  resolveAgent(workspaceId: string, cwd: string, preferred: AgentId | ''): Promise<AgentId | { error: string }>
  write(ptyId: string, data: string): Promise<boolean>
  kill(ptyId: string): void
  git: {
    review(workspaceId: string, root: string, worktree: string): Promise<WorktreeReview>
    merge(workspaceId: string, root: string, branch: string, base: string): Promise<{ ok: true } | { ok: false; message: string }>
    /** Remove the worktree and its branch. */
    discard(workspaceId: string, root: string, worktree: string): Promise<void>
  }
  /** A discarded run's worktree is gone: windows drop it from the workspace, and it is dropped from the saved one. */
  worktreeRemoved(workspaceId: string, worktree: { id: string; path: string }): void
  newId(): string
  now(): number
  text: { exited(detail: string): string; failed(detail: string): string; worktreeFailed(detail: string): string }
}

const ACTIVE: ReadonlySet<CodingAgentRunStatus> = new Set(['starting', 'working', 'waiting'])

export function createCodingAgentDriver(deps: CodingAgentDeps) {
  const { book } = deps
  const stoppedOwners = new Set<string>()
  const loaded = new Map<string, Promise<void>>()
  const creating = new Map<string, Promise<void>>()

  function load(workspaceId: string): Promise<void> {
    let pending = loaded.get(workspaceId)
    if (!pending) {
      pending = deps.saved(workspaceId).then(runs => book.hydrate(workspaceId, runs)).catch(() => {})
      loaded.set(workspaceId, pending)
    }
    return pending
  }

  function snapshot(entry: RunEntry): CodingAgentRunSnapshot {
    const { run } = entry
    const status = deriveCodingAgentRunStatus(run, {
      terminalStarted: entry.started, terminalAlive: entry.alive, terminalFailed: false,
      agentState: entry.agentState, agentPresent: entry.agentPresent || entry.alive,
    })
    const output = lastLines(entry.output)
    const lines = output.split('\n').map(line => line.trim()).filter(Boolean).reverse()
    const lastLine = lines[0]
    const diagnostic = lines.find(line => !/^\[Process exited with code \d+\]$/.test(line))
    const failureReason = status === 'failed'
      ? deps.text.exited(`${run.exitCode ?? '?'}${diagnostic ? `: ${diagnostic}` : ''}`).slice(0, 500)
      : undefined
    return {
      ...run, status, agentName: codingAgentDisplayName(run.agentId), cwd: entry.cwd, alive: entry.alive,
      followUpSupported: codingAgentSupportsFollowUp(run.agentId),
      ...(lastLine ? { statusLine: lastLine.slice(0, 200) } : {}),
      ...(failureReason ? { failureReason } : {}),
    }
  }

  const owned = (workspaceId: string, ownerPanelId: string) =>
    book.list(workspaceId).filter(entry => entry.run.ownerPanelId === ownerPanelId)
      .sort((a, b) => a.run.createdAt - b.run.createdAt)

  function find(workspaceId: string, ownerPanelId: string, runId: string): RunEntry | undefined {
    const entry = book.get(workspaceId, runId)
    return entry?.run.ownerPanelId === ownerPanelId ? entry : undefined
  }

  function requested(workspaceId: string, ownerPanelId: string, raw: unknown): CodingAgentRunSnapshot[] | { error: string } {
    if (raw !== undefined && !Array.isArray(raw)) return { error: 'runIds-must-be-an-array' }
    if (raw === undefined) return owned(workspaceId, ownerPanelId).map(snapshot)
    const snapshots: CodingAgentRunSnapshot[] = []
    for (const id of raw as unknown[]) {
      if (typeof id !== 'string') return { error: 'invalid-run-id' }
      const entry = find(workspaceId, ownerPanelId, id)
      if (!entry) return { error: 'coding-agent-not-found' }
      snapshots.push(snapshot(entry))
    }
    return snapshots
  }

  function wait(workspaceId: string, ownerPanelId: string, rawRunIds: unknown, timeoutMs: number, rawBaseline: unknown): Promise<CodingAgentOutcome> {
    const initial = requested(workspaceId, ownerPanelId, rawRunIds)
    if ('error' in initial) return Promise.resolve({ ok: false, error: initial.error })
    // With no runs named, only live work is watched: finished runs mustn't end every wait at once.
    const watched = rawRunIds === undefined ? initial.filter(run => ACTIVE.has(run.status)) : initial
    if (watched.length === 0) return Promise.resolve({ ok: true, result: { timedOut: false, changedRunIds: [], runs: [] } })
    const supplied = rawBaseline && typeof rawBaseline === 'object' ? rawBaseline as Record<string, unknown> : null
    const actionable = supplied ? [] : actionableCodingAgentRunIds(watched)
    if (actionable.length > 0) {
      return Promise.resolve({ ok: true, result: { timedOut: false, changedRunIds: actionable, runs: watched.map(compactCodingAgentSnapshot) } })
    }
    const ids = watched.map(run => run.id)
    const baseline = new Map(watched.map(run => [run.id, typeof supplied?.[run.id] === 'string' ? supplied[run.id] as CodingAgentRunStatus : run.status] as const))
    return new Promise(resolve => {
      let unsubscribe = () => {}
      const finish = (outcome: CodingAgentOutcome) => { clearTimeout(timer); unsubscribe(); resolve(outcome) }
      const check = () => {
        const runs = requested(workspaceId, ownerPanelId, ids)
        if ('error' in runs) return finish({ ok: false, error: runs.error })
        const changedRunIds = changedCodingAgentRunIds(baseline, runs)
        for (const run of runs) baseline.set(run.id, run.status)
        if (changedRunIds.length > 0) finish({ ok: true, result: { timedOut: false, changedRunIds, runs: runs.map(compactCodingAgentSnapshot) } })
      }
      const timer = setTimeout(() => {
        const runs = requested(workspaceId, ownerPanelId, ids)
        finish('error' in runs ? { ok: false, error: runs.error } : { ok: true, result: { timedOut: true, changedRunIds: [], runs: runs.map(compactCodingAgentSnapshot) } })
      }, timeoutMs)
      unsubscribe = book.subscribe(changedWorkspace => { if (changedWorkspace === workspaceId) check() })
      check()
    })
  }

  function stopEntry(entry: RunEntry): boolean {
    const wasAlive = entry.alive
    if (entry.ptyId && entry.alive) deps.kill(entry.ptyId)
    entry.alive = false
    if (entry.run.stoppedAt && !wasAlive) return false
    book.update(entry.workspaceId, entry.run.id, entry.run.stoppedAt ? {} : { stoppedAt: deps.now() })
    return true
  }

  async function create(workspaceId: string, ownerPanelId: string, args: Record<string, unknown>, ctx: CodingAgentCall): Promise<CodingAgentOutcome> {
    const ownerKey = `${workspaceId}\0${ownerPanelId}`
    if (stoppedOwners.has(ownerKey)) return { ok: false, error: 'mission-deleted' }
    const active = owned(workspaceId, ownerPanelId).map(snapshot).filter(run => ACTIVE.has(run.status))
    if (active.length >= MAX_CONCURRENT_CODING_AGENTS) return { ok: false, error: 'coding-agent-limit' }
    // A window draws the run's terminal (and makes a new worktree); its terminal is recorded here when it starts.
    if (deps.windowOpen() && ctx.createInWindow) {
      const drawn = await ctx.createInWindow(args)
      if (drawn) return drawn
      // No window could take it (the caller's went away): main starts it.
    }

    const requestedAgent = args.agentId === undefined ? '' : parseCodingAgentId(args.agentId)
    if (requestedAgent === null) return { ok: false, error: 'unsupported-agent' }
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
    const requestedTitle = typeof args.title === 'string' ? args.title.trim() : ''
    if (!prompt) return { ok: false, error: 'prompt-required' }
    if (requestedTitle.length > 80) return { ok: false, error: 'title-too-long' }
    if (prompt.includes('\0')) return { ok: false, error: 'invalid-prompt' }
    if (prompt.length > 50_000) return { ok: false, error: 'prompt-too-long' }
    if (args.worktreeId && args.newWorktree) return { ok: false, error: 'choose-worktreeId-or-newWorktree' }
    const root = deps.workspaceRoot(workspaceId)
    if (!root) return { ok: false, error: 'workspace-not-found' }
    let cwd = root
    let worktreeId: string | undefined
    let made: { id: string; path: string } | undefined
    if (typeof args.worktreeId === 'string') {
      const worktree = (await deps.worktrees(workspaceId)).find(candidate => candidate.id === args.worktreeId)
      if (!worktree) return { ok: false, error: 'worktree-not-registered' }
      cwd = worktree.path
      worktreeId = worktree.id
    }
    const newWorktree = typeof args.newWorktree === 'string' ? args.newWorktree.trim() : ''
    if (newWorktree) {
      // Made here with nobody at a screen (REQ-007 AC3): the run owns it, so discard removes it.
      try {
        made = await deps.newWorktree(workspaceId, root, newWorktree, typeof args.baseRef === 'string' ? args.baseRef : undefined)
      } catch (error) {
        return { ok: false, error: deps.text.worktreeFailed(error instanceof Error ? error.message : String(error)) }
      }
      cwd = made.path
      worktreeId = made.id
    }
    /** A run that doesn't start leaves no worktree of its own behind. */
    const refuse = async (error: string): Promise<CodingAgentOutcome> => {
      if (made) {
        await deps.git.discard(workspaceId, root, made.path).catch(() => {})
        deps.worktreeRemoved(workspaceId, made)
      }
      return { ok: false, error }
    }
    const agent = await deps.resolveAgent(workspaceId, cwd, requestedAgent)
    if (typeof agent !== 'string') return refuse(agent.error)
    if (stoppedOwners.has(ownerKey)) return refuse('mission-deleted')
    const launch: CodingAgentLaunch = {
      runId: deps.newId(), agentId: agent, title: requestedTitle || prompt.replace(/\s+/g, ' ').slice(0, 54),
      prompt, ownerPanelId, ownsWorktree: !!made, background: args.background !== false,
      ...(worktreeId ? { worktreeId } : {}),
    }
    try {
      await deps.launch(workspaceId, { cwd, launch, creatorActorId: typeof args.creatorActorId === 'string' ? args.creatorActorId : ctx.actorId })
    } catch (error) {
      await refuse('')
      throw error
    }
    const entry = book.get(workspaceId, launch.runId)
    if (!entry) return refuse('panel-creation-failed')
    return { ok: true, result: compactCodingAgentSnapshot(snapshot(entry)) }
  }

  async function isolated(workspaceId: string, ownerPanelId: string, runId: string): Promise<{ entry: RunEntry; root: string; worktree: { id: string; path: string } } | { error: string }> {
    const entry = find(workspaceId, ownerPanelId, runId)
    if (!entry) return { error: 'coding-agent-not-found' }
    if (!entry.run.worktreeId) return { error: 'coding-agent-not-isolated' }
    const root = deps.workspaceRoot(workspaceId)
    if (!root) return { error: 'workspace-not-found' }
    const worktree = (await deps.worktrees(workspaceId)).find(candidate => candidate.id === entry.run.worktreeId)
      ?? { id: entry.run.worktreeId, path: entry.cwd }
    return { entry, root, worktree }
  }

  const failed = (error: unknown) => deps.text.failed(error instanceof Error ? error.message : String(error))

  /** Answer `cate.codingAgent.<name>` for the caller panel `ownerPanelId`. */
  async function answer(workspaceId: string, ownerPanelId: string, name: string, args: Record<string, unknown>, ctx: CodingAgentCall = {}): Promise<CodingAgentOutcome> {
    if (!ownerPanelId) return { ok: false, error: 'mission-owner-required' }
    await load(workspaceId)
    if (name === 'stopAll') {
      stoppedOwners.add(`${workspaceId}\0${ownerPanelId}`)
      let stopped = 0
      for (const entry of owned(workspaceId, ownerPanelId)) if (!entry.run.endedAt && stopEntry(entry)) stopped++
      return { ok: true, result: { stopped } }
    }
    if (name === 'create') {
      // One create at a time per caller, so the limit counts a run that is still starting.
      const ownerKey = `${workspaceId}\0${ownerPanelId}`
      const created = (creating.get(ownerKey) ?? Promise.resolve()).then(() => create(workspaceId, ownerPanelId, args, ctx))
      const settled = created.then(() => {}, () => {})
      creating.set(ownerKey, settled)
      void settled.then(() => { if (creating.get(ownerKey) === settled) creating.delete(ownerKey) })
      return created
    }
    if (name === 'list') return { ok: true, result: owned(workspaceId, ownerPanelId).map(entry => compactCodingAgentSnapshot(snapshot(entry))) }
    if (name === 'wait') return wait(workspaceId, ownerPanelId, args.runIds, codingAgentWaitMs(args.timeoutSeconds), args.baselineStatuses)
    const runId = typeof args.runId === 'string' ? args.runId : ''
    if (!runId) return { ok: false, error: 'runId-required' }
    const entry = find(workspaceId, ownerPanelId, runId)
    const current = () => { const now = book.get(workspaceId, runId); return now ? compactCodingAgentSnapshot(snapshot(now)) : null }
    switch (name) {
      case 'inspect': {
        if (!entry) return { ok: false, error: 'coding-agent-not-found' }
        return { ok: true, result: { ...compactCodingAgentSnapshot(snapshot(entry)), recentOutput: lastLines(entry.output).slice(-OUTPUT_KEPT) } }
      }
      case 'stop': {
        if (!entry) return { ok: false, error: 'coding-agent-not-found' }
        stopEntry(entry)
        return { ok: true, result: current() }
      }
      case 'send': {
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
        if (!entry) return { ok: false, error: 'coding-agent-not-found' }
        if (!prompt) return { ok: false, error: 'prompt-required' }
        if (entry.run.stoppedAt) return { ok: false, error: 'coding-agent-stopped' }
        if (!codingAgentSupportsFollowUp(entry.run.agentId)) return { ok: false, error: 'coding-agent-follow-up-unsupported' }
        // Framed as the window's own paste would frame it (terminalDriver.ts submitTerminalText).
        const body = prompt.replace(/\r?\n/g, '\r')
        const paste = entry.bracketed ? `\x1b[200~${body.replaceAll('\x1b[201~', '')}\x1b[201~` : body
        if (!entry.ptyId || !entry.alive || !(await deps.write(entry.ptyId, paste)) || !(await deps.write(entry.ptyId, '\r'))) {
          return { ok: false, error: 'coding-agent-not-ready' }
        }
        book.update(workspaceId, runId, { followUps: [...(entry.run.followUps ?? []), { prompt, sentAt: deps.now() }] })
        return { ok: true, result: current() }
      }
      case 'review':
      case 'apply':
      case 'keep':
      case 'discard': {
        const found = await isolated(workspaceId, ownerPanelId, runId)
        if ('error' in found) return { ok: false, error: found.error }
        const status = snapshot(found.entry).status
        if (name !== 'review' && status !== 'ready') return { ok: false, error: 'coding-agent-not-ready' }
        try {
          if (name === 'review') {
            const review = await deps.git.review(workspaceId, found.root, found.worktree.path)
            return { ok: true, result: { ...current(), review: { ...review, messageRef: undefined } } }
          }
          if (name === 'keep') {
            book.update(workspaceId, runId, { keptAt: deps.now() })
            return { ok: true, result: current() }
          }
          if (name === 'apply') {
            if (found.entry.run.appliedToBranch) return { ok: false, error: 'coding-agent-already-applied' }
            const review = await deps.git.review(workspaceId, found.root, found.worktree.path)
            if (!review.canApply) return { ok: false, error: review.message ?? 'coding-agent-not-ready-to-apply' }
            const merged = await deps.git.merge(workspaceId, found.root, review.branch, review.baseBranch)
            if (!merged.ok) return { ok: false, error: merged.message }
            book.update(workspaceId, runId, { appliedAt: deps.now(), appliedToBranch: review.baseBranch })
            return { ok: true, result: current() }
          }
          if (!found.entry.run.ownsWorktree) return { ok: false, error: 'worker-does-not-own-worktree' }
          try {
            await deps.git.discard(workspaceId, found.root, found.worktree.path)
          } finally {
            book.update(workspaceId, runId, { worktreeId: undefined, ownsWorktree: false })
            deps.worktreeRemoved(workspaceId, found.worktree)
          }
          return { ok: true, result: current() }
        } catch (error) {
          return { ok: false, error: failed(error) }
        }
      }
    }
    return { ok: false, error: 'unsupported' }
  }

  /** The run shown in a panel, for a window's copy. */
  const runOfPanel = (workspaceId: string, panelId: string) =>
    book.list(workspaceId).find(entry => entry.run.panelId === panelId)?.run

  /** Status of each run a window's panel shows, as `cate.codingAgent.list` would say it. */
  const statusOf = (workspaceId: string, runId: string): CodingAgentRunStatus | undefined => {
    const entry = book.get(workspaceId, runId)
    return entry ? snapshot(entry).status : undefined
  }

  /** The panel of a caller's run, for the permission gates. */
  const panelOfRun = (workspaceId: string, ownerPanelId: string, runId: string) => find(workspaceId, ownerPanelId, runId)?.run.panelId

  /** A person's choice on a run's card in a window (applied, kept, worktree discarded), kept here like the agent's. */
  function markFromWindow(workspaceId: string, panelId: string, mark: 'applied' | 'kept' | 'discarded', branch?: string): boolean {
    const run = runOfPanel(workspaceId, panelId)
    if (!run) return false
    book.update(workspaceId, run.id, mark === 'applied' ? { appliedAt: deps.now(), appliedToBranch: branch }
      : mark === 'kept' ? { keptAt: deps.now() } : { worktreeId: undefined, ownsWorktree: false })
    return true
  }

  return { answer, runOfPanel, statusOf, panelOfRun, markFromWindow, load }
}

export type CodingAgentDriver = ReturnType<typeof createCodingAgentDriver>
