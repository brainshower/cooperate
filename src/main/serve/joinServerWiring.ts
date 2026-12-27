import { servedCapture } from './captureServed'
// =============================================================================
// The join server wired into the app (Always-On Server REQ-001, Spec §7.2):
// once the app's own back end is connected it listens on the join socket and
// writes `serve.json` and the bridge launcher beside it; at the full quit it
// stops (Quit and Keep Server Running leaves it serving). Each later connect of
// the back end (a restart after a crash) rewrites the launcher, whose program
// may have moved.
//
// Never throws: a server that can't listen (no serve folder under test, another
// copy already serving from the same folder) is logged and the app goes on.
// =============================================================================

import { app } from 'electron'
import { saveCheckedKey } from '../keyCheck'
import { hasSearchKey } from '../search/searchKeyStore'
import { removeSearchKey, storeSearchKey, subscribeSearchKeyChanges } from '../search/searchKeyIpc'
import log from '../logger'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { runtimes } from '../runtime/runtimeManager'
import { resumeWorkspaceAfterTrust, ensureWorkspaceForFolder, getWorkspaceInfo, refuseFolderHeldElsewhere } from '../workspaceManager'
import { broadcastToAll, getActiveMainWindow } from '../windowRegistry'
import { installedExtensions } from '../extensions/installedExtensions'
import { extensionManager } from '../extensions/ExtensionManager'
import { extensionServerManager } from '../extensions/ExtensionServerManager'
import { pauseBlocksMethod } from '../agents/pauseStore'
import { overviewSkills, overviewSnapshot, subscribeOverviewSnapshots } from '../agents/agentOverviewRuntime'
import { screenPanelItemReader, screenPanelList, setScreenPanelTitle, shownOnScreen } from './shownOnScreen'
import { registerScreenRoute, releaseScreenPanel, releaseScreenRoutes } from '../extensions/proxyServer'
import { englishT } from '../../shared/i18n'
import { externalToolHost } from '../externalTools/toolHost'
import { PROJECT_CHATS_CHANGED, PROJECT_TRUST_CHANGED } from '../../shared/ipc-channels'
import { loadTimeline, subscribeTimelines } from '../chatTimeline'
import { loadChatReads, subscribeChats, tellChatListChanged } from '../projectChatsStore'
import { isProjectTrusted, setProjectTrusted } from '../workspaceStateStore'
import { serveRoot } from './serveRoot'
import { ensureServerId } from './serverIdentity'
import { servePlatform } from './platform'
import { lastUpdateBlocked, runningWorkList, selfUpdateStarting, setServedScreenCount } from './serveState'
import { pendingSelfUpdate } from '../auto-updater'
import { confirmQuitInAdvance } from '../lifecycle/quitConfirm'
import { appSleepOffer } from './sleepOfferIpc'
import { servingAllowed } from './serveSwitch'
import { createJoinServer, type JoinServer } from './joinServer'
import { servedWorkspaceList } from './serverWorkspacesWiring'
import { createScreenServices, type ServedDeps, type ServeTrialHandler } from './chatsServed'
import { hostedBrowsers } from '../browser/hostedBrowsers'
import { codingManager } from '../../agent/main/codingManager'
import { authManager, subscribeAuthChanges } from '../../agent/main/authManager'
import { deleteCustomOpenAIProvider, readCustomOpenAIProviders, saveCustomOpenAIProvider } from '../../agent/main/customModels'
import { listRemoteModels } from '../remoteModels'
import { getInterruptStore } from '../interrupts/ipcInterrupts'
import { ownAppPath, recordServing, recordStopped } from './startServer'
import { endStaleBackEnds, staleBackEndRoot } from './staleBackEnd'
import { servedCodingAgents } from '../workspaceModel/windowless'
import { holdLayoutLive, layoutModel, windowShowsFolder } from '../workspaceModel/appLayoutModel'
import { workspaceControl } from '../workspaceModel/appControl'
import { terminalHub } from '../workspaceModel/terminals'
import { computerName, computerNameNow } from './computerName'
import { actorStore } from '../actorStore'
import { setActorColor } from '../ipc/actors'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { savedLayoutsHere, setSettingFromScreen, subscribeSettingsChanged, tellSettingsListeners } from '../store'
import { getAllSettings } from '../settingsFile'
import { saveShortcutsForPlatform, shortcutsForPlatform } from './settingsRecords'
import { loadProjectState, onSessionWorktreesSaved } from '../projectWorkspaceStore'
import { requireTerminalEnd, screenTerminalCli } from '../ipc/terminal'

/** Under Playwright (the trial harness's hook). */
const IS_E2E = process.env.CATE_E2E === '1'

let server: JoinServer | null = null
/** Told when a join is refused because the switch is off (a copy started while off, REQ-029 AC5). */
let servingOffRefused: (() => void) | null = null
/** The quit that follows that refusal leaves no "quit there" mark: the joining
 *  app's card is serving off, not "it was quit there". */
let leaveNoStoppedMark = false

/** A copy started while the switch is off (index.ts): told after it refused a join. */
export function onServingOffRefused(handler: () => void): void {
  servingOffRefused = handler
}

/** The next quit leaves no stopped mark (REQ-029 AC5). */
export function quitWithoutStoppedMark(): void {
  leaveNoStoppedMark = true
}

/** The switch was turned off: every joined screen gets the serving-off card (REQ-029 AC6). */
export function endJoinsServingOff(): void {
  server?.endJoinsServingOff()
}

/** Browser panels of joined workspaces run here, each page shared by every
 *  screen (REQ-023, REQ-024); a panel removed from the layout closes its page. */
const servedBrowsers = hostedBrowsers
layoutModel.subscribe(change => {
  for (const intent of change.intents) {
    if (intent.op === 'panel.remove') servedBrowsers.closePanel(change.folder, intent.panelId)
  }
})

// A data change reaches a panel only a joined screen shows: its item is read from its layout record
// here, as its calls' context is (REQ-030, run log "Mirroring step 5").
void import('../extensionData/extensionDataService')
  .then(({ setScreenPanelItem }) => setScreenPanelItem(screenPanelItemReader(layoutModel, workspaceId => getWorkspaceInfo(workspaceId)?.rootPath)))
  .catch(error => log.warn('[join] screen panels will not hear their item\'s changes: %O', error))

/** The server app's own chats, questions, model servers and sign-ins, for a
 *  joined screen (Always-On Server REQ-006, REQ-012, REQ-013). */
const served: ServedDeps = {
  ...(process.env.CATE_E2E !== '1' || !process.env.CATE_E2E_SERVE_WITHHOLD?.split(',').includes('serve.capture')
    ? { capture: servedCapture } : {}),
  chats: codingManager as unknown as ServedDeps['chats'],
  // The workspace's layout, held here; every screen is a view of it (REQ-019).
  layout: layoutModel,
  holdLayoutLive,
  windowShowsFolder,
  // One screen in control per workspace (REQ-020, REQ-021).
  control: workspaceControl,
  browsers: servedBrowsers,
  // The server's app settings: its S values changed from any screen, saved here (REQ-026).
  settings: {
    all: () => getAllSettings(),
    set: (key, value) => setSettingFromScreen(key, value),
    platform: process.platform,
    shortcutsFor: platform => shortcutsForPlatform(platform),
    saveShortcutsFor: (platform, shortcuts) => { saveShortcutsForPlatform(platform, shortcuts); tellSettingsListeners() },
    subscribe: listener => subscribeSettingsChanged(listener),
  },
  // "Do you trust this folder", answered once, here (REQ-026 AC5): this app's own list,
  // so its own window opening the folder later asks nothing.
  trust: {
    isTrusted: rootPath => isProjectTrusted(rootPath),
    trust: async rootPath => {
      setProjectTrusted(rootPath, true)
      await resumeWorkspaceAfterTrust(rootPath)
      broadcastToAll(PROJECT_TRUST_CHANGED)
    },
  },
  // The saved layouts: this app's one list, for every screen (REQ-022 AC1, Parked 27 A).
  savedLayouts: savedLayoutsHere,
  // The person's name and colour: this app's own human actor, for every screen (Q-23).
  identity: {
    get() {
      const self = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
      return self ? { displayName: self.displayName, color: self.color } : null
    },
    rename: name => { actorStore.renameSelf(HUMAN_PROCESS_SESSION_KEY, name) },
    setColor: color => setActorColor(HUMAN_PROCESS_SESSION_KEY, undefined, color).ok,
    // Only a change of the name or colour itself (not every agent starting or ending).
    subscribe(listener) {
      const now = () => { const self = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY); return self ? `${self.displayName}\n${self.color}` : '' }
      let last = now()
      return actorStore.subscribe(() => {
        const next = now()
        if (next === last) return
        last = next
        listener()
      })
    },
  },
  // Extensions and External tools: this app's own lists, read only on a screen (Parked 30 B).
  lists: {
    extensions: async () => installedExtensions().views(),
    externalTools: async () => externalToolHost.list(),
  },
  // The agent overview of the screen's workspace: the chats run here, so only this app knows them (GAP-055).
  overview: {
    snapshot: workspaceId => overviewSnapshot(workspaceId),
    subscribe: listener => subscribeOverviewSnapshots(listener),
    // An agent's skills, read from its saved conversation here (Remote Works Like Local REQ-039).
    skills: (workspaceId, actorId) => overviewSkills(workspaceId, actorId),
  },
  // The server's own extensions for a screen's panels (REQ-030): its list, its proxy (a route per
  // screen), and its ExtensionServerManager on its local runtime with its own endpoint and token.
  extensions: {
    views: async () => installedExtensions().views(),
    async refusal(extensionId) {
      // What the proxy checks before it serves (proxyServer.ts getProxyUrlFor), after the scan its
      // own window's request awaits too, so a screen asking right after a start isn't refused (GAP-056).
      await extensionManager.refresh()
      if (!extensionManager.isKnown(extensionId) || !extensionManager.isEnabled(extensionId) || !extensionManager.getManifest(extensionId)) return { missing: true }
      const registry = installedExtensions()
      const installed = registry.installed(extensionId)
      if (installed && await registry.filesMissing(installed)) {
        return { error: englishT('extensions:proxy.filesMissing'), messageRef: { key: 'extensions:states.broken.filesMissing' } }
      }
      return null
    },
    declared(extensionId) {
      const manifest = extensionManager.getManifest(extensionId)
      return manifest ? { ...(manifest.panels[0]?.id ? { panel: manifest.panels[0].id } : {}), ...(manifest.cateApi ? { cateApi: manifest.cateApi } : {}) } : undefined
    },
    onViewsChanged: listener => installedExtensions().subscribe(() => listener()),
    // Its install requests and a screen's answer, as its own cards read and give them (Always-On
    // Server Fixes REQ-003); a change of one is a change of the list (`kind: 'approval'`).
    approvals: () => installedExtensions().approvals(),
    answerApproval: (requestId, answer) => installedExtensions().answerApproval(requestId, answer),
    // A replace stops the old program first (agentExtensions' install), then says so: screens' panels load the new files.
    onReplaced: listener => installedExtensions().subscribe(change => { if (change.kind === 'replaced') listener(change.id) }),
    routes: {
      open: args => registerScreenRoute(args),
      close: args => releaseScreenPanel(args),
      releaseScreen: screenId => releaseScreenRoutes(screenId),
    },
    programs: extensionServerManager,
    // A screen panel's cate.* call: this app's judgment, with the panel's item from its layout record here.
    async invoke(call) {
      const [{ invokeForScreen }, shown] = await Promise.all([import('../extensions/extensionHostHandlers'), shownOnScreen(layoutModel, call)])
      return invokeForScreen({
        ...call, shown,
        setTitle: (panelId, title) => setScreenPanelTitle(layoutModel as never, call.rootPath, panelId, title),
        listPanels: () => screenPanelList(layoutModel as never, call.rootPath),
      })
    },
    changesSomething: (method, args) => pauseBlocksMethod(method, args),
    // A screen person's consent grant: kept here, as this app's own window's is.
    async keepConsent(extensionId, capability) {
      const { keepScreenConsent } = await import('../extensions/extensionHostHandlers')
      keepScreenConsent(extensionId, capability)
    },
    // A screen panel's events: followed here, as this app's own window's panels are.
    async subscribe(sub) {
      const { subscribeForScreen } = await import('../extensions/extensionHostHandlers')
      return subscribeForScreen(sub)
    },
    // A screen's items: this app's data service, in its own workspace (REQ-030 AC4).
    items: {
      item: async (workspaceId, itemId) => (await import('../extensionData/extensionDataService')).itemForScreen(workspaceId, itemId),
      list: async (workspaceId, extensionId) => (await import('../extensionData/extensionDataService')).itemsForScreen(workspaceId, extensionId),
      action: async request => (await import('../extensionData/extensionDataService')).itemActionForScreen(request as never),
      linkTarget: async (workspaceId, extensionId, target, record) => (await import('../extensionData/extensionDataService')).linkTargetForScreen(workspaceId, extensionId, target, record),
      onChanged(listener) {
        let gone = false
        let stop: (() => void) | null = null
        void import('../extensionData/extensionDataService').then(({ onItemsChanged }) => {
          if (!gone) stop = onItemsChanged(event => listener(event as never))
        }).catch(error => log.warn('[join] a screen will not hear its items change: %O', error))
        return () => { gone = true; stop?.() }
      },
    },
  },
  // The web search keys: this app's own, the agent searches here (Q-3). A screen sets or
  // clears one and learns only whether each is set; checked from here, as Connections does.
  keys: {
    searchStored: providerId => hasSearchKey(providerId),
    saveSearch: (providerId, key, skipCheck) => saveCheckedKey(storeSearchKey, providerId, key, skipCheck),
    clearSearch: providerId => removeSearchKey(providerId),
    subscribe: listener => subscribeSearchKeyChanges(listener),
  },
  // A joined screen's Spawn workers dialog: this app's roles and models, and its workers,
  // started here as this app's person under this app's rules (REQ-026 AC5), as
  // `cooperate agent spawn` from a joined shell is. Control is checked by the service.
  spawn: {
    options: async workspaceId => (await import('../agents/ipcSpawn')).humanSpawnOptions(workspaceId),
    start: async (_workspaceId, request) => (await import('../agents/ipcSpawn')).spawnAsPerson(request),
  },
  // The workspace's worktrees, as saved here (by a window, or with nobody at one): every screen keeps this list (GAP-039).
  worktrees: {
    list: async rootPath => (await loadProjectState(rootPath))?.session?.worktrees ?? [],
    subscribe: listener => onSessionWorktreesSaved(listener),
  },
  // Each terminal placed in a panel, so a screen with none there follows it (Always-On Server Fixes REQ-022).
  terminals: terminalHub,
  // The workspace's boards: this app's stores, locks and history, for every screen (Remote Works Like Local REQ-001).
  boards: {
    state: async (workspaceId, boardId) => (await import('../boards/boardRequests')).boardStateFor(workspaceId, boardId),
    operation: async (workspaceId, operation, args) => (await import('../boards/boardRequests')).boardOperation(workspaceId, operation, args),
    open: async (workspaceId, path) => (await import('../boards/boardRequests')).boardOpen(workspaceId, path),
    detail: async (workspaceId, card) => (await import('../boards/boardRequests')).boardDetail(workspaceId, card),
    readMarks: async (workspaceId, boardId) => (await import('../boards/boardRequests')).boardReadMarks(workspaceId, boardId),
    markRead: async (workspaceId, request) => (await import('../boards/boardRequests')).boardMarkRead(workspaceId, request),
    subscribe: listener => lazySubscription(async () => (await import('../boards/boardService')).subscribeBoardStates(listener)),
  },
  // Its maps and their read marks: this app's, the same on every screen (REQ-002).
  maps: {
    state: async (workspaceId, mapId) => (await import('../maps/mapRequests')).mapStateFor(workspaceId, mapId),
    operation: async (workspaceId, operation, args) => (await import('../maps/mapRequests')).mapOperation(workspaceId, operation, args),
    open: async (workspaceId, path) => (await import('../maps/mapRequests')).mapOpen(workspaceId, path),
    readMarks: async (workspaceId, mapId) => (await import('../maps/mapRequests')).mapReadMarks(workspaceId, mapId),
    markRead: async (workspaceId, request) => (await import('../maps/mapRequests')).mapMarkRead(workspaceId, request),
    dismissHandoff: async (workspaceId, request) => (await import('../maps/mapRequests')).mapDismissHandoff(workspaceId, request),
    subscribe: listener => lazySubscription(async () => (await import('../maps/mapService')).subscribeMapStates(listener)),
  },
  // Its artifacts: this app's registry and files; the person's changes from a screen (REQ-003).
  artifacts: {
    list: async workspaceId => (await import('../artifacts/artifactService')).listArtifacts(workspaceId),
    view: async (workspaceId, artifactId) => (await import('../artifacts/artifactService')).artifactView(workspaceId, artifactId),
    rename: async (workspaceId, artifactId, label) => (await import('../artifacts/artifactService')).renameArtifact(workspaceId, artifactId, label),
    relocate: async (workspaceId, artifactId, destination) => (await import('../artifacts/artifactService')).relocateArtifact(workspaceId, artifactId, destination),
    remove: async (workspaceId, artifactId) => (await import('../artifacts/artifactService')).deleteArtifact(workspaceId, artifactId),
    setCreatorChat: async (workspaceId, artifactId, actorId) => (await import('../artifacts/artifactService')).setArtifactCreatorChat(workspaceId, artifactId, actorId),
    sendChanges: async (workspaceId, artifactId, input) => (await import('../artifacts/artifactService')).sendChanges(workspaceId, artifactId, input),
    setSize: async (workspaceId, artifactId, size) => (await import('../artifacts/artifactService')).setArtifactSize(workspaceId, artifactId, size),
    subscribe: listener => lazySubscription(async () => (await import('../artifacts/artifactService')).subscribeArtifactChanged(change => listener(change.removed ? { workspaceId: change.workspaceId, id: change.id, removed: true } : { workspaceId: change.workspaceId, id: change.id }))),
  },
  // What a screen's search needs of this app's registries, as its own window searches (REQ-004).
  search: {
    boardMapFolders: async workspaceId => (await import('../search/boardMapSearchScope')).boardMapSearchScope(workspaceId, { kind: 'human' }),
    extensionFolders: async (workspaceId, options) => (await import('../search/extensionSearchScope')).extensionSearchScope(workspaceId, { kind: 'human' }, options),
    artifacts: async workspaceId => (await import('../search/artifactSearchScope')).artifactSearchScope(workspaceId),
    async enrich(result) {
      const [{ enrichBoardMapHits }, { enrichExtensionHits }] = await Promise.all([import('../search/boardMapSearchScope'), import('../search/extensionSearchScope')])
      return enrichExtensionHits(enrichBoardMapHits(result as never))
    },
  },
  // Its voice log: a screen's turn kept here, only while the workspace keeps its log (REQ-005).
  voiceLog: {
    async append(rootPath, row) {
      const [{ appendVoiceTurn }, { getWorkspaceConfig }] = await Promise.all([import('../voice/turnLog'), import('../workspaceConfigStore')])
      await appendVoiceTurn(rootPath, row as never, getWorkspaceConfig(rootPath).voice.keepLog)
    },
  },
  // Its canvas wallpaper images: read from its own folder, a new one from the screen in control kept there (REQ-037).
  wallpapers: {
    read: async (filePath, offset, length) => (await import('../canvasBackgroundStore')).readManagedBackground(filePath, offset, length),
    receive: async part => (await import('../canvasBackgroundStore')).receiveBackgroundPart(part),
  },
  // Its browser's saved website sign-ins: the browser runs here, so they are this app's (REQ-038, Q-2).
  browserSignIns: {
    list: async () => (await import('../browser/browserCredentials')).getBrowserCredentials(),
    status: async () => (await import('../browser/browserCredentials')).signInsStatus(),
    importRows: async (rows, skipped) => (await import('../browser/browserCredentials')).importSignInRows(rows, skipped),
    remove: async id => (await import('../browser/browserCredentials')).removeBrowserCredential(id),
    clear: async () => (await import('../browser/browserCredentials')).clearBrowserCredentials(),
    suggestions: async url => (await import('../browser/browserCredentials')).getCredentialSuggestions(url),
    async fill(contentsId, url, credentialId, targetId) {
      const [{ getCredentialForFill }, { agentBrowserService }] = await Promise.all([import('../browser/browserCredentials'), import('../browser/agentBrowser')])
      const credential = await getCredentialForFill(credentialId, url)
      if (!credential) return { error: 'credential-not-found' }
      return agentBrowserService.fillCredential(contentsId, targetId, credential)
    },
  },
  // The files the agent may read outside the workspace: this app's grants, its agent reads them here (REQ-040, Q-15).
  grants: {
    list: async () => (await import('../externalAttachmentGrants')).allAttachmentGrants(),
    grant: async (actorId, files) => (await import('../../agent/main/externalAttachments')).grantExternalAttachments(actorId, files),
    remove: async (actorId, file) => (await import('../externalAttachmentGrants')).removeAttachmentGrant(actorId, file),
  },
  async workspaceFor(folder) {
    const workspace = await ensureWorkspaceForFolder(folder)
    return { id: workspace.id, rootPath: workspace.rootPath }
  },
  questions: () => getInterruptStore(),
  toolContainsCredential: (toolId, edit) => externalToolHost.containsCredential(toolId, edit),
  models: {
    list: () => readCustomOpenAIProviders(),
    async save(cfg) {
      await saveCustomOpenAIProvider(cfg)
      await codingManager.syncCustomModelsToOpenSessions()
    },
    async remove(providerId) {
      await deleteCustomOpenAIProvider(providerId)
      await codingManager.syncCustomModelsToOpenSessions()
    },
    // From this computer: what the server reaches (REQ-013 AC1, AC2).
    lookup: (baseUrl, apiKey) => listRemoteModels(baseUrl, apiKey),
  },
  signIns: {
    status: () => authManager.status(),
    verify: providerId => authManager.verify(providerId),
    startOAuth: (providerId, receiver) => authManager.startOAuth(providerId, receiver, { openHere: false }),
    answerPrompt: (promptId, value) => authManager.handlePromptReply(promptId, value),
    cancelOAuth: providerId => authManager.cancelOAuth(providerId),
    saveApiKey: (providerId, key) => authManager.saveApiKey(providerId, key),
    saveCheckedApiKey: (providerId, key, skipCheck) => saveCheckedKey((id, value) => authManager.saveApiKey(id, value), providerId, key, skipCheck),
  },
  onSignInsChanged: listener => subscribeAuthChanges(listener),
  onModelsChanged: listener => codingManager.onModelsChanged(listener),
  // The server's coding agents: a screen shows a copy of each run; its run cards' choices are made here.
  codingAgents: servedCodingAgents,
  loadChatReads,
  diagnostics: async (root, recheck) => (await import('../workspaceDiagnostics')).ownerReport(root, recheck),
  loadTimeline, onTimelineChanged: subscribeTimelines,
  chatsChanged: rootPath => broadcastToAll(PROJECT_CHATS_CHANGED, rootPath),
  onChatsChanged: listener => subscribeChats(listener),
  onChatStarted: listener => codingManager.subscribeChatStarts(rootPath => listener(rootPath)),
  chatListWritten: rootPath => { broadcastToAll(PROJECT_CHATS_CHANGED, rootPath); tellChatListChanged(rootPath) },
  // E2E only: the browser-pictures trial's harness installs its handler here
  // (e2e/trials/browser-pictures.trial.ts); a real app has none.
  ...(IS_E2E ? { trial: () => (globalThis as typeof globalThis & { __cateE2E?: { serveTrial?: ServeTrialHandler } }).__cateE2E?.serveTrial } : {}),
  log,
}

/** A subscription made once its module has loaded; the returned stop works before that too. */
function lazySubscription(start: () => Promise<() => void>): () => void {
  let gone = false
  let stop: (() => void) | null = null
  void start().then(unsubscribe => { if (gone) unsubscribe(); else stop = unsubscribe })
    .catch(error => log.warn('[join] a screen will not hear its workspace change: %O', error))
  return () => { gone = true; stop?.() }
}

/** An old back end a connecting computer started over SSH for this folder is
 *  ended before the folder opens (REQ-016 AC4). Never blocks the join. */
async function endOldBackEnds(folder: string): Promise<void> {
  const programRoot = staleBackEndRoot()
  if (!programRoot) return
  try {
    // The app's own back end runs with its own id, never a connecting computer's.
    const ended = await endStaleBackEnds({ folder, programRoot })
    if (ended.length > 0) log.info('[join] ended %d old back end(s) for the joined folder', ended.length)
  } catch (error) {
    log.warn('[join] could not look for old back ends: %O', error)
  }
}
let starting: Promise<void> | null = null

async function startOnce(): Promise<void> {
  const program = await runtimes.localProgram(LOCAL_RUNTIME_ID)
  if (!program) {
    log.warn('[join] the local back end runs no program a bridge can use; not serving')
    return
  }
  if (server) {
    server.setBridgeProgram(program)
    return
  }
  const root = serveRoot()
  const serverId = ensureServerId(root)
  // This computer's name, read before the first join so `join-ok` carries it.
  await computerName().catch(() => '')
  const joinServer = createJoinServer({
    root,
    serverId,
    release: app.getVersion(),
    socketPath: servePlatform().socketPath(serverId, root),
    backEnd: () => runtimes.resolve(LOCAL_RUNTIME_ID),
    backEndScope: LOCAL_RUNTIME_ID,
    backEndHello: () => runtimes.backEndHello(LOCAL_RUNTIME_ID),
    bridgeProgram: program,
    // A terminal a screen starts gets this app's own CLI, under this app's
    // terminal-agents setting and capabilities; ending one asks them too (REQ-026 AC5).
    terminalCli: async ({ folder, panelId, codingAgentId }) => {
      const workspace = await ensureWorkspaceForFolder(folder)
      return screenTerminalCli({ workspaceId: workspace.id, ...(panelId ? { panelId } : {}), codingAgentId })
    },
    mayEndTerminal: id => {
      try { requireTerminalEnd(id); return true } catch (error) {
        log.info('[join] a screen may not end terminal %s: %s', id, (error as Error).message)
        return false
      }
    },
    ensureWorkspace: async folder => {
      // Another copy's folder is refused before anything here touches it.
      await refuseFolderHeldElsewhere(folder)
      await endOldBackEnds(folder)
      await ensureWorkspaceForFolder(folder)
    },
    admitLegacyScreen: folder => layoutModel.admitLegacyScreen(folder),
    services: screen => createScreenServices(screen, served),
    // Its list of workspaces, asked before joining (Remote Works Like Local REQ-008).
    workspaceList: () => servedWorkspaceList(),
    // A workspace made here by a computer's New workspace step: trusted, as a local one is (REQ-027).
    trustMade: folder => { setProjectTrusted(folder, true); broadcastToAll(PROJECT_TRUST_CHANGED) },
    serverName: () => computerNameNow(),
    // "Let other computers connect" (REQ-029 AC4): read in main, on every join.
    servingOn: () => servingAllowed(),
    onServingOffRefused: () => servingOffRefused?.(),
    onScreenCount: count => setServedScreenCount(count),
    sleepOffer: () => appSleepOffer(),
    serverWindowOpen: () => !!getActiveMainWindow(),
    // A joining computer too old for this app's contract (REQ-005): what runs
    // here, and the update its updater has already downloaded, if any.
    runningWork: () => runningWorkList(),
    updateBlocked: () => lastUpdateBlocked(),
    selfUpdate: () => {
      const update = pendingSelfUpdate()
      // The choice was made at the joining computer, which listed the work it
      // stops: no prompt here waits for an answer from nobody.
      return update && { start: () => { selfUpdateStarting(); confirmQuitInAdvance(); update.start() } }
    },
    log,
  })
  await joinServer.start()
  server = joinServer
  // How a joining app starts this app again, and that it isn't stopped (REQ-002).
  try { recordServing(root, ownAppPath(app.getPath('exe'))) } catch (error) { log.warn('[join] could not record how to start: %O', error) }
}

function start(): void {
  if (starting) return
  starting = startOnce()
    .catch(error => log.warn('[join] not serving: %O', error))
    .finally(() => { starting = null })
}

/** Once, at startup. */
export function installJoinServer(): void {
  try {
    runtimes.onConnected(id => { if (id === LOCAL_RUNTIME_ID) start() })
    if (runtimes.isConnected(LOCAL_RUNTIME_ID)) start()
    app.on('will-quit', () => {
      const running = server
      server = null
      if (!running) return
      void running.stop().catch(error => log.warn('[join] stopping failed: %O', error))
      // The full quit (keep-running never reaches will-quit): joining apps'
      // automatic retries don't start it again (run log Parked 4 A).
      if (!leaveNoStoppedMark) try { recordStopped(serveRoot()) } catch (error) { log.warn('[join] could not record the quit: %O', error) }
    })
  } catch (error) {
    log.warn('[join] could not install the join server: %O', error)
  }
}
