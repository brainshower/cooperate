import { workspaceJoinedToServerApp } from '../serve/joinedWorkspace'
import { SCREEN_ITEM_ACTIONS, isWorkspaceRelative, forgetScreenReload, onScreenLeft, onScreenReloadReply, reloadScreenPanels } from '../serve/extensionsServed'
import { extensionChangeNotes } from '../extensions/extensionChangeNotes'
// =============================================================================
// Extension data and the agent's extension commands, wired to the app
// (Extensions Requirements §6.2 – §6.8). The data layer beside this file is
// pure; this module gives it the workspace's disk (local or remote), the
// installed extensions, the windows, Needs input and the panels, and answers
// `cate.data.*`, `cate.extension.*` and the renderer's bridge.
// =============================================================================

import { actionHelp, extensionHelp } from '../../shared/actionHelp'
import { app, dialog, ipcMain, nativeTheme, type BrowserWindow } from 'electron'
import { AsyncLocalStorage } from 'async_hooks'
import { randomBytes } from 'crypto'
import fs from 'fs/promises'
import fsSync from 'fs'
import os from 'os'
import path from 'path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import log from '../logger'
import { agentCommandForwarded } from '../workspaceModel/agentDrawing'
import { openViewerInLayout, windowShowingWorkspace } from '../workspaceModel/viewerOpen'
import { sourceActionSummary } from '../../shared/sourceActionResult'
import { workspaceAction } from '../actions/workspaceAction'
import { answeredFiles } from '../sources/answeredFiles'
import { installedFilePath } from '../extensions/installedFile'
import { SourceError } from '../sources/fileSafety'
import {
  CATE_HOST_THEME_SYNC, CONTROL_NUDGE, EXTENSIONS_CHANGED, EXTENSION_APPROVALS, EXTENSION_APPROVAL_ANSWER, EXTENSION_INSTALLED, EXTENSION_ITEM, EXTENSION_ITEMS,
  EXTENSION_SOURCE_FIX, EXTENSION_SOURCE_UNDO, EXTENSION_ITEMS_CHANGED, EXTENSION_ITEM_ACTION, EXTENSION_OPEN_REPLY, EXTENSION_OPEN_REQUEST, EXTENSION_FRAME_TARGET, EXTENSION_PANEL_LOG, EXTENSION_PANEL_RELOAD, EXTENSION_PANEL_RELOAD_REPLY,
  EXTENSION_EDIT, EXTENSION_TRANSFER, EXTENSION_REMOVE, EXTENSION_UPGRADE_FAILED, EXTENSION_UPGRADE_FAILURES, EXTENSION_UPGRADE_NOTICE_SHOWN,
} from '../../shared/ipc-channels'
import { joinWords, singleKindOf } from '../../shared/extensionDeclaration'
import { EXTENSION_REMOVE_SPELLINGS, SCREENSHOT_PANEL_PREFIX, isScreenshotPanelId } from '../../shared/extensionCommands'
import {
  ITEM_ID_PATTERN, PANEL_READY_TIMEOUT_MS, extensionAddReply, isRefusal, refusal,
  type DataRefusal, type ExtensionApproval, type ExtensionItemAction, type ExtensionItemsChanged, type ExtensionLogEntry, type ExtensionOpenReply, type ExtensionOpenTarget,
  type ExtensionOpenRequest, type ExtensionPanelContext, type ExtensionPanelReloadReply, type ExtensionPanelReloadRequest,
  type InstalledExtension, type UpgradeFailureNotice,
} from '../../shared/extensionData'
import { extensionPanelTheme } from '../../shared/extensionPanelTheme'
import { isLocalLocator, parseLocator } from '../../shared/runtimeLocator'
import { resolveTheme } from '../../shared/themeResolution'
import type { Actor, Interrupt, WindowPanelInfo } from '../../shared/types'
import { getAllSettings } from '../settingsFile'
import { getWorkspaceInfo } from '../workspaceManager'
import { broadcastToAll, focusWindow, getWindow, sendToWindow, windowFromEvent } from '../windowRegistry'
import { getWindowPanels, subscribeWindowPanelRemoved, subscribeWindowPanels } from '../windowPanels'
import { offerFocusedPanelAction, offerPanelActionToWindow } from '../extensions/extensionHostHandlers'
import { actorStore } from '../actorStore'
import { runtimes } from '../runtime/runtimeManager'
import { withFileAccess } from '../runtime/withFileAccess'
import { uniqueScreenshotPath } from '../screenshotFiles'
import { installedExtensions, setApprovalRequests } from '../extensions/installedExtensions'
import { extensionLogs, serverStateWord } from '../extensions/extensionLogs'
import { extensionHistory } from '../extensions/extensionHistory'
import { onPanelSubscribed, screenPanelSubscribers, sendToPanels } from '../extensions/panelEvents'
import { runtimeInGitRepository, runtimeItemFs } from '../extensions/runtimeItemFs'
import { screenshotOptions } from '../extensions/extensionScreenshot'
import { builtInItems } from './builtInItems'
import { localItemFs, type ItemFs } from './itemFs'
import { recordPersistentGrant, listPersistentGrants } from '../grantedPathStore'
import { createWorkspaceItems } from './workspaceItems'
import { ControlNotGiven, type DataCaller, type ExtensionCatalogue, type ItemAgents, type KnownExtension, type WorkspaceItems } from './types'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { BRAND } from '../../shared/brand'
import { archiveSuffix } from '../extensions/extensionArchive'
import { createExtensionTransfer, exportFilename } from '../extensions/extensionTransfer'
import type { ExtensionTransferRequest, ExtensionTransferResult } from '../../shared/extensionData'
import { englishT, t } from '../../shared/i18n'
import { cliText } from '../../shared/i18n/cliText'
import { attachedChatSessionsForPanel } from '../../agent/main/attachedChats'
import { codingManager } from '../../agent/main/codingManager'
import { cateAgentEndpointKey } from '../../shared/actorIds'
import { appTempFolder } from '../../shared/appTempFolder'

// -----------------------------------------------------------------------------
// The installed extensions, as the data layer sees them
// -----------------------------------------------------------------------------

function known(entry: InstalledExtension): KnownExtension {
  const registry = installedExtensions()
  const read = async (relative: string | undefined): Promise<string | null> => {
    if (!relative || !entry.source) return null
    // The installed code, not the source folder: an upgrade runs only what was installed (REQ-007.6).
    try {
      const file = installedFilePath(await registry.ensureCode(entry), relative)
      return file && await fs.readFile(file, 'utf8')
    } catch { return null }
  }
  return {
    id: entry.id, name: registry.name(entry), version: entry.version, installed: !entry.removedAt, serverBacked: !!entry.declaration.server,
    declaration: entry.declaration, whenToUse: registry.whenToUse(entry),
    installedCodeFolder: () => registry.ensureCode(entry),
    readSourceContract: read,
    readUpgradeSource: () => read(entry.declaration.data.upgrade),
  }
}

/** Who may see an extension that is still being checked: the chat that built it, its own panels, and the user. */
function viewerActor(viewer: DataCaller): string | null { return viewer.kind === 'agent' ? viewer.id : null }
function visible(entry: InstalledExtension, viewer: DataCaller): boolean {
  if (entry.removedAt) return true // its kept declaration still describes its data
  if (viewer.kind === 'user' || viewer.kind === 'cate') return true
  if (viewer.kind === 'panel' && viewer.extension === entry.id) return true
  return installedExtensions().visibleTo(entry.id, viewerActor(viewer))
}

export const extensionCatalogue: ExtensionCatalogue = {
  get(id) { const entry = installedExtensions().entry(id); return entry ? known(entry) : undefined },
  find(reference, viewer) {
    const registry = installedExtensions()
    const candidates = registry.all().filter(entry => visible(entry, viewer))
    const wanted = reference.trim().toLowerCase()
    const found = candidates.find(entry => entry.id === reference) ?? candidates.find(entry => !entry.removedAt && registry.name(entry).toLowerCase() === wanted)
      ?? candidates.find(entry => registry.name(entry).toLowerCase() === wanted)
    return found ? known(found) : undefined
  },
  list(viewer) { return installedExtensions().all().filter(entry => !entry.removedAt && visible(entry, viewer)).map(known) },
}

// -----------------------------------------------------------------------------
// One store per open workspace
// -----------------------------------------------------------------------------

interface WorkspaceData { items: WorkspaceItems; files: ItemFs; root: string; local: boolean }
const workspaces = new Map<string, Promise<WorkspaceData>>()

/** What the call in progress was asked from, so an item it opens lands beside the caller. */
interface RequestOrigin { originPanelId?: string; placementGroupId?: string; actorId?: string
  /** The user made the item from a menu: their own window opens it where the menu was used. */
  openedByAsker?: boolean
  /** The agent or the CLI asked (a chat, a terminal, a sub-agent), not a person's click or an
   *  extension's page: the window draws the open as the agent's work (Remote Works Like Local). */
  byAgent?: boolean }
const requestOrigin = new AsyncLocalStorage<RequestOrigin>()

async function inGitRepository(folder: string): Promise<boolean> {
  for (let current = folder; ; current = path.dirname(current)) {
    if (fsSync.existsSync(path.join(current, '.git'))) return true
    if (path.dirname(current) === current) return false
  }
}

function isItemOpen(workspaceId: string, itemId: string): boolean {
  return getWindowPanels().some(panel => panel.workspaceId === workspaceId && panel.type === 'extension' && panel.extensionItemId === itemId)
}

/** The workspace's boards, maps and artifacts for `data list` (REQ-037.3). Their services load when first asked. */
function workspaceBuiltIns(workspaceId: string, root: string, local: boolean, caller: DataCaller) {
  const panelShows = { board: 'boardId', map: 'mapId', artifact: 'artifactId' } as const
  return builtInItems(caller, {
    // Boards, maps and artifacts exist in local workspaces only.
    workspaceRoot: () => (local ? root : undefined),
    boards: async () => { const store = await (await import('../boards/boardService')).getWorkspaceBoards(workspaceId); return store.list().map(found => ({ folder: found.folder, storedIn: store.storageClass(found.folder), ...found.read() })) },
    maps: async () => { const store = await (await import('../maps/mapService')).getWorkspaceMaps(workspaceId); return store.list().map(found => ({ folder: found.folder, storedIn: store.storageClass(found.folder), ...found.read() })) },
    artifacts: async () => (await import('../artifacts/artifactService')).listArtifacts(workspaceId),
    isOpen: (kind, id) => getWindowPanels().some(panel => panel.workspaceId === workspaceId && panel[panelShows[kind]] === id),
    warn: (message, error) => log.warn(message, error),
  })
}

/** The agents an item's pending strip hands it back to (REQ-055): a controller counts while its chat
 *  has not ended, and is given the brief the way board and map releases are (nodes/handoffRuntime.ts). */
const itemAgents: ItemAgents = {
  isActive(actorId) { const actor = actorStore.getActor(actorId); return !!actor && actor.kind !== 'human' && !actor.endedAt },
  isReachable(actorId) { return codingManager.hasActorSession(actorId) },
  async wake(actorId, text) {
    if (!codingManager.hasActorSession(actorId)) throw new Error(englishT('extensions:releaseChanges.agentNotRunning'))
    await codingManager.wakeActor(actorId, text)
  },
}

function attachedActors(panel: WindowPanelInfo): string[] {
  if (panel.type !== 'extension' || !panel.extensionItemId) return []
  return attachedChatSessionsForPanel(panel.workspaceId, panel.panelId)
    .map(session => cateAgentEndpointKey(panel.workspaceId, session))
    .filter(actorId => itemAgents.isActive(actorId) && codingManager.hasActorSession(actorId))
}

export function getWorkspaceData(workspaceId: string): Promise<WorkspaceData> {
  const existing = workspaces.get(workspaceId)
  if (existing) return existing
  const pending = (async (): Promise<WorkspaceData> => {
    const workspace = getWorkspaceInfo(workspaceId)
    if (!workspace?.rootPath) throw new Error(englishT('extensions:dataService.workspaceFolder'))
    const { runtimeId, path: root } = parseLocator(workspace.rootPath)
    const local = isLocalLocator(workspace.rootPath)
    const files = local ? localItemFs() : runtimeItemFs(() => withFileAccess(runtimes.resolve(runtimeId), { scopeId: workspaceId }).file)
    // A workspace joined to a server app: its files are the server's, so this
    // computer's granted paths approve none of them and none is recorded here
    // (Always-On Server REQ-026 AC5, GAP-032); until the server's own list is
    // served, no source file is approved there (fail closed).
    const joined = !local && workspaceJoinedToServerApp(workspaceId)
    const approvals = joined
      ? { approvedSourcePaths: async () => [] as string[] }
      : { approvedSourcePaths: listPersistentGrants, approveStandIn: recordPersistentGrant }
    const items = createWorkspaceItems({
      workspacePath: root, fs: files, extensions: extensionCatalogue, local, logger: log, ...approvals,
      mcpGrants: (await import('../externalTools/mcpSourceGrants')).workspaceMcpGrants(workspaceId),
      mcpChoices: async source => (await import('../externalTools/workspaceMcpSources')).sourceServerChoices(root, source),
      exampleFailure: async (extensionId, message) => {
        const extension = installedExtensions().entry(extensionId)
        if (extension?.buildChat && itemAgents.isActive(extension.buildChat)) await itemAgents.wake(extension.buildChat, extension.id + ' could not pass its source examples. ' + message)
      },
      notifySourceData: itemId => notifySourceItemPanels(workspaceId, itemId, { changes: [], action: 'refresh' }),
      isOpen: itemId => isItemOpen(workspaceId, itemId),
      builtInItems: caller => workspaceBuiltIns(workspaceId, root, local, caller),
      openItem: async itemId => !requestOrigin.getStore()?.openedByAsker && (await openItemPanel(workspaceId, itemId, null, { ...requestOrigin.getStore(), focus: false })).panelId !== null,
      requestJoin: (item, agent, narrative) => requestItemJoin(workspaceId, item, agent, narrative),
      agents: {
        ...itemAgents,
        attachedControllers: itemId => getWindowPanels().flatMap(panel => {
          if (panel.workspaceId !== workspaceId || panel.extensionItemId !== itemId) return []
          return attachedActors(panel)
        }),
      },
      inGitRepository: local ? inGitRepository : runtimeInGitRepository(() => runtimes.resolve(runtimeId).vcs, root, { scopeId: workspaceId }),
    })
    items.subscribe(change => { sendItemChange(workspaceId, change.item, change) })
    items.subscribeItems(event => {
      itemsChanged({ workspaceId, ...event } satisfies ExtensionItemsChanged)
      if (event.kind === 'pending') return
      void announceContext(workspaceId, event.itemId)
      if (event.kind === 'upgrade-failed') void announceUpgradeFailures(workspaceId, event.itemId)
      if (event.kind === 'deleted') cancelItemJoins(workspaceId, event.itemId)
    })
    await items.load()
    void reconcileItemJoins(workspaceId, items)
    return { items, files, root, local }
  })()
  workspaces.set(workspaceId, pending)
  void pending.catch(() => { if (workspaces.get(workspaceId) === pending) workspaces.delete(workspaceId) })
  return pending
}

export async function getWorkspaceItems(workspaceId: string): Promise<WorkspaceItems> { return (await getWorkspaceData(workspaceId)).items }

export async function closeWorkspaceItems(workspaceId: string): Promise<void> {
  const pending = workspaces.get(workspaceId)
  workspaces.delete(workspaceId)
  if (pending) await (await pending.catch(() => null))?.items.close()
}

/** A replace changed an extension's code: upgrade (and retry) its items in every open workspace (REQ-034.2, REQ-035.4). */
export async function upgradeExtensionItems(extensionId: string): Promise<void> {
  await Promise.all([...workspaces.values()].map(async pending => {
    try { await (await pending).items.upgradeExtension(extensionId) } catch (error) { log.error('[extensions] data upgrade failed: %O', error) }
  }))
}

// -----------------------------------------------------------------------------
// Panels: which item each shows, and what the host tells them
// -----------------------------------------------------------------------------

/** Panels this module opened or was told about, before their window reports them. */
const openedPanels = new Map<string, { workspaceId: string; itemId: string }>()
/** The record each panel was last opened at in this run; null once it was opened again with none. */
const landingRecords = new Map<string, string | null>()
/** Panels whose record to land on was sent before any page of theirs was listening for it. */
const unheardRecords = new Set<string>()
const pendingReveals = new Map<string, { panelId: string; workspaceId: string; windowId: number; record: string; resolve: (shown: boolean) => void }>()

// A panel opened at a record has no page yet when it is opened: its page hears the record,
// once, when it starts listening for one (REQ-014.3).
onPanelSubscribed(subscriber => {
  if (subscriber.topic === 'panel.revealRecord') {
    for (const [requestId, request] of pendingReveals) {
      if (request.panelId === subscriber.panelId && request.workspaceId === subscriber.workspaceId)
        sendToPanels('panel.revealRecord', { requestId, record: request.record }, panel => panel === subscriber)
    }
    return
  }
  if (subscriber.topic !== 'panel.record' || !unheardRecords.delete(subscriber.panelId)) return
  const record = landingRecords.get(subscriber.panelId)
  if (record) sendToPanels('panel.record', { record }, panel => panel === subscriber)
})

/** The record a panel was last opened at: what this run knows, else what its window restored with it (REQ-015.6). */
function landingRecord(panelId: string): string | null {
  if (landingRecords.has(panelId)) return landingRecords.get(panelId) ?? null
  return getWindowPanels().find(panel => panel.panelId === panelId)?.extensionRecordId ?? null
}

function panelItem(panelId: string): string | null {
  const reported = getWindowPanels().find(panel => panel.panelId === panelId)
  return reported?.extensionItemId ?? openedPanels.get(panelId)?.itemId ?? null
}

/** The item a panel only a joined screen shows, read from its record in the workspace's live layout
 *  (Always-On Server REQ-030, run log "Mirroring step 5"); the server's join wiring sets it. No window
 *  here reports such a panel, so `panelItem` never knows it. */
type ScreenPanelItem = (workspaceId: string, panel: { extensionId: string; panelId: string }) => Promise<string | null>
let screenPanelItem: ScreenPanelItem | null = null
export function setScreenPanelItem(read: ScreenPanelItem | null): void { screenPanelItem = read }
/** Per workspace: the layout reads for one change finish before the next change's, so a panel hears them in order. */
const screenChangeQueues = new Map<string, Promise<void>>()

/** A change to `itemId`'s data: to every panel showing it. A panel this app's windows report (or this
 *  module opened) is known at once; one only a screen shows is known by its layout record. */
function sendItemChange(workspaceId: string, itemId: string, payload: unknown): void {
  sendToPanels('data.change', payload, panel => panel.workspaceId === workspaceId && panelItem(panel.panelId) === itemId)
  const read = screenPanelItem
  if (!read) return
  // Only a joined screen's panels: a window's panel is reported, and the layout isn't read for folders no screen joined.
  const unknown = screenPanelSubscribers('data.change', panel => panel.workspaceId === workspaceId && panelItem(panel.panelId) === null)
  if (unknown.length === 0) return
  const next = (screenChangeQueues.get(workspaceId) ?? Promise.resolve()).then(async () => {
    const showing = new Set<string>()
    for (const panel of unknown) if (await read(workspaceId, panel).catch(() => null) === itemId) showing.add(`${panel.panelId} ${panel.extensionId}`)
    if (showing.size === 0) return
    sendToPanels('data.change', payload, panel => panel.workspaceId === workspaceId && panelItem(panel.panelId) === null && showing.has(`${panel.panelId} ${panel.extensionId}`))
  })
  screenChangeQueues.set(workspaceId, next)
  void next.finally(() => { if (screenChangeQueues.get(workspaceId) === next) screenChangeQueues.delete(workspaceId) })
}

/** Hears every items-changed event this app's windows hear (a joined screen's is relayed: REQ-030). */
const itemsChangedListeners = new Set<(event: ExtensionItemsChanged) => void>()
export function onItemsChanged(listener: (event: ExtensionItemsChanged) => void): () => void {
  itemsChangedListeners.add(listener)
  return () => { itemsChangedListeners.delete(listener) }
}
function itemsChanged(event: ExtensionItemsChanged): void {
  broadcastToAll(EXTENSION_ITEMS_CHANGED, event)
  for (const listener of [...itemsChangedListeners]) {
    try { listener(event) } catch (error) { log.warn('[extensions] an items-changed listener failed: %O', error) }
  }
}

async function panelContext(workspaceId: string, panelId: string, shown?: ShownOnScreen): Promise<ExtensionPanelContext> {
  const session = screenshotSessions.get(panelId)
  const itemId = session ? session.itemId : shown ? shown.itemId : panelItem(panelId)
  if (!itemId) return { item: null, record: null, readOnly: null }
  const items = session ? session.items : await getWorkspaceItems(workspaceId)
  const view = await items.view(itemId)
  if (!view || view.missing) return { item: null, record: null, readOnly: null }
  return { item: { id: view.id, name: view.name, kind: view.kind }, record: session ? null : shown ? shown.recordId : landingRecord(panelId), readOnly: view.readOnly }
}

/** An item was renamed, archived, restored or became read-only: its panels hear the new context (REQ-018.8). */
async function announceContext(workspaceId: string, itemId: string): Promise<void> {
  const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId && panel.type === 'extension' && panel.extensionItemId === itemId)
  for (const panel of panels) {
    const context = await panelContext(workspaceId, panel.panelId).catch(() => null)
    if (context) sendToPanels('panel.context', context, target => target.panelId === panel.panelId)
  }
}

/** A window that just mounted a panel reports it a moment later; wait for that briefly. */
async function waitForPanelItem(panelId: string): Promise<void> {
  for (let attempt = 0; attempt < 20 && !getWindowPanels().some(panel => panel.panelId === panelId) && !openedPanels.has(panelId); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

const pendingOpens = new Map<string, (reply: ExtensionOpenReply) => void>()

/** Ask the window that should show it to open or reveal an item's panel (REQ-014). */
async function openItemPanel(workspaceId: string, itemId: string, record: string | null, origin: RequestOrigin & { focus: boolean; fit?: boolean; raiseWindow?: boolean },
  /** The item as a joined server resolved it (REQ-030): nothing is read here, and the record is landed there. */
  served?: ExtensionOpenTarget): Promise<Omit<ExtensionOpenReply, 'requestId'> & { windowId?: number }> {
  let found: { extension: string; name: string; extensionPanelId: string } | null = null
  if (served) found = { extension: served.item.extension, name: served.item.name, extensionPanelId: served.extensionPanelId }
  else {
    const { items } = await getWorkspaceData(workspaceId)
    const view = await items.view(itemId)
    const extension = view ? installedExtensions().entry(view.extension) : undefined
    if (view && extension) found = { extension: view.extension, name: view.name, extensionPanelId: extension.declaration.panels[0]?.id ?? '' }
  }
  if (!found) return { panelId: null, alreadyOpen: false }
  const view = found
  const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId)
  const existing = panels.find(panel => panel.type === 'extension' && panel.extensionItemId === itemId)
  const originPanel = panels.find(panel => panel.panelId === origin.originPanelId) ?? panels.find(panel => panel.panelId === origin.placementGroupId)
    ?? (origin.actorId ? panels.find(panel => actorStore.actorForSession(`cate-agent:${workspaceId}:${panel.panelId}`)?.id === origin.actorId) : undefined)
  const window = (existing ? getWindow(existing.ownerWindowId) : undefined) ?? (originPanel ? getWindow(originPanel.ownerWindowId) : undefined) ?? windowShowingWorkspace(workspaceId)
  if (!window) {
    // No window here shows the workspace (the app serving with no window, or its windows on other
    // workspaces): the agent's open goes into the workspace's layout, which every screen showing it
    // shows (Always-On Server REQ-019), whoever is in control, as its other panels do. A person's open
    // here has no window to draw it, and a joined workspace's layout is its server's: neither is placed.
    const placed = served || !origin.byAgent ? null : await openViewerInLayout(workspaceId,
      { type: 'extension', extensionId: view.extension, extensionPanelId: view.extensionPanelId, itemId, recordId: record }, { title: view.name })
        .catch(error => { log.warn('[extensions] could not open an item with no window showing the workspace: %O', error); return null })
    if (!placed) return { panelId: existing?.panelId ?? null, alreadyOpen: !!existing }
    if (record) landPanel(workspaceId, itemId, placed.panelId, record)
    return { panelId: placed.panelId, alreadyOpen: placed.alreadyOpen }
  }
  const request: ExtensionOpenRequest = {
    requestId: randomBytes(8).toString('hex'), workspaceId, extensionId: view.extension, extensionPanelId: view.extensionPanelId,
    itemId, itemName: view.name, recordId: record,
    ...(originPanel ? { originPanelId: originPanel.panelId } : {}), ...(origin.placementGroupId ? { placementGroupId: origin.placementGroupId } : {}),
    ...(origin.actorId ? { actorId: origin.actorId } : {}), focus: origin.focus,
    ...(origin.fit ? { fit: true } : {}), ...(origin.byAgent ? { byAgent: true } : {}),
  }
  // The agent's open is drawn as its work until the window answers: a joined screen in control
  // would refuse the window's own change (Always-On Server REQ-020 AC4). A person's stays theirs.
  const drawn = origin.byAgent ? agentCommandForwarded(window.webContents.id) : undefined
  const reply = await new Promise<ExtensionOpenReply>(resolve => {
    const timer = setTimeout(() => { pendingOpens.delete(request.requestId); resolve({ requestId: request.requestId, panelId: existing?.panelId ?? null, alreadyOpen: !!existing }) }, 10_000)
    pendingOpens.set(request.requestId, answer => { clearTimeout(timer); pendingOpens.delete(request.requestId); resolve(answer) })
    sendToWindow(window.id, EXTENSION_OPEN_REQUEST, request)
  }).finally(() => drawn?.())
  if (reply.panelId && !served) landPanel(workspaceId, itemId, reply.panelId, record)
  if (reply.focused && origin.raiseWindow && !window.isDestroyed() && !window.isFocused()) focusWindow(window)
  return { panelId: reply.panelId, alreadyOpen: reply.alreadyOpen, windowId: window.id, ...(origin.focus ? { focused: reply.focused === true } : {}), ...(reply.fit ? { fit: reply.fit } : {}) }
}

/** Ask the owning panel to make a record visible; absence of a reply is not success. */
async function revealRecord(workspaceId: string, panelId: string, record: string, windowId: number): Promise<boolean> {
  const requestId = randomBytes(16).toString('hex')
  return new Promise(resolve => {
    const timer = setTimeout(() => { pendingReveals.delete(requestId); resolve(false) }, 5000)
    pendingReveals.set(requestId, { workspaceId, panelId, record, windowId, resolve: shown => { clearTimeout(timer); pendingReveals.delete(requestId); resolve(shown) } })
    sendToPanels('panel.revealRecord', { requestId, record }, panel => panel.panelId === panelId && panel.workspaceId === workspaceId)
  })
}

/** A panel was opened or revealed at a record (or at none): a page of it that is listening hears the
 *  record now, one not loaded yet when it starts listening, and its context names it (REQ-014.3). */
function landPanel(workspaceId: string, itemId: string, panelId: string, record: string | null): void {
  openedPanels.set(panelId, { workspaceId, itemId })
  if (!record) { landingRecords.set(panelId, null); unheardRecords.delete(panelId); return }
  landingRecords.set(panelId, record)
  const heard = sendToPanels('panel.record', { record }, panel => panel.panelId === panelId)
  if (heard) unheardRecords.delete(panelId)
  else unheardRecords.add(panelId)
}

// -----------------------------------------------------------------------------
// Needs input: asking for control (REQ-041), and a terminal caller's approval (REQ-007.8)
// -----------------------------------------------------------------------------

type ItemJoinPayload = { itemId: string; itemName: string; extensionId: string; recordPlural: string }
const isItemJoin = (record: Interrupt): record is Interrupt & { payload: ItemJoinPayload } => record.reason === 'join-request' && 'itemId' in record.payload

async function interrupts() { return (await import('../interrupts/ipcInterrupts')).getInterruptStore() }

function recordPluralOf(extensionId: string, kind: string): string {
  const data = installedExtensions().entry(extensionId)?.declaration.data
  const plurals = (data?.itemKinds[kind]?.records ?? []).map(record => data!.recordKinds[record]?.plural ?? `${record}s`)
  return plurals.length ? joinWords(plurals) : data?.itemKinds[kind]?.plural ?? 'it'
}

async function requestItemJoin(workspaceId: string, item: { id: string; name: string; extension: string; kind: string }, agent: { id: string; name: string }, narrative: string) {
  const authority = await interrupts()
  const existing = authority.listPending().find(record => record.workspaceId === workspaceId && record.actor.id === agent.id && isItemJoin(record) && record.payload.itemId === item.id)
  if (existing) return { requestId: existing.id, existing: true }
  const actor = actorStore.getActor(agent.id)
  if (!actor) throw new Error(englishT('extensions:dataService.actorIdentity'))
  const { codingManager } = await import('../../agent/main/codingManager')
  const record = authority.create({
    actor, workspaceId, source: codingManager.hasActorSession(agent.id) ? 'ask_user' : 'cate-ask', reason: 'join-request', narrative,
    payload: { itemId: item.id, itemName: item.name, extensionId: item.extension, recordPlural: recordPluralOf(item.extension, item.kind) } satisfies ItemJoinPayload,
    affordances: { accept: true, decline: true, cancel: true },
  })
  return { requestId: record.id }
}

/** The user's Allow: the agent joins the item's controllers. */
export async function applyItemJoinApproval(record: Interrupt): Promise<void> {
  if (!isItemJoin(record)) throw new Error(englishT('extensions:dataService.participationTarget'))
  await (await getWorkspaceItems(record.workspaceId)).grantControl(record.payload.itemId, record.actor.id)
}
export async function validateItemJoinApproval(record: Interrupt): Promise<void> {
  if (!isItemJoin(record)) throw new Error(englishT('extensions:dataService.participationTarget'))
  const view = await (await getWorkspaceItems(record.workspaceId)).view(record.payload.itemId)
  if (!view || view.missing) throw new Error(englishT('extensions:dataService.itemGone'))
  // Nothing in such an item can be changed, so an Allow would give nothing: it is refused here,
  // before the answer is recorded, and the request stays waiting (REQ-041.3, REQ-035.5).
  if (view.readOnly === 'newer-version' || view.readOnly === 'upgrade-failed') throw new ControlNotGiven(view.readOnly, view.name)
}
/** The grant itself turned the Allow down (the item became read-only after the check): nothing was
 *  given, so the recorded Allow is taken back and the request waits for a new one (REQ-041.3). */
export const itemJoinRefused = (error: unknown): boolean => error instanceof ControlNotGiven
export async function hasItemJoinMembership(record: Interrupt): Promise<boolean> {
  if (!isItemJoin(record)) return false
  try { return await (await getWorkspaceItems(record.workspaceId)).hasControl(record.payload.itemId, record.actor.id) } catch { return false }
}

/** An approval the user gave just before a restart is finished at the next load, as for boards. */
async function reconcileItemJoins(workspaceId: string, items: WorkspaceItems): Promise<void> {
  try {
    const [{ resolveJoinRequest }, { notifyParticipationResult }] = await Promise.all([import('../interrupts/participation'), import('../interrupts/ipcInterrupts')])
    const authority = await interrupts()
    for (const record of authority.list()) {
      if (record.workspaceId !== workspaceId || !isItemJoin(record) || record.state !== 'pending' || !record.joinApproval) continue
      try {
        const resolved = await resolveJoinRequest(authority, record.id, 'accept', record.joinApproval.answeredBy, current => items.grantControl((current.payload as ItemJoinPayload).itemId, current.actor.id), { refused: itemJoinRefused })
        if (resolved) await notifyParticipationResult(authority.get(record.id)!)
      } catch (error) { log.error('Could not recover an item control approval', error) }
    }
  } catch (error) { log.warn('[extensions] could not look over item control requests: %O', error) }
}

/** The item was deleted while a request was waiting: the request goes, and the agent is told (REQ-041 failure mode). */
function cancelItemJoins(workspaceId: string, itemId: string): void {
  void (async () => {
    const authority = await interrupts()
    const { notifyParticipationResult } = await import('../interrupts/ipcInterrupts')
    for (const record of authority.listPending()) {
      if (record.workspaceId !== workspaceId || !isItemJoin(record) || record.payload.itemId !== itemId) continue
      authority.resolve(record.id, 'cancel', { cancelledBy: 'human' })
      void notifyParticipationResult(authority.get(record.id)!).catch(() => undefined)
    }
  })().catch(error => log.warn('[extensions] could not cancel item control requests: %O', error))
}

/** A terminal caller's install or replace request, as a Needs input row carrying the card's content. */
function openApprovalRequest(approval: ExtensionApproval): string | undefined {
  const actor = approval.actorId ? actorStore.getActor(approval.actorId) : undefined
  if (!actor || !store) return undefined
  return store.create({ actor, workspaceId: approval.workspaceId, source: 'cate-ask', reason: 'authorize', reversibility: 'reversible',
    payload: { extensionApproval: approval }, affordances: { accept: true, decline: true } }).id
}
let store: Awaited<ReturnType<typeof interrupts>> | null = null

// -----------------------------------------------------------------------------
// Host API: cate.data.*, cate.extension.*, and the panel's own methods
// -----------------------------------------------------------------------------

export interface ExtensionHostCaller {
  onSourceWait?: (file: string) => void
  workspaceId: string
  /** The built-in agent in a chat, a terminal agent, or an extension's panel. */
  caller: 'cate-agent' | 'terminal' | 'first-party' | 'extension'
  actor?: Pick<Actor, 'id' | 'displayName'>
  /** The calling panel's extension (panel callers), and its panel. */
  extensionId?: string
  panelId?: string
  placementGroupId?: string
  /** The folder a CLI caller ran its command in (`extension add ./folder`). */
  originCwd?: string
  userApprovedPanelAction?: true
  selectedItem?: (id: string) => boolean
  attachedItem?: (id: string) => boolean
  /** A joined screen's panel (Always-On Server REQ-030): no window here reports it, so what it
   *  shows is read from its record in the workspace's live layout. */
  shownOnScreen?: ShownOnScreen
}

/** The item and record a joined screen's panel shows, from its layout record. */
export interface ShownOnScreen { itemId: string | null; recordId: string | null }

function dataCaller(host: ExtensionHostCaller): DataCaller | DataRefusal {
  if (host.caller === 'extension') return { kind: 'panel', extension: host.extensionId ?? '' }
  if (!host.actor) return refusal('no-actor', englishT('extensions:dataService.identifyActor', { command: String(BRAND.pinned.cliCommand) }))
  return {
    kind: 'agent', id: host.actor.id, name: host.actor.displayName,
    selectedItem: id => host.attachedItem?.(id) === true || host.selectedItem?.(id) === true,
  }
}

function originOf(host: ExtensionHostCaller, args: unknown): RequestOrigin {
  const group = (args as { placementGroupId?: unknown } | null)?.placementGroupId
  return { ...(host.panelId ? { originPanelId: host.panelId } : {}), ...(typeof group === 'string' ? { placementGroupId: group } : host.placementGroupId ? { placementGroupId: host.placementGroupId } : {}),
    ...(host.actor ? { actorId: host.actor.id } : {}), ...(host.caller !== 'extension' ? { byAgent: true } : {}) }
}

async function itemsFor(host: ExtensionHostCaller): Promise<WorkspaceItems | DataRefusal> {
  const session = host.panelId ? screenshotSessions.get(host.panelId) : undefined
  if (session) return session.items
  try { return await getWorkspaceItems(host.workspaceId) }
  catch (error) { return refusal('host-unavailable', error instanceof Error ? error.message : String(error)) }
}

/** `cate.data.<command>`. */
export async function runDataHostOperation(host: ExtensionHostCaller, command: string, args: unknown, recordAccess?: (item: { id: string; name: string }) => void): Promise<unknown> {
  const caller = dataCaller(host)
  if (isRefusal(caller)) return caller
  const items = await itemsFor(host)
  if (isRefusal(items)) return items
  const reference = (args as { item?: unknown } | null)?.item
  if (recordAccess && typeof reference === 'string') {
    try {
      const views = await items.listViews()
      const matches = views.filter(item => item.id === reference || item.name === reference)
      if (matches.length === 1) recordAccess({ id: matches[0].id, name: matches[0].name })
    } catch { /* Activity recording must not prevent the command. */ }
  }
  let selections: ReturnType<typeof answeredFiles> = []
  let editedItem: string | undefined
  if ((command === 'new' || command === 'set') && args && typeof args === 'object' && 'sources' in args) {
    if (caller.kind !== 'agent') return refusal('bad-args', englishT('extensions:dataRefusals.chooseFilesIn'))
    const input = args as Record<string, unknown>
    let extensionRef = input.extension
    if (command === 'set') {
      const views = (await items.listViews()).filter(i => i.id === input.item || i.name === input.item)
      if (views.length !== 1 || !(await items.hasControl(views[0].id, caller.id) || host.attachedItem?.(views[0].id))) return refusal('bad-args', englishT('extensions:dataRefusals.chooseControlledItem'))
      editedItem = views[0].id
      extensionRef = views[0].extension
    }
    const extension = typeof extensionRef === 'string' && extensionCatalogue.find(extensionRef, caller)
    if (!extension || !extension.installed) return refusal('no-such-extension', englishT('extensions:dataRefusals.chooseInstalledExtension'))
    try { selections = answeredFiles((await interrupts()).list(), host.workspaceId, caller.id, extension, input.sources) }
    catch (error) { return { ok: false, code: (error as SourceError).code, message: (error as Error).message } }
  }
  const onlySources = editedItem && selections.length && args && typeof args === 'object'
    && !['name', 'description', 'settings'].some(key => Object.hasOwn(args, key))
  const result = onlySources ? { item: { id: editedItem } }
    : command === 'attachmentUrl' ? await attachmentUrl(host, items, caller, args)
    : await requestOrigin.run(originOf(host, args), () => items.run(caller, command, args))
  if (selections.length && !isRefusal(result)) {
    const itemId = editedItem ?? (result as {item: {id: string}}).item.id
    try {
      for (const selected of selections) {
        if (selected.selection) await items.connectMcpSource(itemId, selected.id, selected.selection)
        else await items.connectSource(itemId, selected.id, selected.path, selected.access, selected.create, false)
      }
      // Once for them all: the tests run every example on copies of each file.
      if (selections.some(selected => !selected.selection)) await items.testSources(itemId)
    } catch (error) { return { ok: false, code: (error as SourceError).code ?? 'unreadable', message: (error as Error).message, item: itemId } }
  }
  if (recordAccess && !isRefusal(result)) {
    const item = (result as { item?: { id?: unknown; name?: unknown } } | null)?.item
    if (typeof item?.id === 'string' && typeof item.name === 'string') recordAccess({ id: item.id, name: item.name })
  }
  return result
}

async function attachmentUrl(host: ExtensionHostCaller, items: WorkspaceItems, caller: DataCaller, args: unknown): Promise<unknown> {
  const { item, record, name } = (args ?? {}) as { item?: unknown; record?: unknown; name?: unknown }
  if (typeof item !== 'string' || typeof record !== 'string' || typeof name !== 'string') return refusal('bad-args', englishT('extensions:dataService.attachmentUrlFields'))
  const found = await items.attachmentPath(caller, item, record, name)
  if (isRefusal(found)) return found
  const session = host.panelId ? screenshotSessions.get(host.panelId) : undefined
  const files = session ? localItemFs() : (await getWorkspaceData(host.workspaceId)).files
  const bytes = await files.readBinary(found.path)
  if (!bytes) return refusal('no-such-record', englishT('extensions:dataService.attachmentMissing', { name: String(name), record: String(record) }))
  return `data:${found.type};base64,${bytes.toString('base64')}`
}

const workspaceIsLocal = (workspaceId: string): boolean => { const info = getWorkspaceInfo(workspaceId); return !info?.rootPath || isLocalLocator(info.rootPath) }

// Each update reload waits for the open panels to finish rendering the installed version.
const updateChecks = new Map<string, { widths: Set<number>; logs: boolean }>()
const RELOAD_SCREENSHOT_WIDTHS_REQUIRED = 2
const checkKey = (entry: InstalledExtension, actorId: string | null) => `${entry.id}:${entry.version}:${actorId ?? ''}`
function checksFor(entry: InstalledExtension, actorId: string | null) {
  const key = checkKey(entry, actorId)
  let checks = updateChecks.get(key)
  if (!checks) { checks = { widths: new Set(), logs: false }; updateChecks.set(key, checks) }
  return checks
}
const pendingReloads = new Map<string, (ownerWindowId: number, reply: ExtensionPanelReloadReply) => void>()
const RELOAD_PREPARATION_TIMEOUT_MS = 60_000
const RELOAD_REPLY_GRACE_MS = 5_000
/** How long a joined screen's panel may take once it has answered: a page load and a grace. */
export const SCREEN_RELOAD_TIMEOUT_MS = PANEL_READY_TIMEOUT_MS + RELOAD_REPLY_GRACE_MS
/** An update's checked reload of `extensionId`'s panels: this app's windows' (`panels`) and every
 *  joined screen's (Always-On Server Fixes REQ-004 AC3). A window's panel that times out fails the
 *  reload; a screen's never blocks it: no answer in time, a screen that left, an older app that
 *  doesn't answer, or its own failure counts as deferred. `reloaded` and `held` name window panels. */
async function reloadUpdatePanels(extensionId: string, requestId: string, panels: WindowPanelInfo[], preserveFocus = false): Promise<{ error: string | null; reloaded: string[]; held: string[] }> {
  // Never `preserveFocus` on a screen: its program here already restarted, so a panel held back
  // would stay on a program that no longer runs (F-12); the screen gets no offer to reload later.
  const screens = reloadScreenPanels(extensionId, requestId)
  if (!panels.length && !screens.length) return { error: null, reloaded: [], held: [] }
  const started = performance.now()
  const owners = new Map<number, string[]>()
  const reloaded = new Set<string>()
  const held = new Set<string>()
  /** A window's panel and a screen's may share an id (the same layout): each is counted by owner. */
  const windowKey = (ownerWindowId: number, panelId: string) => `window:${ownerWindowId}/${panelId}`
  const screenKey = (screenId: string, panelId: string) => `screen:${screenId}/${panelId}`
  return new Promise(resolve => {
    type Waiting = { panelId: string; workspaceId?: string; screenId?: string; stage: string; timer: ReturnType<typeof setTimeout> }
    const remaining = new Map<string, Waiting>()
    const stops: Array<() => void> = []
    const finish = (error: string | null) => {
      for (const item of remaining.values()) clearTimeout(item.timer)
      for (const stop of stops.splice(0)) stop()
      pendingReloads.delete(requestId)
      forgetScreenReload(requestId)
      resolve({ error, reloaded: panels.map(panel => panel.panelId).filter(id => reloaded.has(id)), held: [...held] })
    }
    const done = (key: string) => {
      const item = remaining.get(key)
      if (item) clearTimeout(item.timer)
      remaining.delete(key)
      if (!remaining.size) finish(null)
    }
    const timeout = (key: string) => {
      const item = remaining.get(key)
      if (item?.screenId) {
        // A screen never holds the update up (REQ-004 AC3): its panel counts as deferred.
        log.info('[extension reload] pid=%d request=%s panel=%s screen=%s deferred: no answer after %d ms',
          process.pid, requestId, item.panelId, item.screenId, Math.round(performance.now() - started))
        return done(key)
      }
      log.warn('[extension reload] pid=%d request=%s extension=%s timed out after %d ms; waiting for %o',
        process.pid, requestId, extensionId, Math.round(performance.now() - started),
        [...remaining.values()].map(({ panelId, workspaceId, screenId, stage }) => ({ panelId, workspaceId, screenId, stage })))
      finish(englishT('extensions:dataRefusals.reloadTimedOut'))
    }
    const receive = (key: string, reply: ExtensionPanelReloadReply) => {
      const item = remaining.get(key)
      if (!item) return
      log.info('[extension reload] pid=%d request=%s panel=%s workspace=%s%s %s after %d ms',
        process.pid, requestId, reply.panelId, item.workspaceId ?? '', item.screenId ? ` screen=${item.screenId}` : '', reply.status, Math.round(performance.now() - started))
      if (reply.status === 'accepted' || reply.status === 'address') {
        if (item.stage !== 'navigating') item.stage = reply.status
        return
      }
      if (reply.status === 'navigating') {
        if (item.stage !== 'navigating') {
          item.stage = 'navigating'
          clearTimeout(item.timer)
          item.timer = setTimeout(() => timeout(key), PANEL_READY_TIMEOUT_MS + RELOAD_REPLY_GRACE_MS)
        }
        return
      }
      if (reply.status === 'failed') {
        if (!item.screenId) return finish(reply.error)
        log.warn('[extension reload] pid=%d request=%s panel=%s screen=%s failed there: %s', process.pid, requestId, reply.panelId, item.screenId, reply.error)
        return done(key)
      }
      if (!item.screenId && reply.status === 'ready') reloaded.add(reply.panelId)
      if (!item.screenId && reply.status === 'held') held.add(reply.panelId)
      done(key)
    }
    for (const panel of panels) {
      const key = windowKey(panel.ownerWindowId, panel.panelId)
      if (remaining.has(key)) continue
      const ids = owners.get(panel.ownerWindowId) ?? []
      ids.push(panel.panelId)
      owners.set(panel.ownerWindowId, ids)
      remaining.set(key, { panelId: panel.panelId, workspaceId: panel.workspaceId, stage: 'dispatched', timer: setTimeout(() => timeout(key), RELOAD_PREPARATION_TIMEOUT_MS) })
    }
    for (const { screenId, panelIds } of screens) {
      for (const panelId of panelIds) {
        const key = screenKey(screenId, panelId)
        // An app too old to answer says nothing: only a short wait for its first word.
        remaining.set(key, { panelId, screenId, stage: 'dispatched', timer: setTimeout(() => timeout(key), RELOAD_REPLY_GRACE_MS) })
      }
    }
    stops.push(subscribeWindowPanelRemoved(panel => {
      receive(windowKey(panel.ownerWindowId, panel.panelId), { requestId, panelId: panel.panelId, status: 'deferred' })
    }))
    stops.push(onScreenReloadReply((screenId, reply) => {
      if (reply.requestId !== requestId) return
      const key = screenKey(screenId, reply.panelId)
      // Its first word: from now on it has as long as a panel's page takes to load, never the
      // window's full preparation time, so a screen that answers and then hangs can't hold the
      // update (REQ-004 AC3).
      const item = remaining.get(key)
      if (item && item.stage === 'dispatched' && reply.status !== 'navigating') {
        clearTimeout(item.timer)
        item.timer = setTimeout(() => timeout(key), SCREEN_RELOAD_TIMEOUT_MS)
      }
      receive(key, reply)
    }))
    stops.push(onScreenLeft(screenId => {
      for (const [key, item] of [...remaining]) if (item.screenId === screenId) receive(key, { requestId, panelId: item.panelId, status: 'deferred' })
    }))
    pendingReloads.set(requestId, (ownerWindowId, reply) => receive(windowKey(ownerWindowId, reply.panelId), reply))
    for (const [ownerWindowId, panelIds] of owners) {
      log.info('[extension reload] pid=%d request=%s extension=%s dispatch to window=%d panels=%o',
        process.pid, requestId, extensionId, ownerWindowId, panelIds)
      sendToWindow(ownerWindowId, EXTENSION_PANEL_RELOAD, { extensionId, requestId, panelIds, ...(preserveFocus ? { preserveFocus: true } : {}) } satisfies ExtensionPanelReloadRequest)
    }
    for (const { screenId, panelIds } of screens) {
      log.info('[extension reload] pid=%d request=%s extension=%s asked screen=%s panels=%o', process.pid, requestId, extensionId, screenId, panelIds)
    }
  })
}

export function notifySourceItemPanels(workspaceId: string, itemId: string, change: Record<string, unknown>) {
  sendItemChange(workspaceId, itemId, { ...change, item: itemId })
}

async function callWorkspaceAction(host: ExtensionHostCaller, args: Record<string, unknown>, describe: boolean) {
  let saved: Awaited<ReturnType<typeof workspaceAction>> | undefined
  let activity: {title:string; item:string; itemName:string; icon?:string} | undefined
  try {
    const registry = installedExtensions()
    const panel = host.caller === 'extension'
    if (panel && args.extension !== undefined && args.extension !== host.extensionId) throw new SourceError('invalid-input', { key: 'extensions:actionCalls.panelOwnExtension' })
    if (!panel && !host.actor) throw new SourceError('no-actor', { key: 'extensions:actionCalls.needsActor' })
    const reference = panel ? host.extensionId : args.extension
    const entry = typeof reference === 'string' ? (panel ? registry.entry(reference) : registry.find(reference, host.actor?.id ?? null)) : null
    if (!entry || entry.removedAt) {
      if (!panel && typeof reference === 'string') {
        const pending = registry.approvals().find(request => request.kind === 'install' && request.state === 'pending'
          && request.workspaceId === host.workspaceId
          && (request.extensionId === reference || request.name.toLowerCase() === reference.trim().toLowerCase()))
        if (pending) throw new SourceError('approval-required', { key: 'extensions:actionCalls.approveInstall', params: { name: pending.name } })
      }
      throw new SourceError('not-found', { key: 'extensions:actionCalls.notInstalled' })
    }
    const data = await getWorkspaceData(host.workspaceId)
    if (!data.local) throw new SourceError('unreachable', { key: 'extensions:actionCalls.needsLocal' })
    if (isScreenshotPanelId(host.panelId)) throw new SourceError('read-only', { key: 'extensions:actionCalls.screenshotPreview' })
    // A panel acts only on the item it shows; related data is one item with several sources (REQ-038).
    const own = panel && host.panelId ? panelItem(host.panelId) : null
    let ownView: Awaited<ReturnType<typeof data.items.listViews>>[number] | undefined
    if (panel && host.panelId && args.item !== undefined) {
      ownView = own ? (await data.items.listViews(entry.id)).find(view => view.id === own) : undefined
      if (!ownView || (args.item !== ownView.id && args.item !== ownView.name)) throw new SourceError('invalid-input', { key: 'extensions:actionCalls.panelOwnItem' })
    }
    const requested = panel && host.panelId ? own : args.item
    const views = (await data.items.listViews(entry.id)).filter(view => !view.missing && (requested ? view.id === requested || view.name === requested : !view.archived))
    if (views.length !== 1) {
      const items = views.map(({ id, name }) => ({ id, name }))
      const choices = items.map(item => `${item.name} (${item.id})`).join(', ')
      throw new SourceError('item-required', choices ? { key: 'extensions:actionCalls.chooseItem', params: { choices } } : { key: 'extensions:actionCalls.noItem' }, { items })
    }
    const item = views[0]
    const context = await data.items.sourceContext(item.id)
    const by = host.actor ? { kind: 'agent' as const, id: host.actor.id, name: host.actor.displayName } : { kind: 'user' as const, through: entry.id }
    const name = describe ? 'describe' : args.action
    if (typeof name !== 'string') throw new SourceError('invalid-input', { key: 'extensions:actionCalls.nameRequired' })
    if (host.caller === 'cate-agent' && !describe) activity = {title:entry.declaration.actions?.[name]?.title ?? name,item:item.id,itemName:item.name,icon:entry.declaration.icon}
    const input = args.input ?? {}
    if (typeof input !== 'object' || Array.isArray(input)) throw new SourceError('invalid-input', { key: 'extensions:actionCalls.inputsObject' })
    const waitMs = args.waitMs
    if (waitMs !== undefined && (typeof waitMs !== 'number' || !Number.isSafeInteger(waitMs) || waitMs < 0)) throw new SourceError('invalid-input', { key: 'extensions:actionCalls.waitInvalid' })
    const limit = args.limit ?? 50
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) throw new SourceError('invalid-input', { key: 'extensions:actionCalls.limitInvalid' })
    const cursor = args.cursor
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^c_\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor.slice(2))))) throw new SourceError('invalid-input', { key: 'extensions:actionCalls.cursorInvalid' })
    let inputs: unknown[] | undefined
    if (args.inputLines !== undefined) {
      if (panel || host.caller === 'cate-agent') throw new SourceError('invalid-input', { key: 'extensions:actionCalls.inputObject' })
      if (!Array.isArray(args.inputLines) || !args.inputLines.length || args.inputLines.some(line => typeof line !== 'string')) throw new SourceError('invalid-input', { key: 'extensions:actionCalls.batchEmpty' })
      inputs = args.inputLines.map(line => { try { return JSON.parse(line) } catch { return null } })
    }
    const actionHost = { schema: entry.declaration, codeFolder: await registry.ensureCode(entry),
      workspace: {workspaceRoot:data.root,itemId:item.id,itemKind:context.file.kind,itemFolder:context.folder,by,bindings:context.bindings,
        mcpSources: context.file.mcpSources && (await import('../externalTools/workspaceMcpSources')).workspaceMcpCapabilities(host, entry.declaration.sources ?? {}, context.file.mcpSources, (id, problem) => data.items.reportMcpStatus(item.id, id, problem)),
        trackRecordWrite: (path, fingerprint) => data.items.trackRecordWrite(path, fingerprint),
        sourceWritten: entryId => data.items.observeSourceWrite(entryId),
        withItemLock: work => data.items.withItemLock(item.id, work),
        missingNames:Object.fromEntries(Object.entries(context.file.sources ?? {}).map(([id,source])=>[id,path.basename(source.path)]))},
    } satisfies Pick<Parameters<typeof workspaceAction>[0], 'schema' | 'codeFolder' | 'workspace'>
    const result: Awaited<ReturnType<typeof workspaceAction>> & {next?:string|null} = await workspaceAction({ ...actionHost, name, input: input as Record<string,unknown>, ...(inputs && {inputs}), dryRun: args.dryRun === true, describe, readOnly: !!item.readOnly || item.archived, waitMs, waiting: host.onSourceWait }).catch(error => {
      const details = (error as { details?: { change?: string; changed?: string[] } }).details
      if (details?.change && Array.isArray(details.changed) && details.changed.length) {
        try {
          const changed = details.changed
          notifySourceItemPanels(host.workspaceId, item.id, {changes: [], by, action:name, changed})
          // A joined screen's panel (REQ-030): not sent to this app's windows, which may show the same panel id.
          if (panel && host.panelId && !host.shownOnScreen) broadcastToAll(EXTENSION_SOURCE_UNDO, {workspaceId:host.workspaceId,itemId:item.id,panelId:host.panelId,
            change:details.change,summary:(error as Error).message} satisfies import('../../shared/extensionData').SourceUndoNotice)
        } catch(notificationError) { log.warn('[extensions] could not notify the panel of a partial change: %O',notificationError) }
      }
      throw error
    })
    if (result.change) saved=result
    if (!panel && !describe && !inputs && entry.declaration.actions?.[name]?.returns.type === 'records' && Array.isArray(result.result)) {
      const offset = typeof cursor === 'string' ? Number(cursor.slice(2)) : 0
      const end = offset + Math.min(limit,200)
      const total = result.result.length
      result.result = result.result.slice(offset,end)
      result.next = end < total ? `c_${end}` : null
    }
    // A joined screen's panel (REQ-030): no Undo notice in this app's windows, which may show the same panel id.
    if (panel && host.panelId && !host.shownOnScreen && name !== 'undo' && result.change && (!('undoable' in result) || result.undoable !== false)) {
      const summary = sourceActionSummary(name,entry.declaration.actions?.[name]?.title ?? name,result.result,result.changed)
      broadcastToAll(EXTENSION_SOURCE_UNDO, {workspaceId:host.workspaceId, itemId:item.id, panelId:host.panelId, change:result.change, summary} satisfies import('../../shared/extensionData').SourceUndoNotice)
    }
    if (name === 'refresh' || result.changed.length) {
      data.items.clearSourceNotice(item.id)
      // The user's own Refresh, from the notice or the panel, is when a newer look-alike sheet is offered (REQ-031.9).
      if (name === 'refresh' && host.caller === 'extension')
        await data.items.offerLookAlikeSheets(item.id).catch(error => log.warn('[extensions] could not look for look-alike sheets: %O', error))
      let sources = name === 'refresh' ? result.result : undefined
      if (name !== 'refresh' && Object.keys(context.file.mcpSources ?? {}).length) {
        try { sources = (await workspaceAction({ ...actionHost, name: 'refresh', input: {}, readOnly: true })).result }
        catch { sources = {} }
      }
      notifySourceItemPanels(host.workspaceId, item.id, {changes: [], by, action: name, changed: result.changed,
        ...(sources !== undefined && {sources})})
    }
    if (activity) {
      const row = result.result as {id?:unknown} | undefined
      const summary = sourceActionSummary(name,activity.title,result.result,result.changed)
      return {...result, activity:{...activity,summary,...(typeof row?.id === 'string' && {record:row.id})}}
    }
    return result
  } catch (error) {
    if (saved) {
      log.warn('[extensions] could not finish notifying the workspace of a completed change: %O',error)
      return {...saved,message:[saved.message,englishT('extensions:actionCalls.savedRefresh')].filter(Boolean).join(' '),...(activity&&{activity:{...activity,summary:activity.title}})}
    }
    const err = error as SourceError
    return {ok: false, code: err.code ?? 'unexpected', message: err.message ?? String(error), details: err.details ?? {}, ...(activity && {activity})}
  }
}

/** `cate.extension.<command>`. */
export async function runExtensionHostOperation(host: ExtensionHostCaller, command: string, args: unknown): Promise<unknown> {
  const registry = installedExtensions()
  const input = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const actorId = host.actor?.id ?? null
  // Results carry the command reference's keys and no others (§7.2). What only the chat's cards and
  // the CLI's lines for a person use comes under `labels`, when the request asks for it.
  const withLabels = input.withLabels === true
  if (command === 'askToFix') {
    const itemId = host.panelId && panelItem(host.panelId)
    if (host.caller !== 'extension' || !itemId || !host.panelId || !host.extensionId || typeof input.source !== 'string') return refusal('action-not-allowed', englishT('extensions:dataRefusals.chooseProblem'))
    const data = await getWorkspaceData(host.workspaceId)
    const ctx = await data.items.sourceContext(itemId)
    const known = extensionCatalogue.get(host.extensionId)
    const source = known?.declaration.sources?.[input.source], binding = ctx.bindings[input.source]
    if (ctx.file.extension !== host.extensionId || !known?.installedCodeFolder || !source || source.kind === 'mcp' || !binding)
      return refusal('bad-args', englishT('extensions:dataRefusals.noFileSource'))
    const { openInstalledFile } = await import('../actions/workspaceAction')
    const engine = await openInstalledFile(await known.installedCodeFolder(), source, binding)
    const flagged = (await engine.check()).find(p => (String(p.id) === String(input.row) || ('row' in p && p.row === input.row)) && p.problem === input.problem)
    if (!flagged) return refusal('bad-args', englishT('extensions:dataRefusals.problemGone'))
    const installed = await known.readSourceContract?.(source.contract)
    if (!installed) return refusal('bad-args', englishT('extensions:dataRefusals.contractUnreadable'))
    const contract = source.kind === 'document' ? installed : (await import('../sources/lookAlikeSheets')).contractOnSheet(installed, binding)
    // A joined screen's panel (REQ-030): its frame is on the screen, not in this app's windows; not sent (fails closed).
    if (host.shownOnScreen) return refusal('action-not-allowed', englishT('main:runtimeRpc.unknownMethod', { method: 'askToFix' }))
    broadcastToAll(EXTENSION_SOURCE_FIX, {workspaceId:host.workspaceId,panelId:host.panelId,itemId,sourceId:input.source,contract,
      row:{id:String(input.row),problem:flagged.problem,error:flagged.field ? flagged.field + ': ' + flagged.problem : flagged.problem}} satisfies import('../../shared/extensionData').SourceFixNotice)
    return {ok:true}
  }
  if (command === 'call' || command === 'describeActions') return callWorkspaceAction(host, input, command === 'describeActions')
  if (host.caller === 'extension' && command !== 'open') return refusal('action-not-allowed', englishT('extensions:dataService.panelCannotManageExtensions'))
  if (EXTENSION_REMOVE_SPELLINGS.includes(command)) return refusal('human-only', cliText('agentExtensions.humanOnlyRemove'))

  if (command === 'list') {
    const extensions = registry.list(actorId)
    const changes = input.forChatIndex === true && actorId && host.caller === 'cate-agent'
      ? extensionChangeNotes.read(actorId,extensions,input.changeCursor,input.known) : {}
    return {extensions,...changes}
  }
  if (command === 'add') {
    if (!host.actor) return refusal('no-actor', englishT('extensions:dataService.identifyInstaller', { command: String(BRAND.pinned.cliCommand), commandAlias: String(BRAND.pinned.cliCommand) }))
    const added = await registry.add(input.folder, { workspaceId: host.workspaceId, local: workspaceIsLocal(host.workspaceId), actorId, chat: host.caller === 'cate-agent', ...(host.originCwd ? { cwd: host.originCwd } : {}) }, input.notes)
    return isRefusal(added) ? added : extensionAddReply(added, withLabels)
  }
  if (command === 'open') return openForCaller(host, input)
  const reference = input.extension
  if (typeof reference !== 'string' || !reference.trim()) return refusal('bad-args', englishT('extensions:dataService.extensionRequired', { command: String(command) }))
  const entry = registry.find(reference, actorId)
  if (!entry) return refusal('no-such-extension', englishT('extensions:dataService.extensionMissing', { extension: String(reference) }))

  if (command === 'history') return extensionHistory(entry, input)
  if (command === 'describe') {
    const identifiers: Record<string,string> = {}
    if (entry.declaration.sources) {
      const folder = await registry.ensureCode(entry)
      for (const [id, source] of Object.entries(entry.declaration.sources)) {
        if (!('contract' in source) || !source.contract) continue
        try {
          const file = installedFilePath(folder, source.contract)
          if (!file) continue
          const contract = JSON.parse(await fs.readFile(file,'utf8'))
          if (typeof contract.identifier === 'string') identifiers[id] = contract.identifier
        } catch { /* A missing contract is reported by the source checks; help remains readable. */ }
      }
    }
    if (typeof input.action === 'string') {
      const help = actionHelp(entry.declaration, input.action, identifiers)
      return help ?? {ok:false,code:'not-found',message:englishT('extensions:dataRefusals.noSuchAction', { action: input.action, extension: entry.id }),details:{}}
    }
    const help = extensionHelp({...entry.declaration, name:registry.name(entry), whenToUse:registry.whenToUse(entry)},entry.version,identifiers)
    const items = await itemsFor(host)
    if (isRefusal(items)) return items
    const caller = dataCaller(host)
    if (isRefusal(caller)) return caller
    const described = await items.run(caller, 'describe', { target: entry.id })
    if (isRefusal(described)) return described
    const row = registry.listRow(entry)
    return { ...(described as Record<string, unknown>), source: row.source, version: entry.version, access: row.access, help }
  }
  if (command === 'reload') {
    const update = entry.updatePendingVersion === entry.version
    if (update) {
      const checks = checksFor(entry, actorId)
      if (checks.widths.size < RELOAD_SCREENSHOT_WIDTHS_REQUIRED || !checks.logs) {
        const checkedWidths = [...checks.widths].sort((a, b) => a - b)
        const message = [
          checkedWidths.length
            ? englishT('extensions:dataRefusals.reloadScreenshotsChecked', { widths: checkedWidths.join(', ') })
            : englishT('extensions:dataRefusals.reloadNoScreenshotsChecked'),
          ...(checks.logs ? [englishT('extensions:dataRefusals.reloadLogsChecked')] : []),
          ...(checkedWidths.length === 0 ? [englishT('extensions:dataRefusals.reloadTwoScreenshotsNeeded')] : []),
          ...(checkedWidths.length === 1 ? [englishT('extensions:dataRefusals.reloadSecondScreenshotNeeded')] : []),
          ...(!checks.logs ? [englishT('extensions:dataRefusals.reloadLogsNeeded')] : []),
        ].join(' ')
        return refusal('bad-args', message, { checkedWidths, logsChecked: checks.logs, requiredWidths: RELOAD_SCREENSHOT_WIDTHS_REQUIRED })
      }
    }
    const matchingPanels = () => getWindowPanels().filter(panel => panel.type === 'extension' && panel.extensionId === entry.id)
    const prepare = async () => {
      const { extensionManager } = await import('../extensions/ExtensionManager')
      await extensionManager.extensionCodeChanged(entry.id)
    }
    const restart = async () => {
      if (entry.declaration.server) await (await import('../extensions/ExtensionServerManager')).extensionServerManager.stopForExtension(entry.id)
    }
    const finishVersion = () => {
      const current = registry.entry(entry.id)
      return current?.version === entry.version && (current.updatePendingVersion !== entry.version || registry.noteReloaded(entry.id, entry.version))
    }
    const waitingPanels = new Set<string>()
    const applyReload = async (panelId: string) => {
      if (registry.entry(entry.id)?.version !== entry.version) return false
      await prepare()
      await restart()
      const panels = matchingPanels().filter(panel => entry.declaration.server || panel.panelId === panelId)
      const result = await reloadUpdatePanels(entry.id, randomBytes(12).toString('hex'), panels)
      if (result.error) {
        registry.noteReloadFailed(entry.id, entry.version, result.error)
        return false
      }
      if (!result.reloaded.includes(panelId)) return false
      waitingPanels.delete(panelId)
      return waitingPanels.size > 0 || finishVersion()
    }
    const offerUpdate = () => offerFocusedPanelAction(host.workspaceId, 'update', applyReload, entry.id)
    let protectedPanelId = await offerUpdate()
    if (!protectedPanelId) {
      await prepare()
      if (entry.declaration.server) protectedPanelId = await offerUpdate()
    } else if (!entry.declaration.server) await prepare()
    if (protectedPanelId) waitingPanels.add(protectedPanelId)
    const panels = matchingPanels()
    const waitingForServer = protectedPanelId && entry.declaration.server
    let reloaded: string[] = []
    let deferred = waitingForServer ? [...new Set([protectedPanelId, ...panels.map(panel => panel.panelId)])] : protectedPanelId ? [protectedPanelId] : []
    if (!waitingForServer) {
      await restart()
      const eligible = panels.filter(panel => panel.panelId !== protectedPanelId)
      const result = await reloadUpdatePanels(entry.id, randomBytes(12).toString('hex'), eligible, true)
      if (result.error) {
        registry.noteReloadFailed(entry.id, entry.version, result.error)
        return refusal('host-unavailable', englishT('extensions:dataRefusals.reloadFailed', { error: result.error }))
      }
      reloaded = result.reloaded
      deferred = [...deferred, ...result.held]
      for (const panelId of result.held) waitingPanels.add(panelId)
      await Promise.all(result.held.map(panelId => {
        const panel = eligible.find(candidate => candidate.panelId === panelId)
        return panel && offerPanelActionToWindow(getWindow(panel.ownerWindowId)?.webContents, panel.workspaceId, 'update', applyReload, entry.id, panelId)
      }))
      if (!deferred.length && update && !finishVersion()) return refusal('host-unavailable', englishT('extensions:dataRefusals.reloadVersionChanged'))
    }
    return { extension: entry.id, version: entry.version, reloaded, ...(deferred.length ? { deferred } : {}), ...(withLabels ? { labels: { name: registry.name(entry) } } : {}) }
  }
  if (command === 'logs') {
    const { extensionServerManager } = await import('../extensions/ExtensionServerManager')
    const state = entry.declaration.server ? serverStateWord(extensionServerManager.getState(entry.id, host.workspaceId) ?? 'IDLE') : null
    const result = extensionLogs.logs(entry.id, { since: input.since, limit: input.limit }, state)
    if (!isRefusal(result) && entry.updatePendingVersion === entry.version) checksFor(entry, actorId).logs = true
    return result
  }
  if (command === 'screenshot') {
    const result = await screenshot(host, entry, input)
    if (entry.updatePendingVersion === entry.version && !isRefusal(result) && result && typeof result === 'object') {
      const shot = result as { width?: unknown; timedOut?: boolean; errors?: unknown[]; loadFailures?: unknown[] }
      if (typeof shot.width === 'number' && !shot.timedOut && !shot.errors?.length && !shot.loadFailures?.length) checksFor(entry, actorId).widths.add(shot.width)
    }
    return result
  }
  return refusal('bad-args', englishT('extensions:dataService.unknownCommand', { command: String(command) }))
}

async function openForCaller(host: ExtensionHostCaller, input: Record<string, unknown>): Promise<unknown> {
  const target = input.target ?? input.item ?? input.extension
  if (typeof target !== 'string' || !target.trim()) return refusal('bad-args', englishT('extensions:dataService.openTargetRequired'))
  if (input.record !== undefined && typeof input.record !== 'string') return refusal('bad-args', englishT('extensions:dataService.recordId'))
  if (input.show !== undefined && typeof input.show !== 'boolean') return refusal('bad-args', englishT('extensions:dataService.booleanShow'))
  if (input.fit !== undefined && typeof input.fit !== 'boolean') return refusal('bad-args', englishT('extensions:fit.invalidFlag'))
  const caller = dataCaller(host)
  if (isRefusal(caller)) return caller
  // A panel being rendered for a screenshot opens nothing for the user (REQ-026.4): it is answered
  // as if the item opened, from the copy it is rendered against.
  if (host.caller === 'extension' && isScreenshotPanelId(host.panelId)) {
    const session = screenshotSessions.get(host.panelId!)
    if (!session) return refusal('host-unavailable', englishT('extensions:dataService.screenshotFinished'))
    const shown = await session.items.resolveOpenTarget(caller, target, input.record as string | undefined)
    if (isRefusal(shown)) return shown
    return { panelId: null, item: { id: shown.item.id, name: shown.item.name }, record: shown.record, focused: false, alreadyOpen: false }
  }
  let data: WorkspaceData
  try { data = await getWorkspaceData(host.workspaceId) } catch (error) { return refusal('host-unavailable', error instanceof Error ? error.message : String(error)) }
  const resolved = await data.items.resolveOpenTarget(caller, target, input.record as string | undefined)
  if (isRefusal(resolved)) return resolved
  const extension = installedExtensions().entry(resolved.item.extension)
  if (extension && !extension.removedAt && extension.declaration.server && !data.local) return refusal('not-local', englishT('extensions:dataService.localOnly', { command: String(installedExtensions().name(extension)) }))
  const show = input.show === true
  const fit = input.fit === true && host.caller !== 'extension'
  const changesView = show || fit || !!resolved.record
  if (changesView && host.caller !== 'extension' && !host.userApprovedPanelAction) {
    const protectedPanel = await offerFocusedPanelAction(host.workspaceId, 'reveal', async () => {
      const result = await openForCaller({ ...host, userApprovedPanelAction: true }, { ...input, show: true }) as { focused?: boolean }
      return result.focused === true
    }, undefined, show || fit ? undefined : resolved.item.id)
    if (protectedPanel) {
      const existing = getWindowPanels().find(panel => panel.workspaceId === host.workspaceId && panel.extensionItemId === resolved.item.id)
      return { panelId: existing?.panelId ?? null, item: { id: resolved.item.id, name: resolved.item.name }, record: resolved.record,
        focused: false, alreadyOpen: !!existing, deferred: true }
    }
  }
  const opened = await openItemPanel(host.workspaceId, resolved.item.id, resolved.record, { ...originOf(host, input), focus: show, fit, raiseWindow: host.userApprovedPanelAction })
  const recordShown = show && opened.focused && opened.panelId && opened.windowId !== undefined && resolved.record
    ? await revealRecord(host.workspaceId, opened.panelId, resolved.record, opened.windowId) : false
  // The building chat showing it is what makes a checked extension ready (REQ-009.2); that call adds no card of its own.
  const madeReady = installedExtensions().noteOpened(resolved.item.extension, host.actor?.id ?? null)
  return { panelId: opened.panelId, item: { id: resolved.item.id, name: resolved.item.name }, record: resolved.record, focused: opened.focused === true, alreadyOpen: opened.alreadyOpen,
    ...(fit ? { fit: opened.fit ?? { status: 'unavailable', reason: opened.panelId ? 'measurement-unavailable' : 'not-opened' } } : {}),
    ...(show && resolved.record ? { recordShown } : {}), ...(madeReady && input.withLabels === true ? { labels: { madeReady: true } } : {}) }
}

/** The item an extension panel shows, for its row of `cate.panel.list` (REQ-054): null once the item is deleted. */
export async function panelListItem(workspaceId: string, itemId: string): Promise<{ id: string; name: string; kind: string } | null> {
  const view = await (await getWorkspaceItems(workspaceId)).view(itemId)
  return view ? { id: view.id, name: view.name, kind: view.kind } : null
}

/** The panel's own methods: `cate.panel.attach`, `.context`, `.ready`. */
export async function runPanelHostOperation(host: ExtensionHostCaller, method: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const panelId = host.panelId ?? ''
  if (method === 'cate.panel.revealRecordResult') {
    const pending = typeof args.requestId === 'string' ? pendingReveals.get(args.requestId) : undefined
    if (pending && pending.panelId === panelId && pending.workspaceId === host.workspaceId) {
      const b = args.bounds && typeof args.bounds === 'object' ? args.bounds as Record<string, unknown> : undefined
      const valid = b && ['x', 'y', 'width', 'height', 'viewportWidth', 'viewportHeight'].every(key => typeof b[key] === 'number' && Number.isFinite(b[key]))
        && (b.x as number) >= 0 && (b.y as number) >= 0 && (b.width as number) > 0 && (b.height as number) > 0
        && (b.viewportWidth as number) > 0 && (b.viewportHeight as number) > 0
        && (b.x as number) + (b.width as number) <= (b.viewportWidth as number) + 1 && (b.y as number) + (b.height as number) <= (b.viewportHeight as number) + 1
      if (args.shown === true && valid) sendToWindow(pending.windowId, EXTENSION_FRAME_TARGET, { workspaceId: pending.workspaceId, panelId, bounds: b })
      pending.resolve(args.shown === true)
    }
    return { ok: true }
  }
  if (method === 'cate.panel.ready') { screenshotSessions.get(panelId)?.ready(); return { ok: true } }
  if (method === 'cate.panel.attach' && !screenshotSessions.has(panelId) && !host.shownOnScreen) await waitForPanelItem(panelId)
  try { return await panelContext(host.workspaceId, panelId, host.shownOnScreen) } catch { return { item: null, record: null, readOnly: null } satisfies ExtensionPanelContext }
}
export const PANEL_HOST_METHODS = ['cate.panel.attach', 'cate.panel.context', 'cate.panel.ready', 'cate.panel.revealRecordResult']

// -----------------------------------------------------------------------------
// extension screenshot (REQ-026)
// -----------------------------------------------------------------------------

interface ScreenshotSession { items: WorkspaceItems; itemId: string | null; theme: ReturnType<typeof extensionPanelTheme>; ready(): void }
const screenshotSessions = new Map<string, ScreenshotSession>()

function activeTheme() {
  const settings = getAllSettings()
  return resolveTheme(settings, settings.activeThemeId ?? 'system', nativeTheme.shouldUseDarkColors)
}

async function copyTree(files: ItemFs, from: string, to: string): Promise<void> {
  await fs.mkdir(to, { recursive: true })
  for (const entry of await files.list(from)) {
    // The change log and backups are not part of what a panel shows.
    // Nor is a symbolic link: copying one would read whatever it points at (REQ-031.3).
    if (entry.name === '.history' || entry.name === '.backups' || entry.isSymlink) continue
    const source = files.join(from, entry.name)
    if (entry.isDirectory) await copyTree(files, source, path.join(to, entry.name))
    else { const bytes = await files.readBinary(source); if (bytes) await fs.writeFile(path.join(to, entry.name), bytes) }
  }
}

/** A throwaway workspace holding one item: the extension's sample data, or a copy of a real item.
 *  Whatever the panel does during the render lands there and is deleted with it. */
async function screenshotWorkspace(host: ExtensionHostCaller, entry: InstalledExtension, itemReference: string | undefined): Promise<{ root: string; items: WorkspaceItems; itemId: string | null } | DataRefusal> {
  const root = await fs.mkdtemp(path.join(appTempFolder(), 'extension-shot-'))
  const fail = async (problem: DataRefusal) => { await fs.rm(root, { recursive: true, force: true }); return problem }
  const data = entry.declaration.data
  let itemId: string | null = null
  if (itemReference !== undefined) {
    const real = await getWorkspaceData(host.workspaceId)
    const view = await real.items.resolveOpenTarget({ kind: 'user' }, itemReference)
    if (isRefusal(view)) return fail(view)
    if (view.item.extension !== entry.id) return fail(refusal('no-such-item', englishT('extensions:dataService.itemOutsideExtension', { item: String(view.item.name), extension: String(installedExtensions().name(entry)) })))
    const found = await real.items.view(view.item.id)
    if (!found || found.missing) return fail(refusal('no-such-item', englishT('extensions:dataService.itemMissing', { item: String(itemReference) })))
    itemId = found.id
    await copyTree(real.files, real.files.join(real.root, found.path), path.join(root, PROJECT_DIR, 'extensions', entry.id, itemId))
  } else if (data.sample && entry.source) {
    itemId = 'itm_000000'
    const folder = path.join(root, PROJECT_DIR, 'extensions', entry.id, itemId)
    await copyTree(localItemFs(), path.join(await installedExtensions().ensureCode(entry), data.sample), folder)
    // The sample is an item folder; what identifies it is filled in here.
    let sample: Record<string, unknown> = {}
    try { sample = (parseYaml(await fs.readFile(path.join(folder, 'item.yaml'), 'utf8')) ?? {}) as Record<string, unknown> } catch { /* a sample with records only */ }
    const kinds = Object.keys(data.itemKinds)
    const kind = typeof sample.kind === 'string' && kinds.includes(sample.kind) ? sample.kind : kinds.find(name => !data.itemKinds[name]!.single) ?? kinds[0] ?? ''
    await fs.writeFile(path.join(folder, 'item.yaml'), stringifyYaml({
      id: itemId, extension: entry.id, kind, name: typeof sample.name === 'string' && sample.name ? sample.name : 'Sample',
      description: typeof sample.description === 'string' ? sample.description : '', settings: sample.settings && typeof sample.settings === 'object' ? sample.settings : {},
      formatVersion: typeof sample.formatVersion === 'number' ? sample.formatVersion : data.formatVersion, created: typeof sample.created === 'string' ? sample.created : new Date().toISOString(),
      archivedAt: null, controllers: [],
    }))
  }
  const items = createWorkspaceItems({ workspacePath: root, fs: localItemFs(), extensions: extensionCatalogue, local: true, logger: log, isOpen: () => true })
  await items.load()
  if (!itemId || !(await items.view(itemId))) {
    // No sample: the single kind's one item, or an empty new one.
    const single = singleKindOf(data)
    if (single) { const target = await items.resolveOpenTarget({ kind: 'user' }, entry.id); itemId = isRefusal(target) ? null : target.item.id }
    else {
      const kind = Object.keys(data.itemKinds)[0]
      const made = kind ? await items.run({ kind: 'user' }, 'new', { extension: entry.id, name: 'Sample', kind }) : null
      itemId = made && !isRefusal(made) ? (made as { item: { id: string } }).item.id : null
    }
  }
  return { root, items, itemId }
}

async function screenshot(host: ExtensionHostCaller, entry: InstalledExtension, input: Record<string, unknown>): Promise<unknown> {
  const settings = getAllSettings()
  const options = screenshotOptions({ width: input.width, theme: input.theme, out: input.out }, activeTheme(), settings.customThemes ?? [])
  if (isRefusal(options)) return options
  if (input.item !== undefined && typeof input.item !== 'string') return refusal('bad-args', englishT('extensions:dataService.itemName'))
  if (entry.declaration.server && !workspaceIsLocal(host.workspaceId)) return refusal('not-local', englishT('extensions:dataService.localOnly', { command: String(installedExtensions().name(entry)) }))
  const workspace = await screenshotWorkspace(host, entry, input.item as string | undefined)
  if (isRefusal(workspace)) return workspace
  const panelId = `${SCREENSHOT_PANEL_PREFIX}${randomBytes(6).toString('hex')}`
  let markReady: () => void = () => {}
  const ready = new Promise<void>(resolve => { markReady = resolve })
  screenshotSessions.set(panelId, { items: workspace.items, itemId: workspace.itemId, theme: extensionPanelTheme(options.theme), ready: markReady })
  try {
    const [{ getProxyUrlFor }, { renderExtensionScreenshot }] = await Promise.all([import('../extensions/proxyServer'), import('../extensions/extensionScreenshot')])
    // A program the page needs is held for the screenshot while it renders, and let go after
    // (the proxy's requests start no program nothing holds, GAP-063).
    const proxy = await getProxyUrlFor({ extensionId: entry.id, workspaceId: host.workspaceId, panelId, ...(entry.declaration.server ? { sender: { screenId: panelId } } : {}) })
    if (!proxy || !('url' in proxy)) return refusal('no-such-extension', proxy && 'error' in proxy ? proxy.error : englishT('extensions:dataService.itemCannotShow', { item: String(installedExtensions().name(entry)) }))
    const outPath = options.out
      ? path.resolve(options.out.startsWith('~/') ? path.join(os.homedir(), options.out.slice(2)) : options.out)
      : uniqueScreenshotPath(path.join(appTempFolder(app.getPath('temp')), 'screenshots'), `${entry.id}-${options.width}`)
    return await renderExtensionScreenshot({ url: proxy.url, preloadPath: proxy.preloadPath, partition: `ext-shot-${entry.id}`, width: options.width, outPath, ready })
  } catch (error) {
    return refusal('write-failed', englishT('extensions:dataService.screenshotFailed', { detail: String(error instanceof Error ? error.message : String(error)) }))
  } finally {
    if (entry.declaration.server) {
      const { extensionServerManager } = await import('../extensions/ExtensionServerManager')
      extensionServerManager.disposeForScreen(panelId)
    }
    screenshotSessions.delete(panelId)
    await workspace.items.close().catch(() => undefined)
    await fs.rm(workspace.root, { recursive: true, force: true }).catch(() => undefined)
  }
}

// -----------------------------------------------------------------------------
// Failed upgrades (REQ-035)
// -----------------------------------------------------------------------------

async function upgradeFailures(workspaceId: string, onlyItem?: string): Promise<UpgradeFailureNotice[]> {
  const items = await getWorkspaceItems(workspaceId)
  const registry = installedExtensions()
  const notices: UpgradeFailureNotice[] = []
  for (const notice of await items.pendingUpgradeNotices()) {
    if (onlyItem && notice.itemId !== onlyItem) continue
    const entry = registry.entry(notice.extension)
    const view = await items.view(notice.itemId)
    const data = entry?.declaration.data
    notices.push({
      workspaceId, itemId: notice.itemId, itemName: notice.name, extensionId: notice.extension, extensionName: entry ? registry.name(entry) : notice.extension,
      kindLabel: (view && data?.itemKinds[view.kind]?.label) ?? 'item', recordPlural: view ? recordPluralOf(notice.extension, view.kind) : 'records',
      version: notice.failure.version, fromFormat: notice.failure.fromFormat, toFormat: notice.failure.toFormat, error: notice.failure.error,
    })
  }
  return notices
}

async function announceUpgradeFailures(workspaceId: string, itemId: string): Promise<void> {
  try { for (const notice of await upgradeFailures(workspaceId, itemId)) broadcastToAll(EXTENSION_UPGRADE_FAILED, notice) }
  catch (error) { log.warn('[extensions] could not announce a failed upgrade: %O', error) }
}

// -----------------------------------------------------------------------------
// The renderer's bridge
// -----------------------------------------------------------------------------

/** Where a user's item action comes from: a window of this app (its IPC event), or a joined screen
 *  (REQ-030), which the server's `extensions` service judged first and gave only the actions that act
 *  on the workspace's data (extensionsServed.ts SCREEN_ITEM_ACTIONS). */
type ActionFrom = { win: BrowserWindow | null; screen?: true }

async function itemAction(from: ActionFrom, request: ExtensionItemAction): Promise<unknown> {
  const inApp = !!from.win || from.screen === true
  const data = await getWorkspaceData(request.workspaceId)
  const user: DataCaller = { kind: 'user' }
  switch (request.action) {
    case 'rename': { const result = await data.items.run(user, 'set', { item: request.itemId, name: request.name }); return isRefusal(result) ? result : { ok: true } }
    case 'archive': case 'restore': { const result = await data.items.run(user, request.action, { item: request.itemId }); return isRefusal(result) ? result : { ok: true } }
    case 'undoSourceChange': {
      if (!inApp) return refusal('bad-args', englishT('extensions:dataRefusals.undoIn'))
      const item = await data.items.view(request.itemId)
      if (!item) return refusal('no-such-item', englishT('extensions:dataRefusals.itemNotFound'))
      return callWorkspaceAction({workspaceId:request.workspaceId,caller:'extension',extensionId:item.extension},
        {item:item.id,action:'undo',input:{change:request.change}},false)
    }
    case 'dismissInterruptedChanges': {
      if (!inApp) return refusal('bad-args', englishT('extensions:bands.dismissElsewhere'))
      await data.items.dismissInterruptedChanges(request.itemId)
      return { ok: true }
    }
    case 'refreshSources': {
      if (!inApp) return refusal('bad-args', englishT('extensions:dataRefusals.refreshIn'))
      const item = await data.items.view(request.itemId)
      if (!item) return refusal('no-such-item', englishT('extensions:dataRefusals.itemNotFound'))
      const panelId = request.panelId && panelItem(request.panelId) === item.id ? request.panelId : undefined
      return callWorkspaceAction({ workspaceId: request.workspaceId, caller: 'extension', extensionId: item.extension, panelId }, { item: item.id, action: 'refresh' }, false)
    }
    case 'serverQuestionChoices': {
      if (!inApp || request.question?.kind !== 'mcp' || !Array.isArray(request.question.tools?.read))
        return refusal('bad-args', englishT('extensions:dataRefusals.chooseServerIn'))
      return (await import('../externalTools/workspaceMcpSources')).sourceServerChoices(data.root, request.question)
    }
    case 'mcpChoices':
      if (!inApp) return refusal('bad-args', englishT('extensions:dataRefusals.chooseServerIn'))
      return data.items.mcpChoices(request.itemId, request.sourceId)
    case 'connectMcpSource':
      if (!inApp) return refusal('bad-args', englishT('extensions:dataRefusals.chooseServerIn'))
      try {
        await data.items.connectMcpSource(request.itemId, request.sourceId, request.selection)
        return { ok: true }
      } catch (error) { return { ok: false, code: (error as SourceError).code ?? 'unreachable', message: error instanceof Error ? error.message : String(error) } }
    case 'disconnectSource': case 'connectSource': case 'acceptSourceSuggestion': {
      const win = from.win
      if (!inApp) return refusal('bad-args', englishT('extensions:dataRefusals.chooseSourcesIn'))
      try {
        if (request.action === 'disconnectSource') await data.items.disconnectSource(request.itemId, request.sourceId)
        else {
          if (request.action === 'acceptSourceSuggestion') {
            if (!win) return refusal('bad-args', englishT('extensions:dataRefusals.chooseSourcesIn'))
            const row = (await data.items.sourceRows(request.itemId)).find(r => r.id === request.sourceId)
            if (!row?.suggestion || row.suggestion.path !== request.path) throw new SourceError('source-missing', { key: 'extensions:actionCalls.locateAgain' })
            const { grantFileAccess } = await import('../ipc/pathValidation')
            const { forwardFileGrant } = await import('../runtime/runtimeManager')
            const approved = await grantFileAccess(win.id, request.path)
            await recordPersistentGrant(approved)
            forwardFileGrant(approved, win.id)
          }
          await data.items.connectSource(request.itemId, request.sourceId, request.path, request.access, request.create)
        }
        return { ok: true }
      } catch (error) {
        return { ok: false, code: (error as SourceError).code ?? 'unreadable', message: error instanceof Error ? error.message : String(error) }
      }
    }
    case 'switchToLookAlikeSheet': case 'keepSheet': {
      if (!inApp) return refusal('bad-args', englishT('extensions:dataRefusals.chooseSourcesIn'))
      try {
        if (request.action === 'keepSheet') await data.items.keepSheet(request.itemId, request.sourceId, request.sheet)
        else await data.items.switchToLookAlikeSheet(request.itemId, request.sourceId, request.sheet)
        return { ok: true }
      } catch (error) {
        const err = error as SourceError
        const reason = (err.details as { reason?: unknown } | undefined)?.reason
        return { ok: false, code: err.code ?? 'unreadable', message: err.message ?? String(error), ...(reason !== undefined && { reason }) }
      }
    }
    case 'deleteInfo': return data.items.deleteInfo(request.itemId)
    case 'release': return data.items.releaseChanges(request.itemId, typeof request.note === 'string' ? request.note : undefined)
    case 'dismissPendingChanges': return {
      ok: !!inApp && typeof request.cursor === 'string' && await data.items.dismissPendingChanges(request.itemId, request.cursor),
    }
    case 'delete': return data.items.deleteItem(request.itemId)
    case 'keep': return data.items.keepInWorkspace(request.itemId, request.destination)
    case 'pickFolder': {
      const view = await data.items.view(request.itemId)
      if (!view) return null
      // The folder picker shows this computer's folders: it can't choose one on a remote host.
      if (!data.local) return refusal('not-local', englishT('extensions:dataService.remoteFolderPicker'), { reason: 'remote-workspace' })
      const suggested = view.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || view.id
      const owner = from.win
      const options = { defaultPath: path.join(data.root, suggested), properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
      const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
      return picked.canceled ? null : picked.filePaths[0] ?? null
    }
    case 'single': {
      if (typeof request.kind === 'string') {
        const declared = installedExtensions().entry(request.extensionId)?.declaration.data.itemKinds[request.kind]
        if (!declared?.single) return null
        // Listing makes a single kind's item when it has none yet.
        return (await data.items.listViews(request.extensionId)).find(view => view.kind === request.kind) ?? null
      }
      const target = await data.items.resolveOpenTarget(user, request.extensionId)
      return isRefusal(target) ? null : data.items.view(target.item.id)
    }
    case 'new': {
      if (typeof request.extensionId !== 'string' || typeof request.kind !== 'string' || typeof request.name !== 'string') return refusal('bad-args', englishT('extensions:dataService.newItemFields'))
      const made = await requestOrigin.run({ openedByAsker: true }, () => data.items.run(user, 'new', { extension: request.extensionId, kind: request.kind, name: request.name }))
      if (isRefusal(made)) return made
      return (await data.items.view((made as { item: { id: string } }).item.id)) ?? refusal('write-failed', englishT('extensions:dataService.newItemUnreadable'))
    }
    case 'openTarget': {
      // With no record the item itself is the target: a search result for the item's own name.
      const recordId = request.recordId
      if (typeof request.itemId !== 'string' || (recordId !== undefined && typeof recordId !== 'string')) return refusal('bad-args', englishT('extensions:dataService.nameOpenTarget'))
      const target = await data.items.resolveOpenTarget(user, request.itemId, recordId)
      if (isRefusal(target)) return target
      const extensionPanelId = installedExtensions().entry(target.item.extension)?.declaration.panels[0]?.id
      if (!extensionPanelId || (recordId !== undefined && !target.record)) return refusal('no-such-extension', englishT('extensions:dataService.noItemPanel', { item: String(target.item.name) }))
      return { item: target.item, record: recordId === undefined ? null : target.record ?? null, extensionPanelId } satisfies ExtensionOpenTarget
    }
    case 'landOn': {
      if (typeof request.itemId !== 'string' || typeof request.panelId !== 'string' || typeof request.recordId !== 'string') return refusal('bad-args', englishT('extensions:dataService.nameOpenedAtTarget'))
      landPanel(request.workspaceId, request.itemId, request.panelId, request.recordId)
      return { ok: true }
    }
    case 'showRecord': {
      if (typeof request.itemId !== 'string' || typeof request.recordId !== 'string') return refusal('bad-args', englishT('extensions:dataService.nameShowTarget'))
      const target = await data.items.resolveOpenTarget(user, request.itemId, request.recordId)
      if (isRefusal(target)) return target
      const opened = await openItemPanel(request.workspaceId, target.item.id, target.record, { focus: true, ...(request.originPanelId ? { originPanelId: request.originPanelId } : {}) })
      const shown = opened.focused && opened.panelId && opened.windowId !== undefined && target.record
        ? await revealRecord(request.workspaceId, opened.panelId, target.record, opened.windowId) : false
      return { ok: shown === true, panelShown: opened.focused === true, targetShown: shown === true }
    }
  }
}

/** A joined panel's link to an extension record (REQ-030, run log "Mirroring step 5"): the server
 *  resolves it with its data and list, as the panel's extension; it opens here, in the window that
 *  showed the panel, and the record is landed through the server (the panel's page hears it there).
 *  `undefined`: not a joined workspace, today's path. */
export async function openJoinedRecordLink(host: { workspaceId: string; extensionId: string; panelId: string }, target: string, record?: string): Promise<unknown> {
  const served = await joinedItems(host.workspaceId)
  if (!served) return undefined
  const resolved = await served.linkTargetOnServer({ ...host, target, ...(record ? { record } : {}) })
  if (!resolved || typeof resolved !== 'object' || isRefusal(resolved) || 'error' in resolved || !('item' in resolved)) return resolved ?? refusal('host-unavailable', englishT('main:serve.joinFailed'))
  const found = resolved as ExtensionOpenTarget
  const opened = await openItemPanel(host.workspaceId, found.item.id, found.record, { originPanelId: host.panelId, focus: true }, found)
  if (opened.panelId && found.record) {
    await served.itemActionOnServer({ action: 'landOn', workspaceId: host.workspaceId, itemId: found.item.id, panelId: opened.panelId, recordId: found.record })
  }
  return { panelId: opened.panelId, item: { id: found.item.id, name: found.item.name }, record: found.record, focused: opened.focused === true, alreadyOpen: opened.alreadyOpen }
}

/** A workspace joined to a server app that serves its extensions: its items are the server's
 *  (REQ-030 AC4, run log "Mirroring step 5"), never read here. Null: this computer's data. */
async function joinedItems(workspaceId: string): Promise<typeof import('../serve/joinedExtensions') | null> {
  if (!workspaceJoinedToServerApp(workspaceId)) return null
  const joined = await import('../serve/joinedExtensions')
  return joined.servesItems(workspaceId) ? joined : null
}

// -----------------------------------------------------------------------------
// A joined screen's items (Always-On Server REQ-030 AC4, run log "Mirroring step 5"): the server's
// `extensions` service judged the call (its list, the screen's hold and control) and names this
// app's workspace; the answers are this app's data, as its own window's are.
// -----------------------------------------------------------------------------

export async function itemForScreen(workspaceId: string, itemId: unknown): Promise<unknown> {
  if (typeof itemId !== 'string' || !ITEM_ID_PATTERN.test(itemId)) return null
  return (await getWorkspaceItems(workspaceId)).view(itemId)
}

export async function itemsForScreen(workspaceId: string, extensionId?: string): Promise<unknown[]> {
  try { return await (await getWorkspaceItems(workspaceId)).listViews(extensionId) } catch { return [] }
}

export async function itemActionForScreen(request: ExtensionItemAction): Promise<unknown> {
  // Also refused here: an action bound to a window or this computer's disk never runs for a screen.
  if (!SCREEN_ITEM_ACTIONS.has(request?.action)) return refusal('action-not-allowed', englishT('main:runtimeRpc.unknownMethod', { method: `extensions.itemAction ${String(request?.action)}` }))
  // Keep from a screen names a folder relative to the workspace (its folder browser's choice), never a path.
  if (request.action === 'keep' && !isWorkspaceRelative(request.destination)) return refusal('not-local', englishT('extensions:dataService.remoteFolderPicker'), { reason: 'remote-workspace' })
  try { return await itemAction({ win: null, screen: true }, request) }
  catch (error) { return refusal('write-failed', error instanceof Error ? error.message : String(error)) }
}

/** A screen panel's link to an extension record (`cate.links.open`): resolved here, as the panel's
 *  extension would resolve it, and opened on the screen. */
export async function linkTargetForScreen(workspaceId: string, extensionId: string, target: string, record?: string): Promise<unknown> {
  const items = await getWorkspaceItems(workspaceId)
  const resolved = await items.resolveOpenTarget({ kind: 'panel', extension: extensionId }, target, record)
  if (isRefusal(resolved)) return resolved
  const extensionPanelId = installedExtensions().entry(resolved.item.extension)?.declaration.panels[0]?.id
  if (!extensionPanelId) return refusal('no-such-extension', englishT('extensions:dataService.noItemPanel', { item: String(resolved.item.name) }))
  return { item: resolved.item, record: resolved.record ?? null, extensionPanelId } satisfies ExtensionOpenTarget
}

export function registerExtensionDataHandlers(): void {
  const registry = installedExtensions()
  registry.subscribe(change => {
    broadcastToAll(EXTENSIONS_CHANGED, change)
    if (change.kind === 'removed') void upgradeExtensionItems(change.id)
    // The panel platform keeps a manifest per extension, with its name: it follows a saved edit at once (REQ-050.3).
    if (change.kind === 'edited') {
      void import('../extensions/ExtensionManager').then(({ extensionManager }) => extensionManager.extensionNameChanged())
        .catch(error => log.warn('[extensions] the edited name of %s did not reach the panel platform: %O', change.id, error))
    }
  })
  // What a chat built stops being "checking" when its turn ends or the chat is gone (REQ-009.3, failure mode).
  actorStore.onActorEnded(actor => { registry.noteChatSettled(actor.id) })
  let attachments = new Map<string, { workspaceId: string; itemId: string; actorId: string }>()
  const refreshAttachments = () => {
    const next: typeof attachments = new Map()
    for (const panel of getWindowPanels()) {
      const itemId = panel.extensionItemId
      if (!itemId) continue
      for (const actorId of attachedActors(panel)) {
        next.set(JSON.stringify([panel.workspaceId, itemId, panel.panelId, actorId]), { workspaceId: panel.workspaceId, itemId, actorId })
      }
    }
    for (const key of new Set([...attachments.keys(), ...next.keys()])) {
      const old = attachments.get(key)
      const current = next.get(key)
      const changed = current ?? old
      if (!changed || old?.actorId === current?.actorId) continue
      const { workspaceId, itemId } = changed
      itemsChanged({ workspaceId, itemId, kind: 'pending' } satisfies ExtensionItemsChanged)
    }
    attachments = next
  }
  codingManager.subscribeLifecycle(refreshAttachments)
  subscribeWindowPanels(refreshAttachments)

  void interrupts().then(authority => {
    store = authority
    setApprovalRequests({
      open: openApprovalRequest,
      close: (interruptId, outcome) => {
        if (authority.get(interruptId)?.state === 'pending') authority.resolve(interruptId, outcome, { cancelledBy: 'human' })
      },
    })
    // A terminal caller's request that was waiting at the last quit gets its row back.
    for (const approval of registry.approvals()) {
      if (approval.state !== 'pending' || approval.chat !== null) continue
      if (approval.interruptId && authority.get(approval.interruptId)?.state === 'pending') continue
      registry.reopenRequest(approval.requestId)
    }
  }).catch(error => log.warn('[extensions] approvals are not connected to Needs input: %O', error))

  ipcMain.handle(EXTENSION_INSTALLED, () => registry.views())
  const watching = new WeakSet<Electron.WebContents>()
  const transfer = createExtensionTransfer(registry, path.join(app.getPath('userData'), 'extensions'),
    path.join(app.getAppPath?.() ?? '', 'dist', 'main', 'extensionArchiveWorker.js'))
  ipcMain.handle(EXTENSION_TRANSFER, async (event, request: ExtensionTransferRequest): Promise<ExtensionTransferResult> => {
    const owner = windowFromEvent(event)
    if (!owner || !request) return { kind: 'cancelled' }
    const filters = [{ name: t('extensions:transfer.filter'), extensions: [archiveSuffix] }]
    try {
      if (request.action === 'export' && typeof request.id === 'string') {
        const entry = registry.installed(request.id)
        if (!entry || entry.state !== 'ready') return { kind: 'error', message: t('extensions:transfer.missing') }
        const defaultPath = exportFilename(registry.name(entry), request.id)
        const save = await dialog.showSaveDialog(owner, { defaultPath, filters })
        if (save.canceled || !save.filePath || owner.isDestroyed()) return { kind: 'cancelled' }
        if (registry.installed(request.id) !== entry) return { kind: 'error', message: t('extensions:transfer.stale') }
        await transfer.exportTo(request.id, save.filePath)
        return { kind: 'exported' }
      }
      if (request.action === 'pick') {
        const pick = await dialog.showOpenDialog(owner, { properties: ['openFile'], filters })
        if (pick.canceled || !pick.filePaths[0]) return { kind: 'cancelled' }
        const id = owner.webContents.id
        const result = await transfer.inspect(id, pick.filePaths[0])
        if (owner.isDestroyed()) transfer.forget(id)
        else if (result.kind === 'review' && !watching.has(owner.webContents)) {
          watching.add(owner.webContents)
          owner.webContents.once('destroyed', () => transfer.forget(id))
        }
        return result
      }
      if (request.action === 'finish' && typeof request.token === 'string') {
        return await transfer.finish(owner.webContents.id, request.token, request.approve === true)
      }
      return { kind: 'cancelled' }
    } catch (error) {
      const fallback = request.action === 'export' ? t('extensions:transfer.save') : t('extensions:transfer.read')
      return { kind: 'error', message: error instanceof Error && !('code' in error) ? error.message : fallback }
    }
  })
  ipcMain.handle(EXTENSION_REMOVE, async (_event, extensionId: unknown) => ({ ok: typeof extensionId === 'string' && await registry.remove(extensionId) }))
  // Only the user edits an extension's name, icon and "when to use it" (REQ-050): this channel has no agent-facing twin.
  ipcMain.handle(EXTENSION_EDIT, (event, request: { extensionId?: unknown; edit?: unknown }) => {
    if (!windowFromEvent(event)) return refusal('bad-args', englishT('extensions:dataService.editInApp'))
    if (typeof request?.extensionId !== 'string') return refusal('bad-args', englishT('extensions:dataService.editExtensionRequired'))
    return registry.edit(request.extensionId, request.edit)
  })
  ipcMain.handle(EXTENSION_APPROVALS, () => registry.approvals())
  // Only a window's own user answers an approval (INV-08): this channel has no agent-facing twin.
  ipcMain.handle(EXTENSION_APPROVAL_ANSWER, async (event, request: { requestId?: unknown; answer?: unknown; workspaceId?: unknown }) => {
    if (!windowFromEvent(event)) return refusal('bad-args', englishT('extensions:dataService.approveInApp'))
    if (typeof request?.requestId !== 'string' || (request.answer !== 'install' && request.answer !== 'not-now')) return refusal('bad-args', englishT('extensions:dataService.requestAndAnswerRequired'))
    // A joined workspace's card answers its server's request, there (Always-On Server Fixes REQ-003 AC2).
    if (typeof request.workspaceId === 'string' && workspaceJoinedToServerApp(request.workspaceId)) {
      const served = await (await import('../serve/joinedExtensions')).answerOnServer(request.workspaceId, request.requestId, request.answer)
      if (served !== undefined) return served
    }
    return registry.answerApproval(request.requestId, request.answer)
  })
  ipcMain.handle(EXTENSION_ITEM, async (_event, request: { workspaceId?: unknown; itemId?: unknown }) => {
    if (typeof request?.workspaceId !== 'string' || typeof request.itemId !== 'string' || !ITEM_ID_PATTERN.test(request.itemId)) return null
    const served = await joinedItems(request.workspaceId)
    if (served) return served.itemOnServer(request.workspaceId, request.itemId)
    // Null is an item that isn't there. One that couldn't be read (its workspace has no folder yet, at launch) rejects.
    return (await getWorkspaceItems(request.workspaceId)).view(request.itemId)
  })
  ipcMain.handle(EXTENSION_ITEMS, async (_event, request: { workspaceId?: unknown; extensionId?: unknown }) => {
    if (typeof request?.workspaceId !== 'string') return []
    const served = await joinedItems(request.workspaceId)
    if (served) return served.itemsOnServer(request.workspaceId, typeof request.extensionId === 'string' ? request.extensionId : undefined)
    try { return await (await getWorkspaceItems(request.workspaceId)).listViews(typeof request.extensionId === 'string' ? request.extensionId : undefined) } catch { return [] }
  })
  ipcMain.handle(EXTENSION_ITEM_ACTION, async (event, request: ExtensionItemAction) => {
    if (!request || typeof request !== 'object' || typeof request.workspaceId !== 'string') return refusal('bad-args', englishT('extensions:dataService.actionWorkspace'))
    const win = windowFromEvent(event) ?? null
    const served = await joinedItems(request.workspaceId)
    if (served) {
      // As on one computer, a user's action comes from a window of this app; then the server judges it.
      if (!win) return refusal('bad-args', englishT('extensions:dataRefusals.chooseSourcesIn'))
      return served.itemActionOnServer(request as ExtensionItemAction & Record<string, unknown>, () => {
        try { if (!event.sender.isDestroyed()) event.sender.send(CONTROL_NUDGE, { workspaceId: request.workspaceId }) } catch { /* window gone */ }
      })
    }
    try { return await itemAction({ win }, request) }
    catch (error) { return refusal('write-failed', error instanceof Error ? error.message : String(error)) }
  })
  ipcMain.on(EXTENSION_PANEL_LOG, (_event, entry: { extensionId?: unknown; panelId?: unknown; level?: unknown; message?: unknown; file?: unknown; line?: unknown }) => {
    if (typeof entry?.extensionId !== 'string' || typeof entry.panelId !== 'string' || typeof entry.message !== 'string') return
    const level = (['warning', 'error', 'load', 'crash', 'unresponsive'] as const).find(candidate => candidate === entry.level)
    if (!level) return
    extensionLogs.record(entry.extensionId, { source: { kind: 'panel', panelId: entry.panelId }, level: level satisfies ExtensionLogEntry['level'], message: entry.message,
      ...(typeof entry.file === 'string' && entry.file ? { file: entry.file } : {}), ...(typeof entry.line === 'number' ? { line: entry.line } : {}) })
  })
  ipcMain.on(EXTENSION_PANEL_RELOAD_REPLY, (event, reply: ExtensionPanelReloadReply) => {
    if (typeof reply?.requestId !== 'string' || typeof reply.panelId !== 'string') return
    if (reply.status === 'failed' ? typeof reply.error !== 'string' || !reply.error
      : !['accepted', 'address', 'navigating', 'ready', 'deferred', 'held'].includes(reply.status)) return
    const owner = windowFromEvent(event)
    const own = pendingReloads.get(reply.requestId)
    if (own) { if (owner) own(owner.id, reply); return }
    // A joined server's update reload: the panel's answer goes to the server (Always-On Server Fixes REQ-004).
    void import('../serve/joinedExtensions').then(joined => joined.forwardJoinedReloadReply(reply)).catch(() => undefined)
  })
  ipcMain.on(EXTENSION_OPEN_REPLY, (_event, reply: ExtensionOpenReply) => { if (reply && typeof reply.requestId === 'string') pendingOpens.get(reply.requestId)?.(reply) })
  ipcMain.handle(EXTENSION_UPGRADE_FAILURES, async (_event, workspaceId: unknown) => {
    if (typeof workspaceId !== 'string') return []
    // A joined workspace's items are its server's (REQ-030): none read here (fails closed, run log step 6).
    if (await joinedItems(workspaceId).catch(() => null)) return []
    try { return await upgradeFailures(workspaceId) } catch { return [] }
  })
  ipcMain.on(EXTENSION_UPGRADE_NOTICE_SHOWN, (_event, request: { workspaceId?: unknown; itemId?: unknown }) => {
    if (typeof request?.workspaceId !== 'string' || typeof request.itemId !== 'string') return
    // A joined workspace's items are its server's: nothing is noted here.
    void joinedItems(request.workspaceId).catch(() => null)
      .then(joined => joined ? undefined : getWorkspaceItems(request.workspaceId as string))
      .then(items => items?.noteUpgradeNoticeShown(request.itemId as string)).catch(() => undefined)
  })
  // The panel's theme, before its first paint (REQ-020.1): the active theme, or the one a screenshot asked for.
  ipcMain.on(CATE_HOST_THEME_SYNC, (event, request: { panelId?: unknown }) => {
    try {
      const session = typeof request?.panelId === 'string' ? screenshotSessions.get(request.panelId) : undefined
      event.returnValue = session ? session.theme : extensionPanelTheme(activeTheme())
    } catch { event.returnValue = null }
  })
}
