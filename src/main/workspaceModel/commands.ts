// =============================================================================
// The agent's screen commands, answered by the server app with no window
// (Always-On Server REQ-007 AC1, AC3, AC5; Spec §7.3, Phase A form).
//
// When no window of the server app is open, a `cooperate` command that would
// have gone to a window (open a terminal, a panel, a page, a file; list,
// rename or close panels; type into or read a terminal; show something) acts
// on the workspace itself: terminals start in main and are kept by the
// terminal hub; panels are placed in the saved layout, which every screen
// shows when it next opens the workspace. With a window open the window
// answers as before, and saves what it shows.
//
// Everything this needs from the app comes in through `WindowlessDeps`, so
// the commands are tested with no Electron and no renderer.
// =============================================================================

import path from 'node:path'
import type { ProjectWorkspaceFile } from '../../shared/types'
import type { CodingAgentLaunch } from '../../shared/codingAgentRuns'
import { mediaKindForPath } from '../../shared/media/mediaTypes'
import { ACCEPTED_KEY_FORMS, sequenceForKey } from '../../shared/terminalKeys'
import { listPanels, placePanel, removePanel, retitlePanel, viewerPanelId, type NewPanel, type Viewer } from './layout'

/** A command's answer, in the shapes a window's answer has: a result, or `{ error }`. */
export type CommandAnswer = unknown

export interface WindowlessText {
  canvasTitle: string
  terminalTitle: string
  browserTitle: string
  untitledTitle: string
  /** A viewer's title until it shows its artifact's, board's or map's own name. */
  artifactTitle: string
  boardTitle: string
  mapTitle: string
  /** Said with a show or focus that nobody can see (REQ-007 AC5). */
  nobodyThere: string
  /** Said when a page is asked about that no screen has loaded yet. */
  pageNotLoaded: string
  /** A close refused because screens (`screens`, their names) have unsaved edits in the panel. */
  unsavedElsewhere(screens: string[]): string
  pathRequired: string
  pathOutside: string
  pathIsDirectory: string
  panelIdRequired: string
  titleRequired: string
  renameArgs: string
  panelMissing: string
  unknownPanel: string
  /** A sub-agent's chat with no name of its own. */
  workerTitle: string
  creatorRequired: string
}

/** A sub-agent's chat, kept in the workspace's chat list like one a window makes. */
export interface WorkerChat {
  id: string
  title: string
  hostPanelId?: string
  model?: { provider: string; model: string }
  workerIdentity?: { actorId: string; displayName: string; parentActorId?: string }
  sessionFile?: string
}

export interface StartTerminal {
  workspaceId: string
  panelId: string
  /** The workspace folder's locator: the shell starts there. */
  cwd: string
  callerActorId?: string
  requestedActorName?: string
  /** A coding agent's run: its CLI is started with this task instead of a shell. */
  codingAgentLaunch?: CodingAgentLaunch
}

export interface WindowlessDeps {
  /** The workspace's folder: `locator` for starting terminals, `folder` on this computer. Null when unknown or not on this computer. */
  workspace(workspaceId: string): { locator: string; folder: string; name: string } | null
  readLayout(folder: string): Promise<ProjectWorkspaceFile | null>
  /** Change the saved layout, one writer at a time; `change` returns null to leave it. */
  updateLayout(folder: string, change: (current: ProjectWorkspaceFile | null) => ProjectWorkspaceFile | null): Promise<ProjectWorkspaceFile | null>
  startTerminal(options: StartTerminal): Promise<string>
  /** The running terminal of a panel, by folder and panel id. */
  findTerminal(folder: string, panelId: string): { id: string; text(): string } | null
  /** False when nothing reaches the terminal's shell. */
  writeTerminal(id: string, data: string): boolean
  stopTerminal(id: string, callerActorId?: string): void
  /** Whether `file` (absolute) is a file, a folder, or missing. */
  fileKind(file: string): Promise<'file' | 'directory' | null>
  /** Add a sub-agent's chat to the workspace's chat list (`locator` is the workspace folder's). */
  addWorkerChat(locator: string, chat: WorkerChat): Promise<void>
  /** Change a sub-agent's chat in that list; false when it isn't there. */
  patchWorkerChat(locator: string, id: string, patch: Partial<WorkerChat>): Promise<boolean>
  newId(): string
  text: WindowlessText
  /** The panel's page, run in this app (Always-On Server REQ-023 AC4): made here,
   *  at `url`, if it isn't yet. None: a page command is `page-not-loaded`. */
  hostedPage?(folder: string, panel: { panelId: string; url: string; jar: string }): Promise<HostedPage>
  /** The panel's page closes (its panel left the workspace). */
  closeHostedPage?(folder: string, panelId: string): void | Promise<void>
  /** The screens (their names) with unsaved edits in the panel (Always-On Server Fixes REQ-017,
   *  GAP-039). None: nobody is known to have any. */
  unsavedOnScreens?(folder: string, panelId: string): string[]
}

/** A page run in this app, as the agent's browser commands reach it with no window. */
export interface HostedPage {
  state(): { url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean }
  /** Goes to `url` and answers once it has loaded (the page's address then). */
  navigate(url: string): Promise<string>
  reload(): void
  back(): Promise<string>
  forward(): Promise<string>
  /** One of the agent's page commands (snapshot, click, fill, …), as a window's page answers it. */
  agent(method: string, args: Record<string, unknown>): Promise<{ result?: unknown; error?: string }>
}

export interface CallContext {
  /** The calling agent, recorded as the creator of what it opens. */
  actorId?: string
}

/** The jar an agent's page opens in (as a window's agent-opened panel, REQ-027 of phase 22). */
const AGENT_JAR = 'research'

/** A chat's session id is its chat id after this (renderer directChatSession.ts directAgentKey). */
const DIRECT_PREFIX = 'cate-direct:'

/** How much of a terminal's kept output `terminal.read` gives back. */
const READ_LINES = 200

// CSI/OSC/other escape sequences, so a read gives the words the screen showed.
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

export function plainText(output: string): string {
  const text = output.replace(ESCAPES, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = text.split('\n')
  return lines.slice(-READ_LINES).join('\n')
}

const DOCUMENT_EXTENSIONS = new Set(['.pdf', '.docx', '.jpg', '.jpeg', '.png', '.gif', '.svg', '.webp', '.bmp', '.ico', '.tiff', '.tif'])

function opensAsDocument(file: string): boolean {
  return DOCUMENT_EXTENSIONS.has(path.extname(file).toLowerCase()) || mediaKindForPath(file) !== null
}

function argsOf(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' ? args as Record<string, unknown> : {}
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** The methods answered here. Anything else keeps its window answer (`no-host-window`). */
export const WINDOWLESS_METHODS = new Set([
  'cate.terminal.spawn', 'cate.terminal.read', 'cate.terminal.type', 'cate.terminal.press',
  'cate.canvas.createPanel', 'cate.editor.openFile', 'cate.browser.open',
  'cate.panel.list', 'cate.panel.focus', 'cate.panel.close', 'cate.panel.setTitle', 'cate.panel.rename',
  'cate.team.createWorkerPanel', 'cate.team.updateWorkerIdentity', 'cate.show',
])

export function createWindowlessCommands(deps: WindowlessDeps) {
  const { text } = deps

  /** A file inside the workspace folder, else null. */
  function inside(folder: string, file: string): string | null {
    const absolute = path.resolve(folder, file)
    const relative = path.relative(folder, absolute)
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null
    return absolute
  }

  async function place(folder: string, name: string, panel: NewPanel, originPanelId?: string): Promise<void> {
    await deps.updateLayout(folder, current => placePanel(current, panel, { name, canvasTitle: text.canvasTitle }, deps.newId, originPanelId))
  }

  async function findPanel(folder: string, id: string) {
    const panels = listPanels(await deps.readLayout(folder))
    return panels.find(panel => panel.panelId === id) ?? (() => {
      const named = panels.filter(panel => panel.name === id)
      return named.length === 1 ? named[0] : undefined
    })()
  }

  async function startTerminal(workspaceId: string, ws: { locator: string; folder: string; name: string }, args: Record<string, unknown>, ctx: CallContext): Promise<CommandAnswer> {
    const panelId = deps.newId()
    const creatorActorId = str(args.creatorActorId) ?? ctx.actorId
    const requestedActorName = str(args.agentName)
    // The shell first: a layout naming a terminal that never started would show a dead panel.
    const ptyId = await deps.startTerminal({ workspaceId, panelId, cwd: ws.locator, callerActorId: creatorActorId, requestedActorName })
    try {
      await place(ws.folder, ws.name, { panelId, type: 'terminal', title: requestedActorName ?? text.terminalTitle,
        ...(str(args.name) ? { name: str(args.name) } : {}), ...(creatorActorId ? { creatorActorId } : {}) }, str(args.placementGroupId))
    } catch (error) {
      deps.stopTerminal(ptyId)
      throw error
    }
    return { panelId }
  }

  async function openFile(ws: { folder: string; name: string }, args: Record<string, unknown>, ctx: CallContext): Promise<CommandAnswer> {
    const requested = str(args.path) ?? str(args.filePath)
    if (!requested) return { error: text.pathRequired }
    const file = inside(ws.folder, requested)
    if (!file) return { error: text.pathOutside }
    const kind = await deps.fileKind(file)
    if (kind === null) return { error: 'file-not-found' }
    if (kind === 'directory') return { error: text.pathIsDirectory }
    const relative = path.relative(ws.folder, file).split(path.sep).join('/')
    const type = opensAsDocument(file) ? 'document' : 'editor'
    const existing = listPanels(await deps.readLayout(ws.folder)).find(panel => panel.filePath === relative && (panel.type === 'editor' || panel.type === 'document'))
    if (existing) return { panelId: existing.panelId, filePath: file, type: existing.type }
    const panelId = deps.newId()
    const creatorActorId = str(args.creatorActorId) ?? ctx.actorId
    await place(ws.folder, ws.name, { panelId, type, title: path.basename(file), filePath: relative, ...(creatorActorId ? { creatorActorId } : {}) }, str(args.placementGroupId))
    return { panelId, filePath: file, type, created: true }
  }

  async function openPage(ws: { folder: string; name: string }, args: Record<string, unknown>, ctx: CallContext): Promise<CommandAnswer> {
    const url = typeof args.url === 'string' ? args.url : ''
    const target = str(args.panelId)
    if (target) {
      // A page already placed: it shows the new address when a screen loads it.
      let found = false
      await deps.updateLayout(ws.folder, current => {
        const ref = current?.panels?.[target]
        if (!current || !ref || ref.type !== 'browser') return null
        found = true
        const next = structuredClone(current)
        const panel = next.panels![target]
        const tabId = panel.activeTabId ?? panel.tabs?.[0]?.id ?? `${target}-tab`
        panel.tabs = [...(panel.tabs ?? []).filter(tab => tab.id !== tabId), { id: tabId, url, title: '' }]
        panel.activeTabId = tabId
        return next
      })
      if (!found) return { error: 'browser-not-found' }
      return { panelId: target, url: await loadHosted(ws.folder, target, url) }
    }
    const panelId = deps.newId()
    const creatorActorId = str(args.creatorActorId) ?? ctx.actorId
    await place(ws.folder, ws.name, { panelId, type: 'browser', title: url || text.browserTitle, url,
      ...(str(args.name) ? { name: str(args.name) } : {}), ...(creatorActorId ? { creatorActorId } : {}) }, str(args.placementGroupId))
    return { panelId, url: await loadHosted(ws.folder, panelId, url) }
  }

  /** The agent's page runs here from the start, so its commands work with nobody
   *  there and a screen joining later shows the same page (REQ-023 AC4). */
  async function loadHosted(folder: string, panelId: string, url: string): Promise<string> {
    if (!deps.hostedPage || !url) return url
    const page = await deps.hostedPage(folder, { panelId, url, jar: AGENT_JAR })
    return page.state().url === url && !page.state().loading ? url : page.navigate(url)
  }

  /** A page command with no window (REQ-023 AC4): on the panel's hosted page. */
  async function runPageCommand(folder: string, panel: { panelId: string; url?: string; browserJar?: string }, name: string, args: Record<string, unknown>): Promise<CommandAnswer> {
    const page = await deps.hostedPage!(folder, { panelId: panel.panelId, url: panel.url ?? 'about:blank', jar: panel.browserJar ?? AGENT_JAR })
    switch (name) {
      case 'current': return { panelId: panel.panelId, ...page.state() }
      case 'reload': page.reload(); return { ok: true }
      case 'back':
      case 'forward': {
        if (!(name === 'back' ? page.state().canGoBack : page.state().canGoForward)) return { error: 'no-history' }
        return { url: await (name === 'back' ? page.back() : page.forward()) }
      }
      default: {
        const { panelId: _routing, browser: _browser, ...engineArgs } = args
        const answer = await page.agent(name, engineArgs)
        if (answer.error) return { error: answer.error }
        return answer.result === undefined ? { ok: true } : answer.result
      }
    }
  }

  async function createPanel(workspaceId: string, ws: { locator: string; folder: string; name: string }, args: Record<string, unknown>, ctx: CallContext): Promise<CommandAnswer> {
    switch (args.type) {
      case 'terminal': return startTerminal(workspaceId, ws, args, ctx)
      case 'browser': return openPage(ws, { ...args, panelId: undefined }, ctx)
      case 'editor': {
        if (args.filePath === undefined) {
          const panelId = deps.newId()
          const creatorActorId = str(args.creatorActorId) ?? ctx.actorId
          await place(ws.folder, ws.name, { panelId, type: 'editor', title: text.untitledTitle, ...(creatorActorId ? { creatorActorId } : {}) }, str(args.placementGroupId))
          return { panelId }
        }
        const opened = await openFile(ws, { ...args, path: args.filePath }, ctx) as { panelId?: string; error?: string }
        return opened.error ? opened : { panelId: opened.panelId }
      }
      default: return { error: text.unknownPanel }
    }
  }

  /**
   * A sub-agent's chat panel (Always-On Server REQ-006, REQ-007): placed in the
   * layout with its chat in the workspace's chat list, so a screen that opens
   * the workspace shows the sub-agent where a window would have put it. The
   * chat itself runs in this app; the caller starts it with the session id.
   */
  async function createWorkerPanel(ws: { locator: string; folder: string; name: string }, args: Record<string, unknown>): Promise<CommandAnswer> {
    const creatorActorId = str(args.creatorActorId)
    if (!creatorActorId) return { error: text.creatorRequired }
    const title = str(args.name) ?? text.workerTitle
    const model = args.model as { provider?: unknown; model?: unknown } | undefined
    const panelId = deps.newId()
    const chatId = deps.newId()
    await place(ws.folder, ws.name, { panelId, type: 'cateAgent', title, creatorActorId })
    try {
      await deps.addWorkerChat(ws.locator, { id: chatId, title, hostPanelId: panelId,
        ...(model && typeof model.provider === 'string' && typeof model.model === 'string' ? { model: { provider: model.provider, model: model.model } } : {}) })
    } catch (error) {
      await deps.updateLayout(ws.folder, current => current ? removePanel(current, panelId) : null)
      throw error
    }
    return { panelId, sessionId: `${DIRECT_PREFIX}${chatId}` }
  }

  async function terminalIo(ws: { folder: string }, name: string, args: Record<string, unknown>): Promise<CommandAnswer> {
    const panelId = str(args.panelId)
    if (!panelId) return { error: 'terminal-not-found' }
    const panel = await findPanel(ws.folder, panelId)
    if (!panel || panel.type !== 'terminal') return { error: 'terminal-not-found' }
    const running = deps.findTerminal(ws.folder, panel.panelId)
    if (name === 'read') {
      // A terminal no screen has started yet has said nothing.
      return { panelId: panel.panelId, foregroundApp: null, alt: false, text: running ? plainText(running.text()) : '' }
    }
    if (!running) return { error: 'terminal-not-ready' }
    let data: string
    if (name === 'type') {
      if (typeof args.text !== 'string' || args.text === '') return { error: 'text-required' }
      data = args.text
    } else {
      const sequence = typeof args.key === 'string' ? sequenceForKey(args.key) : null
      if (sequence === null) return { error: 'unsupported-key', accepted: ACCEPTED_KEY_FORMS }
      data = sequence
    }
    // Never a false success: a shell nothing here reaches is not ready (GAP-017).
    if (!deps.writeTerminal(running.id, data)) return { error: 'terminal-not-ready' }
    return { ok: true }
  }

  async function closePanel(ws: { folder: string }, args: Record<string, unknown>, ctx: CallContext): Promise<CommandAnswer> {
    const target = str(args.panelId)
    if (!target) return { error: text.panelIdRequired }
    const panel = await findPanel(ws.folder, target)
    if (!panel) return { error: 'panel-not-in-window' }
    // With nobody at this app, no one can be asked: a screen's unsaved edits in it keep it open.
    const holding = deps.unsavedOnScreens?.(ws.folder, panel.panelId) ?? []
    if (holding.length > 0) return { ok: false, error: 'unsaved-elsewhere', code: 'unsaved-elsewhere', message: text.unsavedElsewhere(holding), panelId: panel.panelId }
    if (panel.type === 'terminal') {
      const running = deps.findTerminal(ws.folder, panel.panelId)
      if (running) deps.stopTerminal(running.id, ctx.actorId)
    }
    await deps.updateLayout(ws.folder, current => current ? removePanel(current, panel.panelId) : null)
    // Its page goes too, whatever the layout's listeners do (no orphan pages).
    if (panel.type === 'browser') await deps.closeHostedPage?.(ws.folder, panel.panelId)
    return { ok: true }
  }

  async function retitle(ws: { folder: string }, panelId: string | undefined, change: { title?: string; name?: string }): Promise<boolean> {
    if (!panelId) return false
    let changed = false
    await deps.updateLayout(ws.folder, current => {
      const next = current ? retitlePanel(current, panelId, change) : null
      changed = next !== null
      return next
    })
    return changed
  }

  async function show(ws: { folder: string; name: string }, args: Record<string, unknown>, ctx: CallContext): Promise<CommandAnswer | undefined> {
    const kind = args.kind
    const id = str(args.id)
    if (!id) return undefined
    if (kind === 'file') {
      const opened = await openFile(ws, { path: id }, ctx) as { panelId?: string; error?: string }
      if (opened.error) return opened
      return { ok: true, panelId: opened.panelId, panelShown: false, targetShown: false, note: text.nobodyThere }
    }
    if (kind === 'panel' || kind === 'terminal' || kind === 'browser') {
      const panel = await findPanel(ws.folder, id)
      if (!panel) return { ok: false, code: 'no-such-panel', message: text.panelMissing }
      return { ok: true, panelId: panel.panelId, panelShown: false, targetShown: false, target: { kind, id: panel.panelId }, note: text.nobodyThere }
    }
    // Boards, maps, artifacts and extension items keep their own answer (ASSUMPTION-01).
    return undefined
  }

  /**
   * Answer `method` for `workspaceId` with no window. `undefined` when it isn't
   * answered here (another method, or a workspace not on this computer): the
   * caller keeps its usual answer.
   */
  async function answer(workspaceId: string, method: string, rawArgs: unknown, ctx: CallContext = {}): Promise<CommandAnswer | undefined> {
    const pageCommand = method.startsWith('cate.browser.') && method !== 'cate.browser.open'
    if (!WINDOWLESS_METHODS.has(method) && !pageCommand) return undefined
    const ws = deps.workspace(workspaceId)
    if (!ws) return undefined
    const args = argsOf(rawArgs)
    if (pageCommand) {
      const target = str(args.panelId)
      const panel = target ? await findPanel(ws.folder, target) : undefined
      if (panel?.type !== 'browser') return undefined
      // The page runs here with nobody there (REQ-023 AC4); without a page host, there is nothing to drive.
      if (!deps.hostedPage) return { ok: false, code: 'page-not-loaded', message: text.pageNotLoaded }
      return runPageCommand(ws.folder, panel, method.slice('cate.browser.'.length), args)
    }
    switch (method) {
      case 'cate.terminal.spawn': return startTerminal(workspaceId, ws, args, ctx)
      case 'cate.terminal.read': return terminalIo(ws, 'read', args)
      case 'cate.terminal.type': return terminalIo(ws, 'type', args)
      case 'cate.terminal.press': return terminalIo(ws, 'press', args)
      case 'cate.canvas.createPanel': return createPanel(workspaceId, ws, args, ctx)
      case 'cate.editor.openFile': return openFile(ws, args, ctx)
      case 'cate.browser.open': return openPage(ws, args, ctx)
      case 'cate.panel.list': {
        const panels = listPanels(await deps.readLayout(ws.folder))
        return panels.map(panel => ({
          panelId: panel.panelId, type: panel.type, title: panel.title, name: panel.name,
          ...(panel.type === 'terminal' ? { foregroundApp: null } : {}),
          owner: null, creatorActorId: panel.creatorActorId, focused: false,
          ...(panel.filePath ? { filePath: path.join(ws.folder, panel.filePath) } : {}),
          ...(panel.type === 'browser' ? { url: panel.url ?? '' } : {}),
        }))
      }
      case 'cate.panel.focus': {
        const target = str(args.panelId)
        if (!target) return { error: 'bad-args' }
        const panel = await findPanel(ws.folder, target)
        return panel ? { ok: true, panelShown: false, note: text.nobodyThere } : { error: 'panel-not-in-window' }
      }
      case 'cate.panel.close': return closePanel(ws, args, ctx)
      case 'cate.panel.setTitle': {
        const title = str(args.title)
        if (!title) return { error: text.titleRequired }
        return await retitle(ws, str(args.panelId), { title }) ? { ok: true } : { error: 'panel-not-in-window' }
      }
      case 'cate.panel.rename': {
        const name = str(args.name)
        const target = str(args.panelId)
        if (!name || !target) return { ok: false, code: 'bad-args', message: text.renameArgs }
        return await retitle(ws, target, { name }) ? { ok: true, panelId: target, panelName: name } : { ok: false, code: 'no-such-panel', message: text.panelMissing }
      }
      case 'cate.team.updateWorkerIdentity': {
        const displayName = str(args.displayName)
        await retitle(ws, str(args.panelId), displayName ? { title: displayName } : {})
        // A sub-agent's chat keeps who it is and its session file, so a screen reopens it (REQ-035 AC3 of the teams phase).
        const sessionId = str(args.sessionId)
        const actorId = str(args.actorId)
        if (sessionId?.startsWith(DIRECT_PREFIX) && actorId && displayName) {
          await deps.patchWorkerChat(ws.locator, sessionId.slice(DIRECT_PREFIX.length), {
            title: displayName,
            workerIdentity: { actorId, displayName, ...(str(args.parentActorId) ? { parentActorId: str(args.parentActorId) } : {}) },
            ...(str(args.sessionFile) ? { sessionFile: str(args.sessionFile) } : {}),
          })
        }
        return { ok: true }
      }
      case 'cate.show': return show(ws, args, ctx)
      case 'cate.team.createWorkerPanel': return createWorkerPanel(ws, args)
    }
    return undefined
  }

  /**
   * Start a coding agent's run with nobody at a screen (the run itself is kept
   * by codingAgentRuns.ts): its terminal starts in `cwd` with the task, and its
   * panel is placed in the layout, where a window or joining screen shows it.
   */
  async function launchCodingAgent(workspaceId: string, start: { cwd: string; launch: CodingAgentLaunch; creatorActorId?: string }): Promise<{ panelId: string }> {
    const ws = deps.workspace(workspaceId)
    if (!ws) throw Object.assign(new Error('workspace-not-found'), { code: 'workspace-not-found' })
    const panelId = deps.newId()
    const ptyId = await deps.startTerminal({ workspaceId, panelId, cwd: start.cwd, callerActorId: start.creatorActorId, codingAgentLaunch: start.launch })
    try {
      await place(ws.folder, ws.name, { panelId, type: 'terminal', title: start.launch.title ?? text.terminalTitle,
        ...(start.creatorActorId ? { creatorActorId: start.creatorActorId } : {}) })
    } catch (error) {
      deps.stopTerminal(ptyId)
      throw error
    }
    return { panelId }
  }

  /**
   * A viewer the agent opened (`cooperate artifact|board|map|extension open`) with no window of
   * this app showing the workspace: placed in the layout, which every screen showing the
   * workspace shows (REQ-019) and a window opened later shows too. One already in the layout is
   * left as it is. Null when the workspace isn't on this computer.
   */
  async function openViewer(workspaceId: string, viewer: Viewer, options: { title?: string; creatorActorId?: string } = {}): Promise<{ panelId: string; alreadyOpen: boolean } | null> {
    const ws = deps.workspace(workspaceId)
    if (!ws) return null
    const title = options.title ?? (viewer.type === 'artifact' ? text.artifactTitle : viewer.type === 'kanban' ? text.boardTitle : viewer.type === 'map' ? text.mapTitle : text.untitledTitle)
    let panelId = deps.newId()
    let alreadyOpen = false
    await deps.updateLayout(ws.folder, current => {
      const existing = viewerPanelId(current, viewer)
      if (existing) { panelId = existing; alreadyOpen = true; return null }
      return placePanel(current, { panelId, type: viewer.type, title, viewer, ...(options.creatorActorId ? { creatorActorId: options.creatorActorId } : {}) },
        { name: ws.name, canvasTitle: text.canvasTitle }, deps.newId)
    })
    return { panelId, alreadyOpen }
  }

  return { answer, launchCodingAgent, openViewer }
}

export type WindowlessCommands = ReturnType<typeof createWindowlessCommands>
