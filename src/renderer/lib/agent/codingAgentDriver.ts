import { englishT } from '../../../shared/i18n'
import { useWorkspaceConfigStore, workspaceConfigFor } from '../../stores/workspaceConfigStore'
import { useAppStore } from '../../stores/appStore'
import { useStatusStore } from '../../stores/statusStore'
import { terminalRegistry } from '../terminal/terminalRegistry'
import { terminalBufferTail } from '../terminal/terminalBuffer'
import { placementForBackgroundPanel } from '../workspace/canvasAccess'
import { parseLocator, formatLocator } from '../../../shared/runtimeLocator'
import { pathKey } from '../../../shared/pathUtils'
import {
  createWorktreeForWorkspace,
  discardCreatedWorktreeForWorkspace,
} from '../../stores/useWorktreeActions'
import {
  codingAgentDisplayName,
  codingAgentSupportsFollowUp,
  deriveCodingAgentRunStatus,
  parseCodingAgentId,
  type CodingAgentRun,
  type CodingAgentRunSnapshot,
  type CodingAgentRunStatus,
} from '../../../shared/codingAgentRuns'
import { AgentCliHookError, resolveDriverAgentCli } from './agentCliHooks'
import { untaggedText } from '../../../shared/i18n/messageError'
import type { AgentId } from '../../../shared/agents'
import { compactCodingAgentSnapshot } from '../../../shared/codingAgentWait'

/** A window draws a run main asked it to start (main keeps the run: workspaceModel/codingAgentRuns.ts). */
export type CodingAgentOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: string }

function workspace(workspaceId: string) {
  return useAppStore.getState().workspaces.find((candidate) => candidate.id === workspaceId)
}

function runPanel(workspaceId: string, ownerPanelId: string, runId: string) {
  const ws = workspace(workspaceId)
  return Object.values(ws?.panels ?? {}).find((panel) =>
    panel.codingAgentRun?.id === runId &&
    panel.codingAgentRun.ownerPanelId === ownerPanelId,
  )
}

function terminalText(panelId: string, maxChars = 4_000): string {
  const terminal = terminalRegistry.getEntry(panelId)?.terminal
  return terminal ? terminalBufferTail(terminal, maxChars) : ''
}

export function codingAgentRunStatus(workspaceId: string, panelId: string, run: CodingAgentRun, status = useStatusStore.getState()): CodingAgentRunStatus {
  const failure = terminalRegistry.getFailure(panelId)
  const entry = terminalRegistry.getEntry(panelId)
  const runtime = entry?.ptyId
    ? status.workspaces[workspaceId]?.terminals[entry.ptyId]
    : undefined
  return deriveCodingAgentRunStatus(run, {
    terminalStarted: entry !== undefined,
    terminalAlive: entry?.alive === true,
    terminalFailed: failure !== null,
    agentState: runtime?.agentState,
    agentPresent: runtime?.agentPresent === true || Boolean(runtime?.agentName),
  })
}

export function codingAgentSnapshot(
  workspaceId: string,
  ownerPanelId: string,
  runId: string,
): CodingAgentRunSnapshot | null {
  const panel = runPanel(workspaceId, ownerPanelId, runId)
  const run = panel?.codingAgentRun
  if (!panel || !run) return null
  const entry = terminalRegistry.getEntry(panel.id)
  const output = terminalText(panel.id)
  const lastLine = output.split('\n').reverse().find((line) => line.trim())?.trim()
  const status = codingAgentRunStatus(workspaceId, panel.id, run)
  const terminalFailure = terminalRegistry.getFailure(panel.id)
  const failureDiagnostic = status === 'failed'
    ? output
        .split('\n')
        .reverse()
        .map((line) => line.trim())
        .find((line) => line && !/^\[Process exited with code \d+\]$/.test(line))
    : undefined
  const failureReason = terminalFailure
    ? terminalFailure.slice(0, 500)
    : status === 'failed'
      ? `Process exited with code ${run.exitCode ?? 'unknown'}${failureDiagnostic ? `: ${failureDiagnostic}` : ''}`.slice(0, 500)
      : undefined
  return {
    ...run,
    status,
    agentName: codingAgentDisplayName(run.agentId),
    cwd: panel.cwd ?? workspace(workspaceId)?.rootPath ?? '',
    alive: entry?.alive === true,
    followUpSupported: codingAgentSupportsFollowUp(run.agentId),
    ...(lastLine ? { statusLine: lastLine.slice(0, 200) } : {}),
    ...(failureReason ? { failureReason } : {}),
  }
}

function runtimeLocatorForPath(rootLocator: string, candidate: string): string {
  const root = parseLocator(rootLocator)
  const parsed = parseLocator(candidate)
  // Worktree metadata may store a bare host path. Keep it on the workspace's
  // runtime rather than accidentally treating it as a local path.
  return formatLocator({
    runtimeId: parsed.runtimeId === 'local' ? root.runtimeId : parsed.runtimeId,
    path: parsed.path,
  })
}

function resolveTarget(
  workspaceId: string,
  args: Record<string, unknown>,
): { cwd: string; worktreeId?: string } | { error: string } {
  const ws = workspace(workspaceId)
  if (!ws?.rootPath) return { error: 'workspace-not-found' }
  const worktrees = ws.worktrees ?? []
  const requested = typeof args.worktreeId === 'string' ? args.worktreeId : undefined
  if (requested) {
    const worktree = worktrees.find((candidate) => candidate.id === requested)
    if (!worktree) return { error: 'worktree-not-registered' }
    return { cwd: runtimeLocatorForPath(ws.rootPath, worktree.path), worktreeId: worktree.id }
  }

  const origin = typeof args._cateOriginCwd === 'string' ? args._cateOriginCwd : ''
  const rootPath = parseLocator(ws.rootPath).path
  if (origin && pathKey(origin) === pathKey(rootPath)) return { cwd: ws.rootPath }
  const inherited = worktrees.find((candidate) =>
    pathKey(parseLocator(candidate.path).path) === pathKey(origin),
  )
  if (inherited) {
    return { cwd: runtimeLocatorForPath(ws.rootPath, inherited.path), worktreeId: inherited.id }
  }
  return { cwd: ws.rootPath }
}

export async function handleCodingAgentMethod(
  workspaceId: string,
  ownerPanelId: string,
  method: string,
  args: Record<string, unknown>,
): Promise<CodingAgentOutcome> {
  const name = method.slice('cate.codingAgent.'.length)
  if (!ownerPanelId) return { ok: false, error: 'mission-owner-required' }

  if (name === 'create') {
    const requestedAgentId = args.agentId === undefined ? '' : parseCodingAgentId(args.agentId)
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
    const requestedTitle = typeof args.title === 'string' ? args.title.trim() : ''
    const background = args.background !== false
    if (args.agentId !== undefined && !requestedAgentId) {
      return { ok: false, error: 'unsupported-agent' }
    }
    if (!prompt) return { ok: false, error: 'prompt-required' }
    if (requestedTitle.length > 80) return { ok: false, error: 'title-too-long' }
    if (prompt.includes('\0')) return { ok: false, error: 'invalid-prompt' }
    if (prompt.length > 50_000) return { ok: false, error: 'prompt-too-long' }
    if (args.worktreeId && args.newWorktree) {
      return { ok: false, error: 'choose-worktreeId-or-newWorktree' }
    }
    let createdWorktree: Awaited<ReturnType<typeof createWorktreeForWorkspace>> | undefined
    let createdWorktreeRootPath: string | undefined
    const newWorktreeName = typeof args.newWorktree === 'string' ? args.newWorktree : undefined
    const rollbackCreatedWorktree = async (): Promise<string | undefined> => {
      if (!createdWorktree || !newWorktreeName) return undefined
      if (!createdWorktreeRootPath) return 'workspace-not-found'
      try {
        await discardCreatedWorktreeForWorkspace(
          createdWorktreeRootPath,
          workspaceId,
          newWorktreeName,
          createdWorktree,
        )
        return undefined
      } catch (error) {
        return error instanceof Error ? untaggedText(error.message) : String(error)
      }
    }
    if (newWorktreeName?.trim()) {
      const ws = workspace(workspaceId)
      if (!ws?.rootPath) return { ok: false, error: 'workspace-not-found' }
      createdWorktreeRootPath = ws.rootPath
      try {
        createdWorktree = await createWorktreeForWorkspace(
          ws.rootPath,
          workspaceId,
          newWorktreeName,
          typeof args.baseRef === 'string' ? args.baseRef : undefined,
        )
        args = { ...args, worktreeId: createdWorktree.id }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? englishT('agent:codingAgentDriver.worktreeCreateFailed', { detail: String(untaggedText(error.message)) }) : 'worktree-create-failed',
        }
      }
    }
    const target = resolveTarget(workspaceId, args)
    if ('error' in target) {
      const cleanupError = await rollbackCreatedWorktree()
      return {
        ok: false,
        error: cleanupError
          ? englishT('agent:codingAgentDriver.worktreeCleanupFailed', { detail: String(target.error), cleanup: String(cleanupError) })
          : target.error,
      }
    }
    const ws = workspace(workspaceId)
    let agentId: AgentId
    try {
      await useWorkspaceConfigStore.getState().load(workspaceId)
      const agent = await resolveDriverAgentCli(target.cwd, requestedAgentId || '', {
        fallbackLocator: ws?.rootPath,
        hookConfig: workspaceConfigFor(workspaceId).terminalAgents.status,
      })
      agentId = agent.id
    } catch (error) {
      const cleanupError = await rollbackCreatedWorktree()
      const hookError = error instanceof AgentCliHookError && error.code === 'preferred-not-ready' && error.agentId && error.reason
        ? `agent-hooks-not-ready:${error.agentId}:${error.reason}: ${error.message}`
        : error instanceof AgentCliHookError && error.code === 'none-ready'
          ? `agent-hooks-not-ready:none:not-reporting: ${error.message}`
          : error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        error: cleanupError
          ? englishT('agent:codingAgentDriver.worktreeCleanupFailed', { detail: String(hookError), cleanup: String(cleanupError) })
          : hookError,
      }
    }


    const runId = crypto.randomUUID()
    const title = requestedTitle || prompt.replace(/\s+/g, ' ').slice(0, 54)
    const placementGroupId = target.worktreeId
      ? `coding-agent:${target.worktreeId}`
      : 'coding-agent:primary'
    const launch = {
      runId,
      agentId,
      title,
      prompt,
      ownerPanelId,
      ownsWorktree: Boolean(createdWorktree),
      background,
      ...(target.worktreeId ? { worktreeId: target.worktreeId } : {}),
    }
    const panelId = useAppStore.getState().createTerminal(
      workspaceId,
      undefined,
      undefined,
      placementForBackgroundPanel(workspaceId, placementGroupId),
      target.cwd,
      launch,
    )
    if (!panelId) return { ok: false, error: 'panel-creation-failed' }
    const store = useAppStore.getState()
    if (target.worktreeId) store.setPanelWorktreeId(workspaceId, panelId, target.worktreeId)
    // Mission workers are processes, not a React mount side effect. Starting
    // the existing terminal lifecycle here keeps them alive in inactive
    // workspaces/canvases; TerminalPanel later attaches to the same entry.
    await terminalRegistry.getOrCreate(panelId, {
      workspaceId,
      cwd: target.cwd,
      codingAgentLaunch: launch,
      placementGroupId,
    })
    const snapshot = codingAgentSnapshot(workspaceId, ownerPanelId, runId)
    return {
      ok: true,
      result: snapshot ? compactCodingAgentSnapshot(snapshot) : {
        id: runId,
        panelId,
        agentId,
        title,
        status: 'starting',
        background,
      },
    }
  }

  return { ok: false, error: 'unsupported' }
}
