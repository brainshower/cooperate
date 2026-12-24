import { cliPermissionCellByKey, cliPermissionLabels } from '../../shared/cliPermissions'
import { t, englishT } from '../../shared/i18n'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import type { SpawnCaller, SpawnedWorker } from '../../shared/teams'
import type { ActorMetadata } from '../../shared/types'
import { parseLocator } from '../../shared/runtimeLocator'
import { actorStore } from '../actorStore'
import { actorCapabilityStore } from '../actorCapabilityStore'
import { actorOperations } from '../actorOperations'
import { getSetting } from '../settingsFile'
import { getWorkspaceInfo } from '../workspaceManager'
import { runtimes } from '../runtime/runtimeManager'
import { withFileAccess } from '../runtime/withFileAccess'
import { getWindowPanels, closeWindowPanel, upsertWindowPanel } from '../windowPanels'
import { getActiveMainWindow, getWindow, listWindows } from '../windowRegistry'
import { getWorkspaceBoards } from '../boards/boardService'
import { boardOps, canRead, resolveBoardFor } from '../boards/boardOps'
import { BoardError, privateAccessError } from '../nodes/errors'
import { assembleRolePrompt, mirrorProfile, resolveSpawnRole } from '../../agent/main/profileMirror'
import { findSourceDir } from '../../agent/main/extensionInstall'
import { codingManager, type ChatReceiver } from '../../agent/main/codingManager'
import { prepareTerminalWorker, waitForTerminalWorker, writeTerminal, terminateTerminalActorProcess, finishTerminalWorkerProcess } from '../ipc/terminal'
import { dispatchCateInvoke, forwardToActiveWindow, forwardToOwner, type InvokeScope } from '../extensions/extensionHostHandlers'
import { authorizeSpawn } from './spawnAuthorization'
import { createSpawnService, teamError, type ResolvedWorker } from './spawn'
import log from '../logger'
import { parseWorkerModel, workerCommand } from './spawnRuntimeHelpers'
import { prepareWorkerTask } from './spawnTasks'
import { claimWorkerHost } from '../extensions/extensionHostReverse'
import { KeyedLock } from '../keyedLock'
import { workspaceJoinedToServerApp } from '../serve/joinedWorkspace'
import { BRAND } from '../../shared/brand'
import { notePanelCloser } from '../journal/panelClosers'
export { parseWorkerModel, workerCommand } from './spawnRuntimeHelpers'

const terminalSpawnLocks = new KeyedLock()
/** Where a sub-agent's chat events go while no window or screen shows it: nowhere (a screen that opens it joins then). */
const NOBODY_THERE: ChatReceiver = { id: -1, screen: true, isDestroyed: () => true, send: () => {} }
/** Close a worker's panel in its window; the window's change reaches every screen as intents (Always-On Server REQ-019). */
function closeWorkerPanel(_workspaceId: string, panelId: string): void {
  closeWindowPanel(panelId)
}
function nobodyAtTheApp(): boolean {
  try { return !getActiveMainWindow() && listWindows().length === 0 } catch { return false /* a registry without windows */ }
}
const invocations = new Map<string, InvokeScope>()
const sessions = new Map<string, { sessionId?: string; terminalId?: string; sessionKey?: string; workspaceId: string; panelId: string }>()
const invocationKey = (caller: SpawnCaller) => `${caller.workspaceId}\0${caller.actor.id}`
export function rememberInvocation(caller: SpawnCaller, scope: InvokeScope): void { invocations.set(invocationKey(caller), scope) }

function scopeFor(caller: SpawnCaller): InvokeScope {
  return invocations.get(invocationKey(caller)) ?? windowScopeFor(caller)
}
/** The scope of this app's own windows for `caller`, never a remembered one: the window
 *  showing its panel, the active window, or with no window open the server app itself. */
export function windowScopeFor(caller: SpawnCaller): InvokeScope {
  const panel = getWindowPanels().find(panel => panel.panelId === caller.panelId && panel.workspaceId === caller.workspaceId)
  const window = panel ? getWindow(panel.ownerWindowId) : getActiveMainWindow()
  if (!window || window.isDestroyed()) {
    // No window open at all: the worker's terminal starts in the server app and
    // its panel is kept with the workspace (Always-On Server REQ-007 AC1).
    if (!getActiveMainWindow() && listWindows().length === 0) return { extensionId: 'cate-agent', workspaceId: caller.workspaceId, panelId: caller.panelId,
      actorId: caller.actor.id, actorSessionKey: caller.sessionKey, caller: 'first-party',
      grantedScopes: ['panel', 'canvas', 'terminal', 'coding-agent'], forward: forwardToActiveWindow }
    throw teamError('spawn-host-unavailable', englishT('agent:workerSpawnRuntime.windowRequired'))
  }
  return { extensionId: 'cate-agent', workspaceId: caller.workspaceId, panelId: caller.panelId,
    actorId: caller.actor.id, actorSessionKey: caller.sessionKey, caller: 'first-party',
    ownerWebContents: window.webContents, grantedScopes: ['panel', 'canvas', 'terminal', 'coding-agent'],
    forward: payload => forwardToOwner(window.webContents, payload) }
}
function workspaceRuntime(caller: SpawnCaller) {
  const workspace = getWorkspaceInfo(caller.workspaceId)
  if (!workspace?.rootPath) throw teamError('spawn-host-unavailable', englishT('agent:workerSpawnRuntime.folderRequired'))
  const location = parseLocator(workspace.rootPath)
  // Bind file operations to this workspace's path scope (as chat start does in
  // codingManager): unscoped reads of .cooperate/agent fail path validation.
  return { workspace, cwd: location.path, runtime: withFileAccess(runtimes.resolve(location.runtimeId), { scopeId: caller.workspaceId }) }
}
function metadata(caller: SpawnCaller, spec: ResolvedWorker): ActorMetadata {
  return { goal: spec.goal, workspaceId: caller.workspaceId, parentActorId: caller.actor.id, role: spec.role,
    lifetime: spec.lifetime, host: spec.host, model: spec.model,
    workerLaunch: { systemPrompt: spec.systemPrompt, allowedTools: spec.tools, ...(spec.handoffKind ? { handoffKind: spec.handoffKind } : {}) } }
}
async function preflight(caller: SpawnCaller, spec: ResolvedWorker): Promise<void> {
  // A workspace joined to a server app: its workers are the server's (REQ-026 AC5).
  // Its terminals get no session here, so a worker started here would wait 30 s and fail.
  if (workspaceJoinedToServerApp(caller.workspaceId)) throw teamError('spawn-host-unavailable', englishT('agent:workerSpawnRuntime.joinedWorkspace'))
  workspaceRuntime(caller)
  scopeFor(caller)
  if (spec.name && actorStore.listActiveActors().some(actor => actor.displayName.toLowerCase() === spec.name!.trim().toLowerCase())) throw teamError('name-taken', englishT('agent:workerSpawnRuntime.nameTaken', { name: String(spec.name) }))
  if (spec.model) parseWorkerModel(spec.model)
  if (spec.host === 'terminal') {
    if (
      caller.actor.kind !== 'human'
      && scopeFor(caller).caller !== 'cate-agent'
      && getSetting('cliTerminalInputEnabled') !== true
    ) {
      throw teamError('disabled', t(
        'main:spawn.terminalInputDisabled',
        cliPermissionLabels(cliPermissionCellByKey('cliTerminalInputEnabled')),
      ))
    }
    workerCommand(spec.command!, spec.taskText)
  }
  if (!spec.cardIds && !spec.board) return
  const store = await getWorkspaceBoards(caller.workspaceId)
  const boards = spec.cardIds ? spec.cardIds.map(id => store.resolveCard(id)) : [resolveBoardFor(caller, store, spec.board!)]
  for (const board of boards) {
    const config = board.read().board
    if (!canRead(caller, config)) throw spec.board ? privateAccessError('board', config) : teamError('no-such-board', englishT('agent:workerSpawnRuntime.boardMissing'))
    if (config.archived_at) throw teamError('bad-args', englishT('agent:workerSpawnRuntime.boardArchived'))
    if (caller.actor.kind !== 'human' && config.owner !== caller.actor.id) throw teamError('owner-only', englishT('agent:workerSpawnRuntime.boardAssignDenied'))
  }
  if (spec.cardIds) spec.approvalSummary = (await Promise.all(spec.cardIds.map(id => store.resolveCard(id).readCard(id)))).map(card => card.title).join('; ')
  else spec.approvalSummary = store.resolveBoard(spec.board!).read().board.name
  for (const id of spec.cardIds ?? []) {
    const lock = store.locks.list({ resource: `card:${id}` }).find(lock => lock.holderActorId !== caller.actor.id)
    if (lock) throw teamError('lock-held-by-other', englishT('agent:workerSpawnRuntime.cardHeld', { card: String(id), holder: String(lock.holderActorId) }))
  }
}
async function create(caller: SpawnCaller, spec: ResolvedWorker): Promise<SpawnedWorker> {
  const scope = scopeFor(caller)
  if (spec.lifetime === 'persistent' && spec.board) spec.systemPrompt += '\n\nPersistent board worker: loop board_next → work → move to a terminal column → board_next. When board_next returns no card, report done with a summary of every card you handled. There is no idle timeout.'
  if (spec.host === 'terminal') {
    const name = spec.name?.trim() || `${spec.role} ${randomUUID().slice(0, 8)}`
    return terminalSpawnLocks.run(`${caller.workspaceId}\0${name}`, async () => {
      const releaseIntent = prepareTerminalWorker(caller.workspaceId, name, metadata(caller, spec), caller.sessionKey)
      try {
        const result = await dispatchCateInvoke(scope, 'cate.terminal.spawn', { agentName: name, creatorActorId: caller.actor.id, placementGroupId: caller.panelId, placementBatch: spec.placementBatch }) as { panelId?: string; error?: string }
        if (!result.panelId) throw teamError('spawn-host-unavailable', result.error ?? englishT('agent:workerSpawnRuntime.terminalCreateFailed'))
        try {
          const ready = await waitForTerminalWorker(caller.workspaceId, result.panelId)
          const host = getWindowPanels().find(panel => panel.workspaceId === caller.workspaceId && panel.panelId === result.panelId)
          if (host) upsertWindowPanel(host.ownerWindowId, { ...host, title: ready.actor.displayName,
            workerIdentity: { actorId: ready.actor.id, displayName: ready.actor.displayName, parentActorId: caller.actor.id } })
          await scope.forward({ extensionId: scope.extensionId, workspaceId: caller.workspaceId, panelId: result.panelId,
            method: 'cate.team.updateWorkerIdentity', args: { panelId: result.panelId,
              actorId: ready.actor.id, displayName: ready.actor.displayName, parentActorId: caller.actor.id } })
          sessions.set(ready.actor.id, { terminalId: ready.terminalId, sessionKey: ready.sessionKey, workspaceId: caller.workspaceId, panelId: result.panelId })
          return { actorId: ready.actor.id, panelId: result.panelId, displayName: ready.actor.displayName, ...(ready.actor.displayName !== name ? { notice: englishT('agent:workerSpawnRuntime.fallbackName', { expected: String(name), actual: String(ready.actor.displayName) }) } : {}) }
        } catch (error) { closeWorkerPanel(caller.workspaceId, result.panelId); throw error }
      } finally { releaseIntent() }
    })
  }
  const model = parseWorkerModel(spec.model!)
  const result = await scope.forward({ extensionId: scope.extensionId, workspaceId: caller.workspaceId,
    panelId: caller.panelId ?? '', method: 'cate.team.createWorkerPanel',
    args: { name: spec.name, creatorActorId: caller.actor.id, placementGroupId: caller.panelId, placementBatch: spec.placementBatch, model } }) as { panelId?: string; sessionId?: string; error?: string }
  if (!result.panelId || !result.sessionId) throw teamError('spawn-host-unavailable', result.error ?? englishT('agent:workerSpawnRuntime.panelCreateFailed'))
  const panel = getWindowPanels().find(panel => panel.panelId === result.panelId)
  // No window open: the panel is in the saved layout and the chat runs here,
  // shown by whichever screen opens it (Always-On Server REQ-006, REQ-007).
  const saved = !scope.ownerWebContents && !panel && nobodyAtTheApp()
  const sender: ChatReceiver | undefined = saved ? NOBODY_THERE
    : scope.ownerWebContents ?? (panel && getWindow(panel.ownerWindowId)?.webContents) ?? getActiveMainWindow()?.webContents
  if (!sender || (!saved && sender.isDestroyed())) { closeWorkerPanel(caller.workspaceId, result.panelId); throw teamError('spawn-host-unavailable', englishT('agent:workerSpawnRuntime.windowClosed')) }
  // The main report is available before claiming, even if renderer state sync is still in flight.
  const window = getActiveMainWindow()
  if (!panel && window?.webContents.id === sender.id) upsertWindowPanel(window.id, { panelId: result.panelId, type: 'cateAgent', title: spec.name ?? spec.role, workspaceId: caller.workspaceId, focused: false, creatorActorId: caller.actor.id })
  const { workspace } = workspaceRuntime(caller)
  try {
    claimWorkerHost(caller.workspaceId, result.panelId, { actorId: caller.actor.id, sessionKey: caller.sessionKey })
    let notice: string | undefined
    const options = { panelId: result.sessionId, askerPanelId: result.panelId, workspaceId: caller.workspaceId,
      cwd: workspace.rootPath, workspaceRoot: workspace.rootPath, callerActorId: caller.actor.id,
      actorDisplayName: spec.name, model, systemPrompt: spec.systemPrompt, allowedTools: spec.tools, handoffKind: spec.handoffKind, actorMetadata: metadata(caller, spec),
      journalParentCall: caller.journalToolCallId, ...(saved ? { askerSaved: true } : {}) }
    try { await codingManager.create(options, sender) } catch (error) {
      if (!spec.name || (error as { code?: string }).code !== 'name-taken') throw error
      await codingManager.create({ ...options, actorDisplayName: undefined }, sender)
      notice = englishT('agent:workerSpawnRuntime.defaultName', { name: String(spec.name), cliCommand: String(BRAND.pinned.cliCommand) })
    }
    const actor = actorStore.actorForSession(`cate-agent:${caller.workspaceId}:${result.sessionId}`)
    if (!actor) throw teamError('spawn-host-unavailable', englishT('agent:workerSpawnRuntime.actorNotRegistered'))
    if (!saved) {
      if (!getWindowPanels().some(panel => panel.panelId === result.panelId)) throw teamError('spawn-host-unavailable', englishT('agent:workerSpawnRuntime.startupWindowClosed'))
      const host = getWindowPanels().find(panel => panel.panelId === result.panelId)!
      upsertWindowPanel(host.ownerWindowId, { ...host, workerIdentity: { actorId: actor.id, displayName: actor.displayName, parentActorId: caller.actor.id } })
    }
    // REQ-035 AC3: the worker chat keeps its Pi session file, so the parent's row
    // can reopen it once its window is gone (REQ-020 canReopen reads it).
    const sessionFile = await Promise.resolve(codingManager.getState?.(result.sessionId)).then(state => state?.sessionFile, () => undefined)
    await scope.forward({ extensionId: scope.extensionId, workspaceId: caller.workspaceId, panelId: result.panelId,
      method: 'cate.team.updateWorkerIdentity', args: { panelId: result.panelId, sessionId: result.sessionId,
        actorId: actor.id, displayName: actor.displayName, parentActorId: caller.actor.id, ...(sessionFile ? { sessionFile } : {}) } })
    sessions.set(actor.id, { sessionId: result.sessionId, workspaceId: caller.workspaceId, panelId: result.panelId })
    return { actorId: actor.id, panelId: result.panelId, displayName: actor.displayName, ...(notice ? { notice } : {}) }
  } catch (error) {
    const actor = actorStore.actorForSession(`cate-agent:${caller.workspaceId}:${result.sessionId}`)
    await codingManager.dispose(result.sessionId)
    if (actor) actorStore.discardUnstarted(actor.id)
    // A saved panel whose chat never started is taken out of the layout again.
    if (saved) {
      notePanelCloser(result.panelId, { by: 'app' })
      await scope.forward({ extensionId: scope.extensionId, workspaceId: caller.workspaceId, panelId: result.panelId,
        method: 'cate.panel.close', args: { panelId: result.panelId } }).catch(() => undefined)
    }
    closeWorkerPanel(caller.workspaceId, result.panelId); throw error
  }
}

let service: ReturnType<typeof createSpawnService> | undefined
export function getSpawnService(): ReturnType<typeof createSpawnService> {
  if (service) return service
  codingManager.subscribeWorkerEvents(event => {
    // A human can steer the parent while spawnMany/agent_wait is waiting.
    // Parents are not worker sessions, but their input must release that wait.
    if (event.type !== 'input' && !sessions.has(event.actorId)) return
    void import('./workerResults').then(async module => {
      await module.handleWorkerEvent(event)
      if ((event.type === 'settled' || event.type === 'exited') && (await module.getWorkerResults()).result(event.actorId)) {
        if (sessions.delete(event.actorId)) await codingManager.dispose(event.panelId)
      }
    }).catch(error => log.error('[team] Worker event failed: %O', error))
  })
  actorStore.onSessionEnded(sessionKey => {
    for (const [actorId, session] of sessions) {
      if (session.sessionKey !== sessionKey) continue
      void import('./workerResults').then(async module => {
        await module.handleWorkerEvent({ type: 'exited', actorId,
          panelId: session.panelId, workspaceId: session.workspaceId, classification: actorStore.getActor(actorId)?.outcome === 'aborted' ? 'aborted' : 'failed' })
        if (session.terminalId) {
          // Let cate agent return's HTTP response flush before stopping its shell.
          setTimeout(() => finishTerminalWorkerProcess(session.terminalId!), 0)
          sessions.delete(actorId)
        }
      }).catch(error => log.error('[team] Terminal worker exit failed: %O', error))
    }
  })
  service = createSpawnService({
    hasSpawn: caller => actorCapabilityStore.hasCapability(caller.actor.id, 'spawn'),
    requireSpawn: caller => {
      try { actorOperations.requireSpawn(caller.actor) }
      catch (error) {
        if (caller.actor.parentActorId && caller.actor.id.startsWith('cate-agent:')) throw teamError('capability-missing', englishT('agent:workerSpawnRuntime.spawnGrantRequired'))
        throw error
      }
    },
    async resolveRole(caller, name) {
      const { runtime, cwd } = workspaceRuntime(caller)
      const source = findSourceDir([path.join(app.getAppPath(), 'src', 'agent', 'profile'), path.join(process.resourcesPath ?? '', 'agent-profile')])
      if (!source) throw teamError('spawn-host-unavailable', t('main:errors.profileMissing'))
      await mirrorProfile(runtime, cwd, app.getPath('userData'), source, message => log.warn(message))
      return resolveSpawnRole(runtime, cwd, name)
    },
    defaultModel() { const model = getSetting('agentDefaultModel'); return model ? `${model.provider}/${model.model}` : undefined },
    callerModel(caller) { const model = codingManager.actorModel(caller.actor.id); return model ? `${model.provider}/${model.model}` : undefined },
    async servedModels() { const { authManager } = await import('../../agent/main/authManager'); return authManager.listAvailableModels() },
    prepareTask: (caller, spec) => prepareWorkerTask(caller, spec, getWorkspaceBoards), preflight, authorize: authorizeSpawn, create,
    async assign(caller, spec, worker) {
      if (!spec.cardIds && !spec.board) return
      const store = await getWorkspaceBoards(caller.workspaceId)
      if (spec.board) await boardOps.invite(caller, store, { board: spec.board, actor: worker.actorId })
      for (const card of spec.cardIds ?? []) await boardOps.assign(caller, store, { card, actor: worker.actorId })
    },
    grant(caller, worker, grants) {
      actorCapabilityStore.grantCapability(caller.actor.id, 'terminate', worker.actorId)
      if (grants.includes('spawn')) actorCapabilityStore.grantCapability(worker.actorId, 'spawn')
    },
    async start(caller, spec, worker) {
      const results = await import('./workerResults')
      await results.registerWorker(caller, spec, worker)
      const session = sessions.get(worker.actorId)
      if (session?.sessionId) {
        await (await import('./chatEventRecording')).recordGoalChange({ actorId: worker.actorId, from: null, to: spec.goal, at: new Date().toISOString(), by: { kind: caller.actor.kind, actorId: caller.actor.id } })
        await codingManager.prompt(session.sessionId, spec.taskText)
      }
      else if (session?.terminalId) writeTerminal(session.terminalId, `${workerCommand(spec.command!, spec.taskText)}\r`)
      else throw teamError('spawn-host-unavailable', englishT('agent:workerSpawnRuntime.sessionGone'))
    },
    async rollback(caller, spec, worker) {
      const session = sessions.get(worker.actorId)
      const results = await (await import('./workerResults')).getWorkerResults()
      results.discardUnstarted(worker.actorId)
      if (session?.sessionId) await codingManager.dispose(session.sessionId)
      else terminateTerminalActorProcess(worker.actorId)
      if (spec.cardIds) {
        const store = await getWorkspaceBoards(caller.workspaceId)
        for (const card of spec.cardIds) {
          const board = store.resolveCard(card)
          const current = await board.readCard(card)
          if (current.assignee === worker.actorId && !board.read().board.columns.some(column => column.id === current.status && column.terminal)) {
            await boardOps.assign(caller, store, { card, actor: null })
          }
        }
      }
      sessions.delete(worker.actorId)
      actorStore.discardUnstarted(worker.actorId)
      closeWorkerPanel(caller.workspaceId, worker.panelId)
    },
    log(callerId, actorId) { log.info('[team] agent-spawned from=%s actor=%s', callerId, actorId) },
  })
  return service
}

/** Create an idle replacement owner; release records its marker before wakeActor starts it. */
export async function createHandoffOwner(caller: SpawnCaller, roleName: string, model: string, kind: 'map' | 'board'): Promise<string> {
  const { runtime, cwd } = workspaceRuntime(caller)
  const source = findSourceDir([path.join(app.getAppPath(), 'src', 'agent', 'profile'), path.join(process.resourcesPath ?? '', 'agent-profile')])
  if (!source) throw teamError('spawn-host-unavailable', t('main:errors.profileMissing'))
  await mirrorProfile(runtime, cwd, app.getPath('userData'), source, message => log.warn(message))
  const role = await resolveSpawnRole(runtime, cwd, roleName)
  const required = [`${kind}_read`, `${kind}_changes`]
  const missing = required.filter(name => !(role.spawnTools ?? ['*']).some(pattern => pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern))
  if (missing.length) throw new BoardError('bad-args', t('main:spawn.roleCannotReview', { role: roleName, kind, missing: missing.join(', ') }))
  const instructions = kind === 'map'
    ? 'This assignment reviews a map and its nodes. Use map_changes and map_read for the released changes, and map_search to find nodes. Use map_apply only if available and the requested work permits changes. Board/card workflow instructions do not apply to this map assignment.'
    : 'This assignment reviews a kanban board and its cards. Use board_changes and board_read for the released changes. Survey with board_show; claim with board_next only when assigned to pull work. Map/node workflow instructions do not apply to this board assignment.'
  const spec: ResolvedWorker = { goal: `Review the released ${kind} changes.`, role: roleName, model, host: 'pi', lifetime: 'persistent', tools: role.spawnTools ?? ['*'], grants: [], handoffKind: kind,
    systemPrompt: `${assembleRolePrompt(role)}\n\n${instructions}`, taskText: `Review the released ${kind} changes.` }
  await preflight(caller, spec)
  return (await create(caller, spec)).actorId
}
