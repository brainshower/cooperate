// Must stay the first import: fixes the data folder before any module reads it.
import './pinUserData'
import { registerJournalHandlers } from './journal/journalIpc'
import { journalIpcHandler, recordUnhandledError, registerJournalLogIngest } from './journal/logIngest'
import { registerCrashCapture } from './journal/crashCapture'
import { captureExtensionLogs } from './journal/extensionEvents'
import { extensionLogs } from './extensions/extensionLogs'
import { getWindowPanels } from './windowPanels'
import { joinedPanelServer, registerPanelCapture } from './journal/registerPanelCapture'
import { configureOptimizationCapture, recordJournalEvent } from './journal/captureRuntime'
import { cleanExampleScratch } from './actions/exampleScratch'
import { applyBrowserCacheLimit } from './browserCacheLimit'
import { formatBuildDetails, readBuildDetails } from './aboutPanel'
import { registerWorkspaceAboutHandlers } from './workspaceAbout'
import { registerWorkspaceConfigHandlers } from './workspaceConfigStore'
import { installedFonts } from './installedFonts'
import { refreshActorStats, registerStatsHandlers } from './agents/statsRuntime'
import { registerOverviewHandlers } from './agents/agentOverviewRuntime'
import { registerGoalHandlers } from './agents/ipcGoal'
import { observeCosts } from './agents/costs'
import { registerPauseHandlers } from './agents/ipcPause'
import log from './logger'
import { BRAND } from '../shared/brand'
import { initI18n, t, englishT } from '../shared/i18n'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import path from 'path'
import { registerHandlers as registerTerminalHandlers, terminalCountForRuntimes } from './ipc/terminal'
import { runtimes, resolveLocator } from './runtime/runtimeManager'
import { LOCAL_RUNTIME_ID } from '../shared/runtimeLocator'
import { convertSavedServers, registerRuntimeHandlers, setRuntimeWorkspaceHooks } from './ipc/runtime'
import { cancelConnectionSteps, registerConnectionStepHandlers } from './ipc/connectionSteps'
import { registerServerComputersHandlers } from './ipc/serverComputers'
import { getRemoteProjects } from './workspaceStateStore'
import { isRemoteRuntimeConnection } from '../shared/runtimeConnection'
import { registerExtensionHandlers } from './extensions/extensionHostHandlers'
import { registerHandlers as registerFilesystemHandlers } from './ipc/filesystem'
import { registerHandlers as registerGitHandlers } from './ipc/git'
import { registerHandlers as registerSearchHandlers } from './ipc/search'
import { registerHandlers as registerShellHandlers } from './ipc/shell'
import { registerAgentHookForwarding } from './ipc/agentHookEvents'
import { registerHandlers as registerGitMonitorHandlers } from './ipc/git-monitor'
import { installNavigator } from './windows/navigatorWindow'
import { installPdfPagesWindows } from './windows/pdfPagesWindow'
import { isQuitCommitted } from './lifecycle/quitConfirm'
import { registerHandlers as registerStoreHandlers, loadSettingsSyncFromDisk, getSettingSync, setSettingsFromMain } from './store'
import { registerUIStateHandlers } from './uiStateStore'
import { registerProjectStateHandlers } from './projectWorkspaceStore'
import { registerLiveLayoutHandlers } from './workspaceModel/appLayoutModel'
import { registerControlHandlers } from './workspaceModel/appControl'
import { registerProjectChatsHandlers, setInterruptedDeriver } from './projectChatsStore'
import { deriveInterrupted, isPromptLine } from '../agent/main/voiceInterrupted'
import { readSessionTail, sessionRange } from '../agent/main/sessionTail'
import { registerHandlers as registerMenuHandlers } from './ipc/menu'
import { registerHandlers as registerNotificationHandlers } from './ipc/notifications'
import { registerCodingHandlers } from '../agent/main/ipcCoding'
import { registerAttachedChatHandler } from '../agent/main/attachedChats'
import { registerSkillHandlers } from '../skills/main/ipcSkills'
import { registerAuthHandlers } from '../agent/main/ipcAuth'
import { authManager } from '../agent/main/authManager'
// Shared singletons for pi agent + auth (constructed at module load).
import { seedProfile } from '../agent/main/profileSeed'
import { registerExternalToolHandlers } from './externalTools/ipc'
import { findSourceDir } from '../agent/main/extensionInstall'
import { codingManager } from '../agent/main/codingManager'
import { listWorkspaces, registerWorkspaceHandlers, setWorkspaceExtensionDataLifecycle, workspaceUsingRoot } from './workspaceManager'
import { registerWorkspaceSearchHandlers } from './ipc/workspaceSearch'
import { buildApplicationMenu, setNewMainWindowFn } from './menu'
import { initShellEnv, getShellEnv } from './shellEnv'
import { initAutoUpdater } from './auto-updater'
import { initSentry, captureMainException, flushSentry } from './sentry'
import { initAnalytics, devSimulateUpdateFrom, hasRunBefore } from './analytics'
import { startPerfMonitor, getLatestSnapshot, samplePerfCpu } from './perf/perfMonitor'
import { PERF_GET, PERF_CPU_SAMPLE } from '../shared/ipc-channels'
import { TELEMETRY_NOTICE_VERSION } from '../shared/types'
import { installWebContentsSecurity } from './webSecurity'
import { installProxyAuthHandler } from './browserProxy'
import { enableAgentBrowserBackend } from './browser/agentBrowser'
import { installBundledSkill } from './installBundledSkill'

import { createWindow } from './windows/windowFactory'
import { IS_E2E } from './windows/reveal'
import { registerDialogHandlers } from './ipc/dialogs'
import { registerDownloadHandlers } from './ipc/download'
import { registerMediaHandlers } from './ipc/media'
import { registerCaptureHandlers } from './ipc/capture'
import { registerBrowserControlHandlers } from './ipc/browserControl'
import { registerBrowserViewHandlers } from './ipc/browserViews'
import { registerBrowserCredentialHandlers } from './ipc/browserCredentials'
import { registerSearchKeyHandlers } from './search/searchKeyIpc'
import { registerVoiceHandlers } from './voice/voiceIpc'
import { registerGuestDictation } from './voice/guestDictation'
import { registerWindowControlHandlers } from './ipc/windowControls'
import { registerContextHandlers } from './context/ipc'
import { registerSwitcherHandlers } from './canvas/switcherIpc'
import { installWindowSwitcher } from './windows/windowSwitcher'
import { registerWindowLoading } from './windowLoading'
import { registerDockWindowHandlers } from './ipc/dockWindows'
import { registerWindowPanelHandlers } from './ipc/windowPanels'
import { registerWindowRestored } from './windows/windowRestored'
import { registerDragHandlers } from './ipc/dragHandlers'
import { setMainWindowReady, flushPendingOpenPaths, registerOpenFileHandler } from './lifecycle/openPath'
import { fireStartupTelemetry, registerTelemetryNoticeHandler } from './lifecycle/telemetry'
import { registerLifecycleHandlers } from './lifecycle/shutdown'
import { servePlatform } from './serve/platform'
import { enterKeepRunningMode, onServeStateChange, setRunningWorkHook, setRunningWorkListHook, setSetUpMarkStore, setUpAsServer } from './serve/serveState'
import { fileSetUpMarkStore } from './serve/serverIdentity'
import { serveRoot } from './serve/serveRoot'
import { startedWindowless } from './serve/startServer'
import { headlessStart, runHeadlessStart, SERVE_HEADLESS_ARG } from './serve/headlessStart'
import { spawn } from 'node:child_process'
import { installServerTray } from './serve/serverTray'
import { appSleepOffer, installSleepOffer } from './serve/sleepOfferIpc'
import { endJoinsServingOff, installJoinServer, onServingOffRefused, quitWithoutStoppedMark } from './serve/joinServerWiring'
import { installServerWorkspaces } from './serve/serverWorkspacesWiring'
import { installWorkspaceHistory, workspacesInWindow } from './workspaceHistoryWiring'
import { registerWorkspaceViews } from './workspaceViews'
import { registerWorkspaceChooserHandlers } from './workspaceChooserIpc'
import { registerChooserFolderHandlers } from './chooserFolders'
import { onServeSwitchChange, quitAfterRefusingWhileOff, servingAllowed, setServeSwitchReader } from './serve/serveSwitch'
import { confirmQuitInAdvance } from './lifecycle/quitConfirm'
import { installAppKeepAwake, syncAppKeepAwake } from './serve/keepAwake'
import { getRunningTerminals } from './ipc/shell'
import { actorStore } from './actorStore'
import { getInterruptStore, joinedQuestionsChanged, registerInterruptHandlers, setJoinedQuestions } from './interrupts/ipcInterrupts'
import { answerJoinedQuestion, installJoinedServer, joinedQuestions } from './serve/joinedServer'
import { installJoinedSettings } from './serve/joinedSettings'
import { installJoinedTrust } from './serve/joinedTrust'
import { installJoinedIdentity } from './serve/joinedIdentity'
import { installJoinedLists } from './serve/joinedLists'
import { installJoinedOverview } from './serve/joinedOverview'
import { installJoinedBoards } from './serve/joinedBoards'
import { installJoinedMaps } from './serve/joinedMaps'
import { installJoinedArtifacts } from './serve/joinedArtifacts'
import { installJoinedVoiceLog } from './serve/joinedVoiceLog'
import { installJoinedExtensions } from './serve/joinedExtensions'
import { registerServerSignInHandlers } from './serve/serverSignIn'
import { registerSpawnHandlers } from './agents/ipcSpawn'
import { registerTeamHandlers } from './agents/ipcTeams'
import { registerLockHandlers } from './locks/ipcLocks'
import { registerMapHandlers } from './maps/ipcMaps'
import { installArtifactFrameProtocol } from './artifacts/artifactFrameProtocol'
import { registerPrivilegedSchemes } from './privilegedSchemes'
import { installMediaProtocol } from './media/mediaProtocol'
import { buildAppCsp } from './appCsp'
import { noteStartup, startLoadTimes } from './loadTimesLog'
import { journalStallCapture } from './journal/stallCapture'
import { countListeners, countSends } from './journal/ipcCounting'
import { workCounts } from './journal/workCounters'
import { provideRuntimeClients } from './journal/runtimeUsage'
import { provideOpenItems } from './journal/processSampling'
import { reportSandboxEnded } from './actions/extensionSandbox'
import { registerArtifactHandlers } from './artifacts/artifactService'
import { closeWorkspaceItems, getWorkspaceItems, registerExtensionDataHandlers } from './extensionData/extensionDataService'
import { registerBoardHandlers } from './boards/ipcBoards'
import { registerActorHandlers } from './ipc/actors'
import { registerPanelWriteHistoryHandlers } from './ipc/panelWriteHistory'
import { registerPanelAttributionHandlers } from './ipc/panelAttribution'
import { registerOAuthFlows } from './oauthBootstrap'
import { appTempFolder } from '../shared/appTempFolder'

// NOTE: runSmokeAssertions only ever runs when CATE_SMOKE_TEST=1. The 1200 ms
// wait below is part of the smoke-only branch in mainWin.once('ready-to-show')
// and never executes on normal launches. Do not re-introduce it on the hot path.
async function runSmokeAssertions(win: BrowserWindow): Promise<void> {
  const result = await win.webContents.executeJavaScript(`
    new Promise((resolve) => {
      setTimeout(() => {
        resolve({
          hasElectronAPI: typeof window.electronAPI === 'object',
          hasFullscreenCheck: typeof window.electronAPI?.isMainWindowFullscreen === 'function',
        })
      }, 1200)
    })
  `, true) as { hasElectronAPI?: boolean; hasFullscreenCheck?: boolean }

  if (!result?.hasElectronAPI || !result?.hasFullscreenCheck) {
    // eslint-disable-next-line messages/no-hardcoded-message -- this message is an internal assertion from the Electron smoke harness
    throw new Error('Smoke test failed: preload bridge did not initialize correctly')
  }
}

// =============================================================================
// Register all IPC handlers ONCE (not per-window)
// =============================================================================

/**
 * Critical-path IPC handlers — registered synchronously before the first
 * BrowserWindow is created. These are everything the renderer might call
 * during settings load, session restore, and the first paint.
 *
 * Terminal + shell handlers are in the critical set because terminal:create
 * can fire as soon as the session restore reaches a terminal node, which can
 * happen before `ready-to-show`. Pushing them to the deferred set caused
 * "no handler registered" errors in practice.
 */
function registerCriticalHandlers(): void {
  registerInterruptHandlers()
  // A joined server app's chats, questions, model servers and sign-ins (Always-On Server REQ-006).
  setJoinedQuestions({ list: joinedQuestions, answer: answerJoinedQuestion })
  installJoinedServer(joinedQuestionsChanged)
  installJoinedSettings()
  installJoinedTrust()
  installJoinedIdentity()
  installJoinedLists()
  installJoinedOverview()
  installJoinedBoards()
  installJoinedMaps()
  installJoinedArtifacts()
  installJoinedVoiceLog()
  installJoinedExtensions()
  registerServerSignInHandlers({ localApiKey: providerId => authManager.apiKeyFor(providerId) })
  registerLockHandlers()
  registerTeamHandlers()
  registerPauseHandlers()
  registerGoalHandlers()
  registerOverviewHandlers()
  observeCosts(codingManager, undefined, undefined, refreshActorStats)
  registerStatsHandlers()
  registerSpawnHandlers()
  registerBoardHandlers()
  registerMapHandlers()
  registerArtifactHandlers()
  registerExtensionDataHandlers()
  setWorkspaceExtensionDataLifecycle({ load: getWorkspaceItems, close: closeWorkspaceItems })
  registerStoreHandlers()
  registerWorkspaceConfigHandlers()
  registerWorkspaceAboutHandlers()
  installNavigator()
  installPdfPagesWindows(isQuitCommitted)
  registerUIStateHandlers()
  registerProjectStateHandlers()
  // Always-On Server REQ-019: the workspace layout as a live model every screen views.
  registerLiveLayoutHandlers()
  registerControlHandlers()
  registerProjectChatsHandlers(codingManager)
  // Voice REQ-031 c2: a voice chat whose last turn never settled was cut off.
  setInterruptedDeriver((root, chats) => deriveInterrupted(chats, {
    isLive: chatId => codingManager.hasVoiceSession(chatId), readSession: file => {
      const workspace = workspaceUsingRoot(root)
      if (!workspace) return Promise.reject(new Error(englishT('main:startup.unknownVoiceWorkspace')))
      return readSessionTail(sessionRange(file, { scopeId: workspace.id }), isPromptLine)
    },
  }))
  registerWorkspaceHandlers()
  registerWorkspaceSearchHandlers()
  registerFilesystemHandlers()
  registerTerminalHandlers()
  registerActorHandlers()
  registerPanelWriteHistoryHandlers()
  registerPanelAttributionHandlers()
  registerShellHandlers()
  registerMenuHandlers()
  registerContextHandlers()
  registerSwitcherHandlers()
  installWindowSwitcher(workspacesInWindow)
  // Window, dialog, panel-transfer, dock, and drag IPC. Split into focused
  // modules; the panel/dock/drag handlers need the window factory injected.
  registerDialogHandlers()
  registerDownloadHandlers()
  registerMediaHandlers()
  registerCaptureHandlers()
  registerBrowserControlHandlers()
  registerBrowserViewHandlers()
  registerBrowserCredentialHandlers()
  registerWindowControlHandlers()
  registerDockWindowHandlers({ createWindow })
  registerWindowLoading()
  registerWindowPanelHandlers()
  registerWindowRestored()
  registerDragHandlers({ createWindow })
  // Resource profiler — no-op unless CATE_PERF=1.
  startPerfMonitor()
  ipcMain.handle(PERF_GET, () => getLatestSnapshot())
  ipcMain.handle(PERF_CPU_SAMPLE, () => samplePerfCpu())
}

/**
 * Background IPC handlers — registered after the first paint inside
 * mainWin.once('ready-to-show'). Nothing on the critical render path
 * should depend on these.
 */
function registerDeferredHandlers(): void {
  registerGitHandlers()
  registerSearchHandlers()
  registerGitMonitorHandlers()
  registerNotificationHandlers()
  registerAuthHandlers(authManager)
  registerCodingHandlers(authManager, codingManager)
  registerAttachedChatHandler(codingManager)
  registerSkillHandlers()
  setRuntimeWorkspaceHooks({
    remoteConnections: () => listWorkspaces().flatMap(ws => isRemoteRuntimeConnection(ws.connection) ? [ws.connection] : []),
    activity: runtimeIds => ({ terminals: terminalCountForRuntimes(runtimeIds), agentChats: codingManager.liveSessionCountForRuntimes(runtimeIds) }),
  })
  registerRuntimeHandlers()
  registerConnectionStepHandlers()
  registerServerComputersHandlers()
  app.on('will-quit', cancelConnectionSteps)
  registerExtensionHandlers()
  registerSearchKeyHandlers()
  registerExternalToolHandlers()
  registerVoiceHandlers()
  registerGuestDictation()
  void import('./serviceChoice').then(({ reconcileConnectionChoices }) => reconcileConnectionChoices()).catch(error => log.warn('[connections] choice reconciliation failed', error))
}

// =============================================================================
// App lifecycle / bootstrap
// =============================================================================

// Native dialogs and menu labels read the shared English resources.
initI18n()

// Set app name before menu and window creation
app.setName(BRAND.name)
enableAgentBrowserBackend()

// Windows: the toast notification system keys off the AppUserModelID, and it
// must match the install shortcut's ID (electron-builder uses `appId`) for the
// notification 'click' event to fire reliably. No-op on macOS/Linux.
if (process.platform === 'win32') {
  app.setAppUserModelId(BRAND.pinned.appId)
}

// Cap every browser session's HTTP cache at 100 MB (see browserCacheLimit.ts).
applyBrowserCacheLimit(app.commandLine)

// In dev mode, use a separate userData directory so dev and production don't collide.
// (The base path is pinned by ./pinUserData, not derived from the app name.)
if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('userData'), 'Dev'))
}

// First-start simulation (`npm run dev:firststart`). Point userData at a
// dedicated dir that's wiped on every launch, so the app boots exactly like a
// brand-new install: telemetry notice + onboarding tour, empty session, no
// recent projects or saved window geometry. Dev-only; never in a packaged app.
if (!app.isPackaged && process.env.CATE_FRESH_USERDATA === '1') {
  const fs = require('fs') as typeof import('fs')
  const dir = path.join(app.getPath('userData'), 'FirstStart')
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* noop */ }
  fs.mkdirSync(dir, { recursive: true })
  app.setPath('userData', dir)
  log.info('[firststart] fresh userData (wiped on each launch): %s', dir)
}

// Dev-only: simulate launching right after an update at a given level
// (major / minor / patch). Uses its own wiped userData dir, then seeds the
// analytics state so `checkAndReportUpdate` sees a version bump from a synthetic
// previous version. The grandfather block below marks it as an existing
// (already-onboarded) user, so the onboarding tour stays hidden — but the
// telemetry notice still appears, because the simulated profile hasn't
// acknowledged the current TELEMETRY_NOTICE_VERSION (exactly like a real user
// updating into this release). The post-update changelog/feedback dialog then
// appears for every simulated version bump. See dev:update:*.
if (!app.isPackaged && (process.env.CATE_SIMULATE_UPDATE === 'major' || process.env.CATE_SIMULATE_UPDATE === 'minor' || process.env.CATE_SIMULATE_UPDATE === 'patch')) {
  const level = process.env.CATE_SIMULATE_UPDATE
  const fs = require('fs') as typeof import('fs')
  const dir = path.join(app.getPath('userData'), `SimUpdate-${level}`)
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* noop */ }
  fs.mkdirSync(dir, { recursive: true })
  app.setPath('userData', dir)
  const from = devSimulateUpdateFrom(level)
  log.info('[sim-update] %s: simulating update %s → %s (userData: %s)', level, from, app.getVersion(), dir)
}

// In E2E mode, use a fresh tmpdir per launch so Playwright runs are isolated
// from each other and from local dev state. The harness sets CATE_E2E=1.
if (process.env.CATE_E2E === '1') {
  const switches: string[] = JSON.parse(process.env.CATE_E2E_CHROMIUM_ARGS ?? '[]')
  for (const arg of switches) {
    const [name, ...value] = arg.replace(/^--/, '').split('=')
    if (['use-fake-ui-for-media-stream', 'use-fake-device-for-media-stream', 'use-file-for-fake-audio-capture'].includes(name)) {
      app.commandLine.appendSwitch(name, value.join('='))
    }
  }
  // The e2e window is never shown, so Chromium throttles it. Per-window
  // backgroundThrottling:false isn't enough on Windows: its native occlusion
  // detection marks a never-mapped window as occluded and freezes the
  // compositor — and with it the rAF loop that applies node-drag transforms —
  // so every drag spec times out on the Windows runner while no-op specs pass.
  // These switches (no-ops on macOS/Linux, where the symptom doesn't occur)
  // disable that occlusion freeze and renderer/timer backgrounding. Must run
  // before app-ready, which this module-level block does.
  app.commandLine.appendSwitch('disable-features', [app.commandLine.getSwitchValue('disable-features'), 'CalculateNativeWinOcclusion',
    ...(switches.some(arg => arg.startsWith('--use-file-for-fake-audio-capture=')) ? ['AudioServiceSandbox'] : [])].filter(Boolean).join(','))
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
  app.commandLine.appendSwitch('disable-background-timer-throttling')

  const fs = require('fs') as typeof import('fs')
  const os = require('os') as typeof import('os')
  const requestedUserData = process.env.CATE_E2E_USER_DATA
  const tmp = requestedUserData
    ? path.resolve(requestedUserData)
    : fs.mkdtempSync(path.join(appTempFolder(), 'e2e-'))
  fs.mkdirSync(tmp, { recursive: true })
  app.setPath('userData', tmp)
  // Keep the e2e app out of the macOS dock / app-switcher so launching it never
  // foregrounds the shared Electron bundle (and a running `npm run dev`).
  app.dock?.hide()
}

// The headless start (Always-On Server REQ-027 AC2): with no display on Linux,
// `--serve-headless` starts the app again on a virtual display and returns, or
// says why it can't. Before the lock: the copy it starts takes it.
if (process.argv.includes(SERVE_HEADLESS_ARG)) {
  const decision = headlessStart({ platform: process.platform, env: process.env, exePath: process.execPath, args: process.argv.slice(1) })
  const outcome = runHeadlessStart(decision, {
    spawn: (command, args) => spawn(command, args, { detached: true, stdio: 'ignore', env: process.env }),
    print: line => process.stdout.write(`${line}\n`),
    text: ref => t(ref.key, ref.params ?? {}),
  })
  if (!outcome.goOn) (process as unknown as { reallyExit(code: number): never }).reallyExit(outcome.exitCode)
}

// One copy per profile (Always-On Server REQ-002 AC3). The lock is keyed on the
// userData folder, so it is taken only now that the folder is final: a test or
// app-driver copy has its own and never collides with the running app. A second
// launch has already told the first copy (which opens its window) and exits at
// once, before anything below reads or writes the shared profile.
if (!servePlatform().singleInstance.hold(app)) {
  (process as unknown as { reallyExit(code: number): never }).reallyExit(0)
}

// Register the macOS open-file handler at top level: the event can fire before
// app-ready, so we must be listening early to queue paths into pendingOpenPaths.
registerOpenFileHandler()

// Build application menu
buildApplicationMenu()

const buildDetails = formatBuildDetails(readBuildDetails())
log.info('%s v%s starting (pid %d, electron %s, node %s, chromium %s, platform %s, os %s, arch %s, %s)',
  BRAND.name, app.getVersion(), process.pid, process.versions.electron, process.versions.node,
  process.versions.chrome, process.platform, process.getSystemVersion(), process.arch, buildDetails)

// Load persisted settings synchronously so window-creation code paths can read
// them before the async electron-store finishes initializing.
loadSettingsSyncFromDisk()
// Actor identity is available before any restored terminal or coding-agent
// panel can create a session. Existing actors survive; live bindings restart.
actorStore.initializeProcess()
// Orphaned waits are durably cancelled before any window or deferred handler.
getInterruptStore().load()

// Optional GPU-rasterization workaround (off by default). Under this app's GPU
// load — many live xterm WebGL contexts + the worktree-territory WebGL2 renderer
// + the canvas's `will-change: transform` compositing churn — Chromium's shared
// GPU glyph atlas can intermittently corrupt, repainting text with random
// missing glyphs (most visible in the file tree). Moving rasterization to the
// CPU removes the glyph atlas from the path; WebGL still renders and composites
// on the GPU, so terminals/territory stay accelerated. Command-line switches
// must be set before app-ready (this runs at module load), so the toggle only
// takes effect after a restart.
if (getSettingSync('disableGpuRasterization')) {
  app.commandLine.appendSwitch('disable-gpu-rasterization')
  log.info('[gpu] GPU rasterization disabled via setting (text rendered on CPU)')
}

// Scope the onboarding tour to genuine first installs. Anyone who has launched
// Cate before is marked past it, so an update never replays the tour. The
// telemetry notice (WelcomeDialog) intentionally has NO such clause — every
// user whose acknowledged notice version is below TELEMETRY_NOTICE_VERSION
// sees it once, updaters included.
if (hasRunBefore()) {
  if (!getSettingSync('onboardingCompleted')) {
    void setSettingsFromMain({ onboardingCompleted: true })
  }
}

// Under Playwright the profile is a fresh tmpdir, which would otherwise trigger
// the telemetry notice + onboarding takeover and cover the canvas the specs
// drive. Mark both as already handled so e2e starts on a clean canvas. Runs
// before the renderer queries settings, so the dialogs never flash.
if (IS_E2E) {
  void setSettingsFromMain({ telemetryNoticeAcknowledgedVersion: TELEMETRY_NOTICE_VERSION, onboardingCompleted: true })
}

// Initialize Sentry as early as possible — before any IPC handlers or windows.
// Always on in packaged builds; no-op in dev unless SENTRY_DSN is set.
initSentry()
initAnalytics()

// Telemetry-notice acknowledgement from the renderer (WelcomeDialog).
registerTelemetryNoticeHandler()

// Provide the menu module a way to spawn additional main windows without
// importing this file (which would create a circular dependency).
setNewMainWindowFn(() => createWindow({ type: 'main' }))

// ---------------------------------------------------------------------------
// Crash / signal teardown. Local terminals run in the runtime daemon
// subprocess: when this main process dies its stdin closes, and the daemon's
// `process.stdin.on('close')` handler (src/runtime/index.ts) group-kills its
// ptys and exits — so dev servers/watchers don't survive as zombies. No
// in-process PTY cleanup is needed here anymore.
// ---------------------------------------------------------------------------

// Global error handlers — Sentry (when configured) captures the error before
// process exit.
process.on('uncaughtException', (err) => {
  recordUnhandledError('main', err)
  log.error('uncaughtException: %O', err)
  captureMainException(err)
  flushSentry().finally(() => process.exit(1))
})
process.on('unhandledRejection', (reason) => {
  recordUnhandledError('main', reason)
  log.error('unhandledRejection: %O', reason)
  captureMainException(reason)
})

process.on('SIGTERM', () => {
  log.info('Received SIGTERM, exiting')
  process.exit(0)
})

process.on('SIGINT', () => {
  log.info('Received SIGINT, exiting')
  process.exit(0)
})

startLoadTimes(journalStallCapture())
runtimes.onConnected(id => { if (id === LOCAL_RUNTIME_ID) noteStartup('fileService') })
reportSandboxEnded((label, reason) => log.warn('[sandbox] %s ended: %s', label, reason))

// Custom schemes (artifact frame, media) must be privileged before app ready.
registerPrivilegedSchemes()

app.whenReady().then(async () => {
  void configureOptimizationCapture(getSettingSync('optimizationCapture'))
  try {
    const profileSource = findSourceDir([
      path.join(app.getAppPath(), 'src', 'agent', 'profile'),
      path.join(process.resourcesPath ?? '', 'agent-profile'),
    ])
    if (!profileSource) throw new Error(t('main:errors.profileDirMissing'))
    await seedProfile(app.getPath('userData'), profileSource, message => log.warn(message))
  } catch (err) {
    log.error('[profile] seeding failed: %O', err)
  }
  try { cleanExampleScratch() } catch (error) { log.warn('Could not clean old extension example copies', error) }
  registerOAuthFlows()
  // Phase 0 perf marker — log a high-resolution timestamp at app.whenReady
  // so cold-launch traces can be reconstructed from main + renderer logs.
  log.info('[perf] app.whenReady t=%dms', Math.round(performance.now()))
  log.info('App ready, resolving shell environment...')

  // Resolve the user's real shell environment before registering handlers.
  // This ensures MCP servers, `which` lookups, etc. see the full PATH.
  await initShellEnv()
  log.info('Shell environment resolved')

  // Agent hook stream: subscribes to each runtime's normalized hook events as
  // it connects. Armed BEFORE the LOCAL connect below so the subscription can
  // never miss the connected event.
  registerAgentHookForwarding()
  void import('./workspaceModel/windowless').then(module => { module.registerCodingAgentHandlers() })

  // Bring the local workspace online: provision + launch the host-target runtime
  // tarball as a local daemon, the same path remote hosts use. Done after the shell
  // env so the daemon inherits the full PATH for git/terminals. This registers a
  // DeferredRuntime SYNCHRONOUSLY (resolve(LOCAL) works immediately) and connects
  // the daemon in the background, so first-run tarball provisioning never blocks
  // the window paint — early IPC ops queue behind the deferred's `ready`.
  const runtimeEnv = getShellEnv()
  const e2ePathPrefix = process.env.CATE_E2E === '1'
    ? process.env.CATE_E2E_PATH_PREPEND
    : undefined
  runtimes.ensureLocalRuntime({
    root: app.getPath('home'),
    env: e2ePathPrefix
      ? { ...runtimeEnv, PATH: `${e2ePathPrefix}${path.delimiter}${runtimeEnv.PATH ?? ''}` }
      : runtimeEnv,
    idleSuspend: getSettingSync('autoSuspendIdleTerminals'),
  })

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const origin = details.url
    if (origin.startsWith('file://') || (process.env.ELECTRON_RENDERER_URL && origin.startsWith(process.env.ELECTRON_RENDERER_URL))) {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [buildAppCsp({ devServer: !!process.env.ELECTRON_RENDERER_URL })],
        },
      })
    } else {
      callback({})
    }
  })

  installWebContentsSecurity()
  installArtifactFrameProtocol()
  installMediaProtocol({
    resolve: (filePath) => {
      const { runtime, path } = resolveLocator(filePath)
      return { file: runtime.file, path }
    },
  })
  installProxyAuthHandler()
  registerCriticalHandlers()
  log.info('Critical IPC handlers registered')
  // Running with no window (Always-On Server REQ-009): what runs, for the
  // menu-bar item that shows while no window is open.
  setRunningWorkHook(() => ({ chats: codingManager.busySessionCount(), terminals: getRunningTerminals().length }))
  // The same work by name, for a joining computer's update choice (REQ-005 AC2).
  setRunningWorkListHook(() => [
    ...codingManager.busySessions().map(chat => ({ kind: 'chat' as const, name: chat.name, state: chat.waitingForYou ? 'waitingForYou' as const : 'answering' as const })),
    ...getRunningTerminals().map(terminal => ({ kind: 'terminal' as const, name: '', state: 'running' as const, ...(terminal.processName ? { process: terminal.processName } : {}) })),
  ])
  installServerTray()
  // "Let other computers connect" (REQ-029): this computer's own setting, read in
  // main with or without a window. Turned off: joined screens get the serving-off
  // card and the keep-awake hold is released at once (AC6, AC7).
  setServeSwitchReader(() => getSettingSync('acceptConnections'))
  onServeSwitchChange(on => {
    syncAppKeepAwake()
    if (!on) endJoinsServingOff()
  })
  // The offer to change the machine's own sleep setting (REQ-011).
  installSleepOffer()
  // Joining screens: the join socket, served once the app's own back end is up
  // (REQ-001, Spec §7.2). Never throws; a failure is logged.
  // The server's list of its workspaces, served to computers before they join
  // (Remote Works Like Local REQ-008). Never throws.
  installServerWorkspaces()
  installWorkspaceHistory()
  registerWorkspaceChooserHandlers()
  registerWorkspaceViews()
  registerChooserFolderHandlers()
  // One record per server on this computer, made once from the saved server
  // workspaces and their sign-ins (Remote Works Like Local REQ-011 AC5).
  void convertSavedServers(getRemoteProjects).catch(error => log.warn('[runtime] could not make the server records: %O', error))
  installJoinServer()
  // The machine stays awake while it serves: on a computer set up as a server,
  // or while agent work or this computer's own terminals run (REQ-010, Matt,
  // 2026-12-08); released at the default quit.
  try { setSetUpMarkStore(fileSetUpMarkStore(serveRoot())) } catch (error) { log.warn('[serve] no set-up mark store: %O', error) }
  installAppKeepAwake(() => ({
    servingOn: servingAllowed(),
    setUpAsServer: setUpAsServer(),
    workRunning: codingManager.busySessions().some(chat => !chat.waitingForYou) || getRunningTerminals(LOCAL_RUNTIME_ID).length > 0,
  }), onServeStateChange)

  // Install the cate-theme skill into ~/.claude/skills (copy-if-missing) so the
  // LOCAL Claude Code discovers theme authoring anywhere. The cate-cli skill is
  // NOT installed globally — it is seeded per-workspace for every supported
  // agent at workspace open (seedCateCliSkill), where the CLI actually works.
  void installBundledSkill('theme')
  void installBundledSkill('map')

  // Started by a joining app (Always-On Server REQ-002 AC1, AC4): no window, in
  // keep-running mode, so leaving joined screens never quits it. The handlers a
  // window's first paint would register are registered now; a window opened
  // later (Dock, second launch, menu-bar item) works as after a keep-running quit.
  if (startedWindowless(process.argv)) {
    if (!servingAllowed()) {
      // Started by Connect while "Let other computers connect" is off (REQ-029
      // AC5): it listens only to refuse the join, then quits; nothing is marked.
      log.info('Started with no window, but other computers may not connect: refusing, then quitting')
      const quitNow = () => {
        quitWithoutStoppedMark()
        confirmQuitInAdvance()
        app.quit()
      }
      const guard = quitAfterRefusingWhileOff({ quit: quitNow })
      onServingOffRefused(() => guard.refused())
      noteStartup('windowReady')
      registerDeferredHandlers()
      return
    }
    log.info('Started with no window to serve joining screens')
    enterKeepRunningMode()
    // It serves with no window: the sleep offer waits for the next window here.
    appSleepOffer()?.servedWithoutWindow()
    noteStartup('windowReady')
    registerDeferredHandlers()
    return
  }

  const mainWin = createWindow({ type: 'main' })
  log.info('Main window created (id=%d)', mainWin.id)

  // Check for a crash report from the previous session — shows an opt-in
  // dialog if one exists. Deferred until the window is usable so the dialog has
  // a parent window and doesn't block startup. did-finish-load is a fallback
  // for hidden-window startup paths where ready-to-show never arrives.
  let mainWindowReadyHandled = false
  const markMainWindowReady = (reason: string): void => {
    if (mainWindowReadyHandled || mainWin.isDestroyed()) return
    mainWindowReadyHandled = true
    log.info('Main window ready via %s', reason)
    noteStartup('windowReady')
    setMainWindowReady(true)
    flushPendingOpenPaths()
    // Register deferred IPC handlers and start the auto-updater now that the
    // first usable renderer load has landed. Anything not on the cold-launch
    // critical path belongs here.
    registerDeferredHandlers()
    void installedFonts()
    log.info('Deferred IPC handlers registered')
    initAutoUpdater()
    // Detect a version change since last launch and emit an app_updated event
    // before app_start, so the upgrade path lands in analytics in order.
    fireStartupTelemetry(mainWin)
    if (process.env.CATE_SMOKE_TEST === '1') {
      runSmokeAssertions(mainWin)
        .then(() => app.exit(0))
        .catch((err) => {
          log.error('[smoke] %O', err)
          app.exit(1)
        })
    }
  }
  mainWin.once('ready-to-show', () => markMainWindowReady('ready-to-show'))
  mainWin.webContents.once('did-finish-load', () => markMainWindowReady('did-finish-load'))
})

// Window lifecycle: window-all-closed, activate, and the before-quit / will-quit
// / quit teardown sequence (session flush coordination, PTY teardown, locks).
const registerInvoke = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) => registerInvoke(channel, journalIpcHandler(channel, listener))
// Sends from the windows (ipcMain.on) and from main to every window or page (webContents.send)
// are counted per channel while capture is on (REQ-073).
countListeners(ipcMain, workCounts)
// The workspaces' runtimes and what is open, for the journal's process samples (REQ-074).
provideRuntimeClients(() => runtimes.usageClients())
provideOpenItems(getWindowPanels, () => listWorkspaces().length)
app.on('web-contents-created', (_event, contents) => countSends(Object.getPrototypeOf(contents), workCounts))
registerLifecycleHandlers()
registerCrashCapture(app)
registerPanelCapture()
captureExtensionLogs(extensionLogs, getWindowPanels, recordJournalEvent, joinedPanelServer)
registerJournalLogIngest()
registerJournalHandlers()
// Voice REQ-031 c2: the working voice conversations are recorded inside the
// quit sequence (shutdown.ts finishQuit), before coding sessions are disposed.
