// REQ-035 — every slide-out entry takes the user to its thing. Open panels are
// revealed; files open next to the agent on the canvas (or as a tab); what is
// gone is reopened when it can be, otherwise its record expands in place.
// The `*Action` functions are pure decisions; `perform*` carries them out.

import type { FileEntry, ResourceEntry, SubAgentSummary } from '../../../shared/agentOverview'
import { PANEL_DEFINITIONS } from '../../../shared/panels'
import type { PanelType } from '../../../shared/types'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useWindowPanelStore } from '../../../renderer/stores/windowPanelStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { revealPanel } from '../../../renderer/lib/workspace/panelReveal'
import { getDocumentType, openFileAsPanel } from '../../../renderer/lib/fs/fileRouting'
import { createSeededChatPanel } from '../../../renderer/drag/openChatDrop'
import type { PanelPlacement } from '../../../renderer/stores/appStore/types'
import { panelFilePath, parseLocator } from '../../../shared/runtimeLocator'
import { nativeActorId } from '../../../shared/nativeActorId'
import { resolvePanelLocation } from '../../../renderer/lib/workspace/panelReveal'
import { resolveAgentPanelOwnership } from '../../../renderer/lib/agent/agentPanelOwnership'
import { t } from '../../../shared/i18n'
import { placementBesideTab } from '../../../renderer/lib/workspace/canvasAccess'
import { openExtensionItemAsUser } from '../../../renderer/extensions/openExtensionItem'
import { openArtifact } from '../../../renderer/artifacts/openArtifact'

export type EntryAction =
  | { kind: 'reveal'; panelId: string; actorId?: string }
  | { kind: 'open-file'; path: string }
  | { kind: 'reopen-board'; boardId: string }
  | { kind: 'reopen-map'; mapId: string }
  | { kind: 'reopen-extension'; itemId: string }
  | { kind: 'reopen-artifact'; artifactId: string }
  | { kind: 'reopen-sub-agent'; actorId: string }
  | { kind: 'record' }

/** A panel already showing `path`, in this window or another, if any. */
export function openPanelForFile(workspaceId: string, path: string): string | undefined {
  const workspace = useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId)
  // Other windows report a panel's file as a bare path; both sides are named for the workspace (REQ-009).
  const named = (file: string) => panelFilePath(workspace?.rootPath, file)
  const local = Object.values(workspace?.panels ?? {}).find(panel => !!panel.filePath && named(panel.filePath) === named(path))
  if (local) return local.id
  return useWindowPanelStore.getState().panels.find(panel => panel.workspaceId === workspaceId && !!panel.filePath && named(panel.filePath) === named(path))?.panelId
}

export function fileClickAction(entry: FileEntry, openPanelId?: string): EntryAction {
  if (entry.marker === 'deleted' || entry.writeDeleted) return { kind: 'record' }
  if (openPanelId) return { kind: 'reveal', panelId: openPanelId }
  return { kind: 'open-file', path: entry.path }
}

export function resourceClickAction(entry: ResourceEntry, files: readonly FileEntry[] = []): EntryAction {
  const [kind, id] = [entry.key.slice(0, entry.key.indexOf(':')), entry.key.slice(entry.key.indexOf(':') + 1)]
  // A deleted artifact has nothing to open: its record expands (Artifacts REQ-017.3).
  // Otherwise its viewer is found by the artifact, wherever it is now.
  if (kind === 'extension') return { kind: 'reopen-extension', itemId: id }
  if (kind === 'artifact') return entry.gone ? { kind: 'record' } : { kind: 'reopen-artifact', artifactId: id }
  if (entry.open && entry.panelId) return { kind: 'reveal', panelId: entry.panelId }
  if (kind === 'board') return { kind: 'reopen-board', boardId: id }
  if (kind === 'map') return { kind: 'reopen-map', mapId: id }
  if ((entry.type === 'editor' || entry.type === 'document') && entry.filePath) {
    const file = files.find(file => parseLocator(file.path).path === parseLocator(entry.filePath!).path)
    if (file?.marker === 'deleted' || file?.writeDeleted) return { kind: 'record' }
    return { kind: 'open-file', path: entry.filePath }
  }
  // A terminal's shell or a browser's page session is gone with its panel.
  return { kind: 'record' }
}

export function subAgentWindowAction(agent: SubAgentSummary): EntryAction {
  if (agent.windowOpen && agent.actor.panelId) return { kind: 'reveal', panelId: agent.actor.panelId, actorId: agent.actor.id }
  if (agent.canReopen) return { kind: 'reopen-sub-agent', actorId: agent.actor.id }
  return { kind: 'record' }
}

/** REQ-035 AC2 / REQ-026: right of, then below, the agent's node on a canvas.
 *  An agent in a tab: a split beside its tab instead (Navigation Consolidation,
 *  "beside me" without a canvas). */
export function besideAgent(agentPanelId: string | undefined, type: PanelType, workspaceId?: string): PanelPlacement | undefined {
  if (!agentPanelId) return undefined
  const besideTab = workspaceId ? placementBesideTab(workspaceId, agentPanelId) : null
  if (besideTab) return besideTab
  return { target: 'canvas', placementGroupId: agentPanelId, size: PANEL_DEFINITIONS[type].defaultSize,
    placementBatch: { id: `beside:${agentPanelId}:${Date.now()}`, index: 0 } }
}

export const OPEN_AS_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

export async function openFile(workspaceId: string, given: string, agentPanelId: string | undefined, asTab = false, initial?: { markdownPreview?: boolean }): Promise<void> {
  // The agent's record names the file by its path where it runs: the server's, in a joined workspace (REQ-009).
  const path = panelFilePath(useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.rootPath, given)
  const existing = openPanelForFile(workspaceId, path)
  if (existing) {
    if (initial) await revealPanel(workspaceId, existing, { target: initial })
    else await revealPanel(workspaceId, existing)
    return
  }
  const type: PanelType = getDocumentType(path) ? 'document' : 'editor'
  const placement = asTab ? OPEN_AS_TAB : besideAgent(agentPanelId, type, workspaceId)
  if (initial) openFileAsPanel(workspaceId, path, undefined, placement, undefined, initial)
  else openFileAsPanel(workspaceId, path, undefined, placement)
}

function currentActorPanel(workspaceId: string, actorId: string, hint?: string) {
  const workspace = useAppStore.getState().workspaces.find(item => item.id === workspaceId)
  const local = Object.keys(workspace?.panels ?? {}).filter(id => resolvePanelLocation(workspaceId, id))
  const chat = useChatsStore.getState().getChats(workspace?.rootPath ?? '').find(chat => nativeActorId(workspaceId, chat) === actorId)
  return resolveAgentPanelOwnership(actorId, chat?.hostPanelId ?? hint, workspaceId, local, useWindowPanelStore.getState().panels)
}

function revealActorPanel(workspaceId: string, rootPath: string, actorId: string, panelId: string) {
  const chat = useChatsStore.getState().getChats(rootPath).find(chat => nativeActorId(workspaceId, chat) === actorId)
  return revealPanel(workspaceId, panelId, { retry: true, ...(chat ? { chatId: chat.id } : {}) })
}

const reopening = new Map<string, Promise<string | null>>()
export function reopenSubAgent(workspaceId: string, rootPath: string, actorId: string, parentPanelId: string | undefined): Promise<string | null> {
  const key = JSON.stringify([workspaceId, actorId])
  const existing = reopening.get(key)
  if (existing) return existing
  const request = reopenActor(workspaceId, rootPath, actorId, parentPanelId).finally(() => reopening.delete(key))
  reopening.set(key, request)
  return request
}

async function reopenActor(workspaceId: string, rootPath: string, actorId: string, parentPanelId: string | undefined): Promise<string | null> {
  const chats = useChatsStore.getState()
  if (!chats.loadedRoots[rootPath]) await chats.loadChats(rootPath)
  const findChat = () => useChatsStore.getState().getChats(rootPath).find(candidate => nativeActorId(workspaceId, candidate) === actorId)
  let chat = findChat()
  const owner = currentActorPanel(workspaceId, actorId, chat?.hostPanelId)
  if (owner.location !== 'none' && await revealActorPanel(workspaceId, rootPath, actorId, owner.panelId)) return owner.panelId
  if (!chat || !chat.sessionFile || owner.location !== 'none') {
    await useChatsStore.getState().loadChats(rootPath, true)
    chat = findChat()
  }
  if (!chat) return null
  const latestOwner = currentActorPanel(workspaceId, actorId, chat.hostPanelId)
  if (latestOwner.location !== 'none') {
    if (await revealActorPanel(workspaceId, rootPath, actorId, latestOwner.panelId)) return latestOwner.panelId
    throw new Error(t('overview:navigation.errors.showExisting'))
  }
  if (!chat.sessionFile) return null
  const localParent = parentPanelId && resolvePanelLocation(workspaceId, parentPanelId) ? parentPanelId : undefined
  const app = useAppStore.getState()
  const workspace = app.workspaces.find(item => item.id === workspaceId)
  const parentLocation = localParent ? resolvePanelLocation(workspaceId, localParent) : undefined
  const canvasPanelId = parentLocation?.kind === 'canvas' ? parentLocation.canvasPanelId
    : parentLocation?.kind === 'dock' ? undefined
      : Object.values(workspace?.panels ?? {}).find(panel => panel.type === 'canvas' && resolvePanelLocation(workspaceId, panel.id))?.id
  // Restore immediately: the ordinary interactive placement picker would
  // otherwise leave a History click waiting for another click on the canvas.
  // A parent in a tab, or no canvas at all: beside the parent's tab, or a tab.
  const onCanvas = besideAgent(localParent, 'cateAgent')
  const placement: PanelPlacement = canvasPanelId
    ? { ...(onCanvas?.target === 'canvas' ? onCanvas : {}), target: 'canvas', canvasPanelId, focus: false }
    : (localParent ? placementBesideTab(workspaceId, localParent, false) : null) ?? { target: 'dock', zone: 'center', focus: false }
  const panelId = createSeededChatPanel(workspaceId, { chatId: chat.id, rootPath }, undefined, placement)
  // REQ-036: a reopened closed sub-agent runs nothing until Continue.
  if (!panelId) throw new Error(t('overview:navigation.errors.createWindow'))
  useAppStore.getState().setPanelReopenedReadOnly(workspaceId, panelId, true)
  if (!await revealPanel(workspaceId, panelId, { retry: true })) throw new Error(t('overview:navigation.errors.showRestored'))
  return panelId
}

export async function performAction(action: EntryAction, context: { workspaceId: string; rootPath: string; agentPanelId?: string }): Promise<boolean> {
  const { workspaceId, agentPanelId } = context
  switch (action.kind) {
    case 'reveal': {
      if (!action.actorId) return await revealPanel(workspaceId, action.panelId)
      const owner = currentActorPanel(workspaceId, action.actorId, action.panelId)
      if (owner.location !== 'none' && await revealActorPanel(workspaceId, context.rootPath, action.actorId, owner.panelId)) return true
      return !!await reopenSubAgent(workspaceId, context.rootPath, action.actorId, agentPanelId)
    }
    case 'open-file': await openFile(workspaceId, action.path, agentPanelId); return true
    case 'reopen-board':
    case 'reopen-map': {
      // History remembers the last addressed panel, but another window or tab
      // may still show this same surface. Resolve its identity at click time.
      const field = action.kind === 'reopen-board' ? 'boardId' : 'mapId'
      const id = action.kind === 'reopen-board' ? action.boardId : action.mapId
      const workspace = useAppStore.getState().workspaces.find(item => item.id === workspaceId)
      const local = Object.values(workspace?.panels ?? {}).find(panel => panel[field] === id)
      const existing = local?.id ?? useWindowPanelStore.getState().panels.find(panel => panel.workspaceId === workspaceId && panel[field] === id)?.panelId
      if (existing) await revealPanel(workspaceId, existing)
      else if (action.kind === 'reopen-board') useAppStore.getState().createKanban(workspaceId, id, undefined, besideAgent(agentPanelId, 'kanban', workspaceId))
      else useAppStore.getState().createMap(workspaceId, id, undefined, besideAgent(agentPanelId, 'map', workspaceId))
      return true
    }
    case 'reopen-extension':
      await openExtensionItemAsUser(workspaceId, action.itemId, { originPanelId: agentPanelId })
      return true
    case 'reopen-artifact': return !!await openArtifact(workspaceId, action.artifactId, agentPanelId)
    case 'reopen-sub-agent': return !!await reopenSubAgent(workspaceId, context.rootPath, action.actorId, agentPanelId)
    case 'record': return false
  }
}
