// =============================================================================
// The server app's answers to the agent's screen commands when no window is
// open (Always-On Server REQ-007): the commands of commands.ts, given the
// app's real workspace list, saved layout, terminals and files.
//
// "No window" is decided for the whole app: every workspace is shown in a main
// window when one is open, so with one open it answers as before (and saves
// what it shows); with none, these answer.
// =============================================================================

import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { englishT } from '../../shared/i18n'
import { LOCAL_RUNTIME_ID, formatLocator, parseLocator } from '../../shared/runtimeLocator'
import { getWorkspaceInfo } from '../workspaceManager'
import { getActiveMainWindow, listWindows } from '../windowRegistry'
import { updateSessionFromModel, loadProjectState } from '../projectWorkspaceStore'
import { layoutModel } from './appLayoutModel'
import { toBranchName, worktreePathFor } from '../../shared/worktreeNames'
import { syncNewWorktreeSkills } from '../ipc/git'
import { killTerminal, requireTerminalEnd, spawnTerminal, writeTerminal } from '../ipc/terminal'
import { terminalHub } from './terminals'
import { createWindowlessCommands, WINDOWLESS_METHODS, type CallContext, type CommandAnswer } from './commands'
import { rememberLayoutPanels } from './modelPanels'
import { workspaceControl } from './appControl'
import { SERVER_SCREEN } from './control'
import { screenList } from '../../shared/screenNames'
import { codingAgentRunBook, createCodingAgentDriver, type CodingAgentCall, type CodingAgentOutcome, type WorktreeReview } from './codingAgentRuns'
import type { ServedCodingAgents } from '../serve/chatsServed'
import { getWorkspaceConfig } from '../workspaceConfigStore'
import { resolveAgentHookMode } from '../../shared/agentHookModes'
import { AGENTS, type AgentId } from '../../shared/agents'
import { inspectAgentHooks } from '../ipc/agentHookEvents'
import { resolveLocator } from '../runtime/runtimeManager'
import { broadcastToAll } from '../windowRegistry'
import { CODING_AGENT_CALL, CODING_AGENT_JOINED_RUNS, CODING_AGENT_JOINED_WORKTREES, CODING_AGENT_RUN_CHANGED, CODING_AGENT_WORKTREE_REMOVED } from '../../shared/ipc-channels'
import { ipcMain, webContents } from 'electron'
import type { ServedPage } from '../browser/serverBrowser'
import { beginAgentBrowserAutomation, endAgentBrowserAutomation } from '../browser/automationRegistry'
import { loadChats, saveChats } from '../projectChatsStore'
import log from '../logger'

/** Columns and rows a terminal starts with before any screen shows it (the screen resizes it). */
const START_SIZE = { cols: 120, rows: 32 }

/** The workspace of each folder answered for, so its panels are remembered for the gates. */
const workspaceOfFolder = new Map<string, string>()

function localWorkspace(workspaceId: string): { locator: string; folder: string; name: string } | null {
  const info = getWorkspaceInfo(workspaceId)
  if (!info?.rootPath) return null
  const { runtimeId, path: folder } = parseLocator(info.rootPath)
  if (runtimeId !== LOCAL_RUNTIME_ID || !folder) return null
  workspaceOfFolder.set(folder, workspaceId)
  return { locator: info.rootPath, folder, name: info.name }
}

async function readLayout(folder: string) {
  const ws = (await loadProjectState(folder))?.workspace ?? null
  const workspaceId = workspaceOfFolder.get(folder)
  if (workspaceId) rememberLayoutPanels(workspaceId, ws)
  return ws
}

/** How long a page with nobody there is waited on to go back or forward. */
const HISTORY_WAIT_MS = 10_000

/** A hosted page's address once its navigation (back, forward) has settled. */
function settled(page: ServedPage, go: () => Promise<unknown>): Promise<string> {
  return new Promise(resolve => {
    let stop = () => {}
    const timer = setTimeout(() => { stop(); resolve(page.state().url) }, HISTORY_WAIT_MS)
    stop = page.onEvent(event => {
      if (event.type !== 'did-stop-loading' && event.type !== 'did-navigate-in-page') return
      clearTimeout(timer)
      stop()
      resolve(page.state().url)
    })
    void go().catch(() => { clearTimeout(timer); stop(); resolve(page.state().url) })
  })
}

/** The panel's page in this app's host, as the agent's commands reach it with no window (REQ-023 AC4). */
// The page code is loaded when first used: it brings Electron's views and windows with it.
const hostedPages = () => import('../browser/hostedBrowsers').then(module => module.hostedBrowsers)

async function hostedPage(folder: string, panel: { panelId: string; url: string; jar: string }) {
  const page = await (await hostedPages()).hosted({ folder, panelId: panel.panelId, jar: panel.jar, url: panel.url, width: 1280, height: 800 })
  const contents = () => {
    const found = page.contentsId === undefined ? undefined : webContents.fromId(page.contentsId)
    if (!found || found.isDestroyed()) throw new Error('webview-not-ready')
    return found
  }
  return {
    state: () => page.state(),
    async navigate(url: string) {
      await page.command({ op: 'loadURL', url })
      return page.state().url
    },
    reload: () => { void page.command({ op: 'reload' }) },
    back: () => settled(page, () => page.command({ op: 'goBack' })),
    forward: () => settled(page, () => page.command({ op: 'goForward' })),
    async agent(method: string, args: Record<string, unknown>) {
      const target = contents()
      const { agentBrowserService } = await import('../browser/agentBrowser')
      await agentBrowserService.register(target, panel.panelId, panel.panelId)
      // Nothing the agent does here is a person's write (browserControl.ts does the same).
      beginAgentBrowserAutomation(target.id)
      try {
        const answer = await agentBrowserService.execute(target.id, method, args)
        return answer.error ? { error: answer.error } : { result: answer.result }
      } finally {
        endAgentBrowserAutomation(target.id)
      }
    },
  }
}

const commands = createWindowlessCommands({
  workspace: localWorkspace,
  hostedPage,
  closeHostedPage: async (folder, panelId) => { (await hostedPages()).closePanel(folder, panelId) },
  unsavedOnScreens: (folder, panelId) => workspaceControl.unsavedElsewhere(folder, [panelId], SERVER_SCREEN).map(screen => screen.name),
  readLayout,
  async updateLayout(folder, change) {
    // Through the layout model: saved here, and shown live on every screen (REQ-019).
    const next = await layoutModel.change(folder, change)
    const workspaceId = workspaceOfFolder.get(folder)
    if (workspaceId) rememberLayoutPanels(workspaceId, next)
    return next
  },
  startTerminal: options => spawnTerminal({ ...START_SIZE, cwd: options.cwd, workspaceId: options.workspaceId, panelId: options.panelId,
    callerActorId: options.callerActorId, requestedActorName: options.requestedActorName,
    ...(options.codingAgentLaunch ? { codingAgentLaunch: options.codingAgentLaunch } : { spawnedAgent: true }) }, -1),
  findTerminal(folder, panelId) {
    const held = terminalHub.find({ folder, panelId })
    return held ? { id: held.id, text: () => held.output.buffer.text() } : null
  },
  // A terminal a joined screen started is reached through the hub; this app's own through its records.
  writeTerminal: (id, data) => terminalHub.write(id, data) || writeTerminal(id, data),
  // A screen's terminal with an agent of this app bound to it: this app's capabilities are asked first (REQ-026 AC5).
  stopTerminal: (id, callerActorId) => { requireTerminalEnd(id, callerActorId); if (!terminalHub.kill(id)) killTerminal(id, callerActorId) },
  async fileKind(file) {
    const stat = await fs.stat(file).catch(() => null)
    return stat ? stat.isDirectory() ? 'directory' : 'file' : null
  },
  async addWorkerChat(locator, chat) {
    const now = Date.now()
    const chats = await loadChats(locator)
    await saveChats(locator, [...chats, { ...chat, createdAt: now, updatedAt: now, lastMessageAt: now, workerManaged: true }])
  },
  async patchWorkerChat(locator, id, patch) {
    const chats = await loadChats(locator)
    if (!chats.some(chat => chat.id === id && chat.workerManaged)) return false
    await saveChats(locator, chats.map(chat => chat.id === id ? { ...chat, ...patch, updatedAt: Date.now() } : chat))
    return true
  },
  newId: randomUUID,
  text: {
    canvasTitle: englishT('common:defaults.panelTitle.canvas'),
    terminalTitle: englishT('extensions:api.terminalLabel'),
    browserTitle: englishT('common:defaults.panelTitle.browser'),
    untitledTitle: englishT('common:defaults.panelTitle.untitled'),
    artifactTitle: englishT('common:panels.artifact.label'),
    boardTitle: englishT('common:defaults.panelTitle.board'),
    mapTitle: englishT('common:defaults.panelTitle.map'),
    nobodyThere: englishT('extensions:api.nobodyAtScreen'),
    pageNotLoaded: englishT('extensions:api.pageNotLoaded'),
    unsavedElsewhere: screens => englishT('extensions:api.unsavedElsewhere', { screens: screenList(screens), count: screens.length }),
    pathRequired: englishT('panels:hostPanelActions.pathRequired'),
    pathOutside: englishT('panels:hostPanelActions.pathOutsideWorkspace'),
    pathIsDirectory: englishT('panels:hostPanelActions.pathIsDirectory'),
    panelIdRequired: englishT('panels:hostPanelActions.panelIdRequired'),
    titleRequired: englishT('panels:hostPanelActions.titleRequired'),
    renameArgs: englishT('panels:hostPanelActions.renameArgs'),
    panelMissing: englishT('panels:hostPanelActions.panelMissing'),
    unknownPanel: englishT('panels:hostPanelActions.unknownPanel'),
    workerTitle: englishT('context:defaults.workerName'),
    creatorRequired: englishT('agent:teamWorkerPanel.creatorActorRequired'),
  },
})

/** The saved session of a workspace on this computer (a window writes it). */
async function savedSession(workspaceId: string) {
  const ws = localWorkspace(workspaceId)
  return ws ? (await loadProjectState(ws.folder))?.session ?? null : null
}

function vcsOf(locator: string) {
  const { runtime, path: folder } = resolveLocator(locator)
  return { vcs: runtime.vcs, folder }
}

/** Colours a new worktree takes with no window (a window picks from its theme). */
const WORKTREE_COLORS = ['#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444']

/**
 * A coding agent's new worktree with nobody at a screen (REQ-007 AC3): its
 * branch and checkout are made here, by the window's rule (useWorktreeActions.ts),
 * and it is saved with the workspace, so a window opened later shows it.
 */
async function newWorktree(workspaceId: string, root: string, name: string, baseRef?: string): Promise<{ id: string; path: string }> {
  const ws = localWorkspace(workspaceId)
  if (!ws) throw new Error('workspace-not-found')
  const branch = toBranchName(name)
  if (!branch) throw new Error(englishT('workspace:worktree.nameRequired'))
  const repo = vcsOf(root)
  const links = getWorkspaceConfig(root).worktrees.links.map(link => link.trim()).filter(Boolean)
  const added = await repo.vcs.worktreeAdd(repo.folder, branch, worktreePathFor(repo.folder, branch),
    { createBranch: true, ...(baseRef ? { baseRef } : {}), ...(links.length ? { symlinkPaths: links } : {}) }, { scopeId: workspaceId })
  const locator = formatLocator({ runtimeId: parseLocator(root).runtimeId, path: added.path })
  await syncNewWorktreeSkills(workspaceId, root, locator)
  const id = `wt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const label = name.trim() !== branch ? name.trim() : undefined
  await updateSessionFromModel(ws.folder, session => {
    const worktrees = session.worktrees ?? []
    const used = new Set(worktrees.map(worktree => worktree.color))
    const color = WORKTREE_COLORS.find(candidate => !used.has(candidate)) ?? WORKTREE_COLORS[worktrees.length % WORKTREE_COLORS.length]
    return { ...session, worktrees: [...worktrees, { id, path: added.path, color, ...(label ? { label } : {}) }] }
  })
  return { id, path: locator }
}

/** A worktree gone with nobody at a screen: dropped from the saved workspace too. */
async function forgetWorktree(workspaceId: string, worktreeId: string): Promise<void> {
  const ws = localWorkspace(workspaceId)
  if (!ws) return
  await updateSessionFromModel(ws.folder, session => session.worktrees?.some(worktree => worktree.id === worktreeId)
    ? { ...session, worktrees: session.worktrees.filter(worktree => worktree.id !== worktreeId) } : null)
}

/** A coding agent's discarded worktree: windows drop it; with none open, so does the saved workspace. */
export async function codingAgentWorktreeRemoved(workspaceId: string, worktree: { id: string; path: string }): Promise<void> {
  broadcastToAll(CODING_AGENT_WORKTREE_REMOVED, workspaceId, worktree)
  // A window saves its own list; with none open, the saved list is changed here.
  if (nobodyAtTheApp()) await forgetWorktree(workspaceId, worktree.id).catch(error => log.warn('[coding agents] could not drop a worktree from the saved workspace: %O', error))
}

/**
 * The agent CLI a run uses in `cwd` (a window's driver used the same rule):
 * the preferred one when it reports its state there, else the first that does.
 */
async function resolveAgent(workspaceId: string, cwd: string, preferred: AgentId | ''): Promise<AgentId | { error: string }> {
  const root = getWorkspaceInfo(workspaceId)?.rootPath ?? ''
  const config = getWorkspaceConfig(root).terminalAgents.status
  const [states, fallback] = await Promise.all([inspectAgentHooks(cwd), root && root !== cwd ? inspectAgentHooks(root) : Promise.resolve([])])
  const present = (id: AgentId) => [...states, ...fallback].some(state => state.agentId === id && (state.injected || state.folderPresent))
  const ready = (id: AgentId) => { const mode = resolveAgentHookMode(config, id); return mode === 'on' || (mode === 'auto' && present(id)) }
  if (preferred) {
    if (ready(preferred)) return preferred
    const agent = AGENTS.find(candidate => candidate.id === preferred)!
    const reason = resolveAgentHookMode(config, preferred) === 'off' ? 'off' : 'not-reporting'
    return { error: englishT('agent:codingAgentDriver.hooksNotReady', { agent: preferred, reason, message: englishT('agent:hooks.preferredNotReady', { agent: agent.displayName }) }) }
  }
  const first = AGENTS.find(agent => ready(agent.id))
  return first ? first.id : { error: englishT('agent:codingAgentDriver.hooksNotReady', { agent: 'none', reason: 'not-reporting', message: englishT('agent:hooks.noneReady') }) }
}

/** Every `cate.codingAgent.*` method, answered by main with or without a window (REQ-007 AC3). */
export const codingAgents = createCodingAgentDriver({
  book: codingAgentRunBook,
  async saved(workspaceId) {
    const session = await savedSession(workspaceId)
    const root = getWorkspaceInfo(workspaceId)?.rootPath ?? ''
    return Object.values(session?.panels ?? {}).flatMap(panel => panel.codingAgentRun
      ? [{ run: { ...panel.codingAgentRun, panelId: panel.panelId }, cwd: panel.workingDirectory ?? root }] : [])
  },
  workspaceRoot: workspaceId => getWorkspaceInfo(workspaceId)?.rootPath ?? null,
  async worktrees(workspaceId) {
    return ((await savedSession(workspaceId))?.worktrees ?? []).map(worktree => ({ id: worktree.id, path: worktree.path }))
  },
  newWorktree,
  windowOpen: () => !nobodyAtTheApp(),
  launch: (workspaceId, start) => commands.launchCodingAgent(workspaceId, start),
  resolveAgent,
  write: async (id, data) => terminalHub.write(id, data) || writeTerminal(id, data),
  kill: id => { if (!terminalHub.kill(id)) killTerminal(id) },
  git: {
    async review(workspaceId, root, worktree) {
      const repo = vcsOf(root)
      const status = await repo.vcs.status(repo.folder, { scopeId: workspaceId })
      if (!status.current) throw new Error('target-branch-not-found')
      return await vcsOf(worktree).vcs.worktreeReview(vcsOf(worktree).folder, status.current, { scopeId: workspaceId }) as unknown as WorktreeReview
    },
    async merge(workspaceId, root, branch, base) {
      const repo = vcsOf(root)
      const result = await repo.vcs.worktreeMergeTo(repo.folder, branch, base, { scopeId: workspaceId })
      return result.ok ? { ok: true } : { ok: false, message: result.message ?? 'merge-failed' }
    },
    async discard(workspaceId, root, worktree) {
      const repo = vcsOf(root)
      const checkout = vcsOf(worktree).folder
      const status = await repo.vcs.worktreeStatus(checkout, { scopeId: workspaceId })
      if (!status) throw new Error('worktree-not-found')
      await repo.vcs.worktreeRemove(repo.folder, checkout, { force: status.dirty }, { scopeId: workspaceId })
      await repo.vcs.branchDelete(repo.folder, status.branch, true, { scopeId: workspaceId })
    },
  },
  worktreeRemoved: (workspaceId, worktree) => { void codingAgentWorktreeRemoved(workspaceId, worktree) },
  newId: randomUUID,
  now: Date.now,
  text: {
    exited: detail => englishT('agent:codingAgentDriver.processExited', { detail }),
    failed: detail => englishT('agent:codingAgentDriver.gitFailed', { detail }),
    worktreeFailed: detail => englishT('agent:codingAgentDriver.worktreeCreateFailed', { detail }),
  },
})

// Each window shows a copy of every run (its panel's card and status); main's record is the one kept.
codingAgentRunBook.subscribe((workspaceId, run) => {
  try { broadcastToAll(CODING_AGENT_RUN_CHANGED, workspaceId, run, codingAgents.statusOf(workspaceId, run.id)) } catch { /* no windows */ }
})

/** A person's choice on a run's card, or a window's own `cate.codingAgent.*` call, answered here. */
async function callCodingAgent(workspaceId: string, ownerPanelId: string, name: string, args: Record<string, unknown>, ctx: CodingAgentCall = {}): Promise<CodingAgentOutcome> {
  // A person's choice on a run's card: `ownerPanelId` is then the run's own panel.
  if (name === 'applied' || name === 'kept' || name === 'discarded') {
    await codingAgents.load(workspaceId)
    return codingAgents.markFromWindow(workspaceId, ownerPanelId, name, typeof args?.branch === 'string' ? args.branch : undefined)
      ? { ok: true, result: null } : { ok: false, error: 'coding-agent-not-found' }
  }
  return codingAgents.answer(workspaceId, ownerPanelId, name, args ?? {}, ctx)
}

/** The coding agents as a joined screen's services see them (serve/chatsServed.ts). */
export const servedCodingAgents: ServedCodingAgents = {
  async runs(workspaceId) {
    await codingAgents.load(workspaceId)
    return codingAgentRunBook.list(workspaceId).map(entry => ({ run: entry.run, status: codingAgents.statusOf(workspaceId, entry.run.id) }))
  },
  subscribe: listener => codingAgentRunBook.subscribe((workspaceId, run) => listener(workspaceId, run, codingAgents.statusOf(workspaceId, run.id))),
  call: (workspaceId, ownerPanelId, name, args) => callCodingAgent(workspaceId, ownerPanelId, name, args),
}

/** A window's own coding-agent calls (its run cards' buttons, the e2e harness), answered here like the agent's. */
export function registerCodingAgentHandlers(): void {
  // A window that loads after a joined server sent its runs gets their copies now (REQ-007 AC2).
  ipcMain.handle(CODING_AGENT_JOINED_RUNS, async () => (await import('../serve/joinedServer')).joinedRunsForWindow())
  // …and the worktree list each joined server sent (GAP-039).
  ipcMain.handle(CODING_AGENT_JOINED_WORKTREES, async () => (await import('../serve/joinedServer')).joinedWorktreesForWindow())
  ipcMain.handle(CODING_AGENT_CALL, async (event, workspaceId: string, ownerPanelId: string, name: string, args: Record<string, unknown>) => {
    // A workspace joined to a server app: its coding agents are the server's, answered there.
    const { joinedServeFor, callServer } = await import('../serve/joinedServer')
    const joined = joinedServeFor(workspaceId)
    if (joined) {
      try {
        return await callServer(joined, 'codingAgent', 'call', [ownerPanelId, name, args ?? {}])
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    const { forwardToOwner } = await import('../extensions/extensionHostHandlers')
    return callCodingAgent(workspaceId, ownerPanelId, name, args ?? {}, {
      // This window draws a run it creates.
      createInWindow: async createArgs => {
        const drawn = await forwardToOwner(event.sender, { extensionId: 'cate-agent', workspaceId, panelId: ownerPanelId, method: `cate.codingAgent.${name}`, args: createArgs })
        if (drawn && typeof drawn === 'object' && 'error' in drawn) return { ok: false, error: String((drawn as { error: unknown }).error) }
        return { ok: true, result: drawn }
      },
    })
  })
}

/** True when no window of the app (main or dock) is open: the agent's screen commands act on the workspace itself. */
export function nobodyAtTheApp(): boolean {
  try {
    const win = getActiveMainWindow()
    return (!win || win.isDestroyed()) && listWindows().length === 0
  } catch { return false /* a registry without windows */ }
}

/** The windowless answer to `method`, or undefined when a window is open or it isn't one of these. */
export async function answerWithoutWindow(workspaceId: string, method: string, args: unknown, ctx: CallContext = {}): Promise<CommandAnswer | undefined> {
  if (!(WINDOWLESS_METHODS.has(method) || method.startsWith('cate.browser.')) || !nobodyAtTheApp()) return undefined
  try {
    return await commands.answer(workspaceId, method, args, ctx)
  } catch (error) {
    // A refusal (no identity, no spawn grant, a shell that won't start) keeps its code and words.
    const refusal = error as { code?: unknown; message?: unknown }
    log.warn('[workspace model] %s with no window failed: %O', method, error)
    return { ok: false, code: typeof refusal.code === 'string' ? refusal.code : 'not-done',
      message: typeof refusal.message === 'string' ? refusal.message : String(error) }
  }
}

/** A viewer the agent opened, placed in the workspace's layout because no window of this app
 *  shows the workspace (viewerOpen.ts decides that). */
export const openViewerWithoutWindow: typeof commands.openViewer = (workspaceId, viewer, options) => commands.openViewer(workspaceId, viewer, options)

/** With no window open, read `workspaceId`'s saved panels so the permission gates know them (panelAccess.ts). */
export async function primeWithoutWindow(workspaceId: string): Promise<void> {
  if (!nobodyAtTheApp()) return
  const ws = localWorkspace(workspaceId)
  if (ws) await readLayout(ws.folder).catch(() => null)
}
