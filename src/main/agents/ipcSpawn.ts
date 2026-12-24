import { refOf, tagErrors } from '../../shared/i18n/messageError'
import path from 'node:path'
import { app, ipcMain } from 'electron'
import { TEAM_SPAWN, TEAM_SPAWN_OPTIONS } from '../../shared/ipc-channels'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import type { HumanSpawnOptions, HumanSpawnReply, HumanSpawnRequest, SpawnCaller } from '../../shared/teams'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { actorStore } from '../actorStore'
import { getWorkspaceInfo } from '../workspaceManager'
import { getSetting, setSetting } from '../settingsFile'
import { parseLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../runtime/runtimeManager'
import { withFileAccess } from '../runtime/withFileAccess'
import { authManager } from '../../agent/main/authManager'
import { mirrorProfile, readProfileRoles, resolveSpawnRole } from '../../agent/main/profileMirror'
import { profileFolder } from '../../agent/main/profileSeed'
import { findSourceDir } from '../../agent/main/extensionInstall'
import { forwardToOwner } from '../extensions/extensionHostHandlers'
import { getSpawnService, rememberInvocation, windowScopeFor } from './spawnRuntime'
import { joinedSpawnOptions, joinedSpawnStart } from '../serve/joinedSpawn'
import { spawnForHuman } from './humanSpawn'
import { teamMessage } from './spawn'

export async function humanSpawnOptions(workspaceId: string): Promise<HumanSpawnOptions> {
  if (typeof workspaceId !== 'string' || !workspaceId) throw teamMessage('bad-args', { key: 'context:spawn.errors.workspaceRequired' })
  const workspace = getWorkspaceInfo(workspaceId)
  if (!workspace?.rootPath) throw teamMessage('bad-args', { key: 'context:spawn.errors.openProject' })
  const location = parseLocator(workspace.rootPath)
  const runtime = withFileAccess(runtimes.resolve(location.runtimeId), { scopeId: workspaceId })
  const source = findSourceDir([path.join(app.getAppPath(), 'src', 'agent', 'profile'), path.join(process.resourcesPath ?? '', 'agent-profile')])
  if (!source) throw teamMessage('spawn-host-unavailable', { key: 'main:errors.profileMissing' })
  await mirrorProfile(runtime, location.path, app.getPath('userData'), source)
  const listed = await readProfileRoles(profileFolder(app.getPath('userData')))
  const roles = await Promise.all(listed.map(async item => {
    const role = await resolveSpawnRole(runtime, location.path, item.name)
    return { name: role.name, description: role.description, model: role.model, host: role.host, lifetime: role.lifetime }
  }))
  const model = getSetting('agentDefaultModel')
  return { roles, models: await authManager.listAvailableModels(), ...(model ? { defaultModel: `${model.provider}/${model.model}` } : {}) }
}

/** Starts the dialog's workers as this app's own person. `owner`: the window the dialog is in; none
 *  for a joined screen's request served here (REQ-026 AC5): its workers start in this app's window
 *  for the workspace, or with nobody at one, as `cooperate agent spawn` from a joined shell's do. */
export async function spawnAsPerson(request: HumanSpawnRequest, owner?: Electron.WebContents): Promise<HumanSpawnReply> {
  try {
    if (!request || typeof request.workspaceId !== 'string' || !request.workspaceId) throw teamMessage('bad-args', { key: 'context:spawn.errors.workspaceRequired' })
    const actor = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
    if (!actor || actor.kind !== 'human') throw teamMessage('no-actor', { key: 'context:spawn.errors.humanUnavailable' })
    const caller: SpawnCaller = { actor, workspaceId: request.workspaceId, sessionKey: HUMAN_PROCESS_SESSION_KEY, panelId: request.panelId }
    rememberInvocation(caller, owner
      ? { caller: 'first-party', extensionId: 'cate-agent', workspaceId: caller.workspaceId, panelId: caller.panelId,
        actorId: actor.id, actorSessionKey: caller.sessionKey, ownerWebContents: owner,
        grantedScopes: ['panel', 'canvas', 'terminal', 'coding-agent'], forward: payload => forwardToOwner(owner, payload) }
      // Never an earlier dialog's window: this app's windows now decide.
      : windowScopeFor(caller))
    const result = await spawnForHuman(caller, request, {
      options: () => humanSpawnOptions(caller.workspaceId),
      saveModel: model => { setSetting('agentDefaultModel', model) },
      spawnBatch: (caller, specs) => getSpawnService().spawnBatch(caller, specs),
    })
    return { ok: true, workers: result.workers }
  } catch (error) {
    const messageRef = refOf(error)
    return { ok: false, code: (error as { code?: string }).code ?? 'spawn-failed', message: error instanceof Error ? error.message : String(error), ...(messageRef ? { messageRef } : {}) }
  }
}

export function registerSpawnHandlers(): void {
  // Both windows that show this rejection (spawn dialog, release-owner row) go through shownText.
  ipcMain.handle(TEAM_SPAWN_OPTIONS, tagErrors(async (event: Electron.IpcMainInvokeEvent, request: { workspaceId: string }) => {
    humanWindowSessionKey(event)
    // A workspace joined to a server app: the server's roles and models (REQ-026 AC5).
    const served = typeof request?.workspaceId === 'string' && request.workspaceId ? await joinedSpawnOptions(request.workspaceId) : null
    return served ?? humanSpawnOptions(request?.workspaceId)
  }))
  ipcMain.handle(TEAM_SPAWN, async (event, request: HumanSpawnRequest): Promise<HumanSpawnReply> => {
    humanWindowSessionKey(event)
    // A workspace joined to a server app: the server starts its workers (REQ-026 AC5).
    if (request && typeof request.workspaceId === 'string' && request.workspaceId) {
      const served = await joinedSpawnStart(request)
      if (served) return served
    }
    return spawnAsPerson(request, event.sender)
  })
}
