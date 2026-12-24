// Test Plan: always-on-server §4.2.2
/**
 * T-I-23.2.10, T-I-23.2.11 — Always-On Server REQ-007 AC1, AC3, AC5.
 *
 * The server app with no window open: the agent's `cooperate` commands go
 * through the real dispatch (cateApiHandlers), the real windowless answers
 * (workspaceModel/windowless.ts) and the real layout store
 * (projectWorkspaceStore) on a temp workspace folder. Only the shell is a
 * fake: a terminal that echoes what it's sent into the real terminal hub.
 *
 *  - T-I-23.2.10: a sub-agent's terminal, a terminal, a panel, a note and a
 *    page all succeed, and are in the saved layout a screen opens next.
 *  - T-I-23.2.11: a command that acts on a screen by nature (show, focus) acts
 *    on the server — the file opens in the workspace — and the answer says
 *    nobody is there to see it.
 *  - T-U-23.2.08 (REQ-007 AC2, Phase A): a panel the agent closes, or a worktree
 *    a coding agent's discard removes, while a screen is joined isn't brought
 *    back by that screen's next save through the server app's save queue; with
 *    the server's window open, a panel the agent opens or closes there (the
 *    command forwarded to that window, which saves its own copy) is kept or
 *    stays closed through that screen's next save too; so is a board, map or
 *    artifact panel the window opens for the agent's `board create`, `map create`
 *    or `artifact open` (main's ask has no reply; the window reports the new panel).
 *  - T-U-23.2.21 (REQ-025 AC3), step 18b: a browser command naming this device's
 *    browser is refused (only the server's runs now); naming the server's, or
 *    none, it reaches the page, which the agent's `browser open` made in the
 *    server app with nobody there (REQ-023 AC4; the app's pages are a stand-in,
 *    fakeServedPages.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'

const h = vi.hoisted(() => ({
  root: '',
  ptys: 0,
  started: [] as Array<Record<string, unknown>>,
  windows: [] as unknown[],
  /** The server's own window, when a test opens one; and the panels it reports. */
  active: undefined as undefined | { id: number },
  panels: [] as unknown[],
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  webContents: { fromId: () => undefined },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  app: { on: vi.fn(), getPath: () => h.root },
  dialog: { showMessageBox: vi.fn() },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
// The server app's browser pages: a stand-in page maker (the real one needs Electron's views).
vi.mock('../browser/hostedBrowsers', async () => {
  const { createServedBrowsers } = await import('../browser/serverBrowser')
  const { fakeServedPages } = await import('../browser/fakeServedPages')
  const pages = fakeServedPages()
  return { hostedBrowsers: createServedBrowsers(pages), hostedPagesMade: pages.pages, isHostedPanel: () => false, closeHostedPagesNotIn: () => {} }
})
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: () => h.active,
  getFocusedWindow: () => undefined,
  getLastFocusedWindow: () => undefined,
  getWindow: (id: number) => h.active?.id === id ? h.active : undefined,
  getWindowType: () => undefined,
  listWindows: () => h.windows,
  focusWindow: vi.fn(),
  broadcastToAll: vi.fn(),
  sendToWindow: (id: number, channel: string, payload: unknown) => { if (h.active?.id === id) (h.active as unknown as { webContents: { send: (c: string, p: unknown) => void } }).webContents.send(channel, payload) },
}))
vi.mock('../windowPanels', () => ({
  subscribeWindowPanelRemoved: vi.fn(() => () => {}),
  getWindowPanels: () => h.panels,
  subscribeWindowPanels: vi.fn(() => () => {}),
  revealWindowPanel: vi.fn(() => false),
  upsertWindowPanel: vi.fn(),
  removeWindowPanel: vi.fn(),
}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: (id: string) => id === 'ws-1' ? { id, name: 'site', color: '', rootPath: h.root } : undefined }))
vi.mock('../settingsFile', () => ({
  getAllSettings: () => ({}),
  getSetting: (key: string) => key.startsWith('cli') || key === 'notificationsEnabled',
}))
vi.mock('./ExtensionManager', () => ({
  extensionManager: { init: vi.fn(), refresh: vi.fn(async () => {}), isKnown: () => true, isEnabled: () => true, getManifest: () => undefined },
}))
vi.mock('./proxyServer', () => ({ getProxyUrlFor: vi.fn() }))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: { onChange: () => () => {} }, reloadWindowPanels: () => {} }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {} }))
const agent = vi.hoisted(() => ({ id: 'agent:ws-1:lead', kind: 'agent', displayName: 'Lead', color: '#fff' }))
vi.mock('../actorStore', () => ({
  actorStore: { actorForSession: () => agent, getActor: (id: string) => id === agent.id ? agent : undefined, listActiveActors: () => [agent], listActors: () => [agent], onActorEnded: () => () => {} },
  ActorStoreError: class extends Error { constructor(public code: string, message: string) { super(message) } },
}))
vi.mock('../actorCapabilityStore', () => ({ actorCapabilityStore: { hasCapability: () => true, requireCapability: () => {} } }))
vi.mock('../panelVisibility', () => ({ wouldSee: () => true, actorWouldSeePanel: () => true, runPanelGates: () => ({ visible: true, claimRejection: null }) }))
vi.mock('../agents/panelClose', () => ({ checkAgentPanelClose: vi.fn(async () => undefined) }))

// The shell: a terminal that echoes what it is sent, into the real hub.
vi.mock('../ipc/terminal', async () => {
  const { terminalHub } = await import('../workspaceModel/terminals')
  const { parseLocator } = await import('../../shared/runtimeLocator')
  return {
    spawnTerminal: async (options: Record<string, unknown>) => {
      h.started.push(options)
      const id = `pty-${++h.ptys}`
      terminalHub.open(id)
      terminalHub.place(id, { folder: parseLocator(String(options.cwd)).path, panelId: String(options.panelId) })
      terminalHub.output(id, '$ ')
      // What the real spawn does for a coding agent's terminal: main records the run.
      const launch = options.codingAgentLaunch as import('../../shared/codingAgentRuns').CodingAgentLaunch | undefined
      if (launch) {
        const { codingAgentRunBook } = await import('../workspaceModel/codingAgentRuns')
        codingAgentRunBook.started({ workspaceId: String(options.workspaceId), panelId: String(options.panelId), ptyId: id, cwd: String(options.cwd), launch, now: Date.now(), output: terminalHub.get(id)?.output.buffer.text() })
      }
      return id
    },
    writeTerminal: (id: string, data: string) => { terminalHub.output(id, data.replace(/\r/g, '\r\n')); return true },
    // No agent is bound to these terminals: nothing for the capabilities to refuse.
    requireTerminalEnd: () => {},
    killTerminal: async (id: string) => {
      terminalHub.exit(id, -1)
      const { codingAgentRunBook } = await import('../workspaceModel/codingAgentRuns')
      codingAgentRunBook.ended(id, -1, Date.now())
    },
  }
})
// The agent CLIs that report their state in the workspace: Claude Code's folder is there.
vi.mock('../ipc/agentHookEvents', () => ({
  inspectAgentHooks: async () => [{ agentId: 'claude-code', displayName: 'Claude Code', folderPresent: true, injected: false }],
}))

import { dispatchCateInvoke, registerExtensionHandlers, type InvokeScope } from './extensionHostHandlers'
import { ipcMain } from 'electron'
import { CATE_HOST_FORWARD_REPLY } from '../../shared/ipc-channels'
import { diffLayouts } from '../../shared/layoutIntents'
import { layoutModel } from '../workspaceModel/appLayoutModel'
import type { LayoutChange } from '../workspaceModel/model'
import type { ProjectWorkspaceFile } from '../../shared/types'
import { loadProjectState } from '../projectWorkspaceStore'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { codingAgentWorktreeRemoved } from '../workspaceModel/windowless'
import { terminalHub } from '../workspaceModel/terminals'
import { listPanels, placePanel, primaryCanvasId, removePanel } from '../workspaceModel/layout'
import { clearModelPanels } from '../workspaceModel/modelPanels'
import { codingAgentRunBook } from '../workspaceModel/codingAgentRuns'
import { makeTestTemp } from '../../test/testTempFolder'

/** A terminal-hosted agent calling `cooperate …`, as the reverse endpoint builds its scope with no window. */
function agentScope(forwarded: string[]): InvokeScope {
  return {
    extensionId: 'cate.terminal', workspaceId: 'ws-1', panelId: 'lead-terminal', caller: 'terminal',
    actorId: agent.id, grantedScopes: ['panel', 'canvas', 'terminal', 'editor', 'browser', 'coding-agent'],
    checkPanelClaim: () => null,
    // What the endpoint does with no window: the active-window forward, which the workspace answers.
    forward: async payload => {
      forwarded.push(payload.method)
      const { forwardToActiveWindow } = await import('./extensionHostHandlers')
      return forwardToActiveWindow(payload)
    },
  }
}

beforeEach(async () => {
  h.root = await fs.realpath(makeTestTemp('served-'))
  h.ptys = 0
  h.started = []
  h.windows = []
  h.active = undefined
  h.panels = []
  terminalHub.clear()
  clearModelPanels()
  codingAgentRunBook.clear()
  await fs.mkdir(path.join(h.root, 'notes'))
  await fs.writeFile(path.join(h.root, 'notes', 'plan.md'), '# Plan\n')
})
afterEach(async () => {
  terminalHub.clear()
  await fs.rm(h.root, { recursive: true, force: true })
})

describe('T-I-23.2.10 the agent\'s commands with no window open', () => {
  it('a sub-agent\'s terminal, a terminal, a panel, a note and a page all succeed and are saved for the next screen', async () => {
    const forwarded: string[] = []
    const scope = agentScope(forwarded)
    // A terminal-hosted sub-agent: its terminal starts as the worker the caller named.
    const worker = await dispatchCateInvoke(scope, 'cate.terminal.spawn', { agentName: 'researcher-1', creatorActorId: agent.id }) as { panelId: string }
    expect(worker.panelId).toStrictEqual(expect.any(String))
    expect(h.started[0]).toMatchObject({ cwd: h.root, workspaceId: 'ws-1', panelId: worker.panelId, callerActorId: agent.id, requestedActorName: 'researcher-1', spawnedAgent: true })
    const term = await dispatchCateInvoke(scope, 'cate.terminal.spawn', { name: 'build' }) as { panelId: string }
    const panel = await dispatchCateInvoke(scope, 'cate.canvas.createPanel', { type: 'terminal' }) as { panelId: string }
    const note = await dispatchCateInvoke(scope, 'cate.editor.openFile', { path: 'notes/plan.md' }) as { panelId: string; created?: boolean }
    expect(note.created).toBe(true)
    const page = await dispatchCateInvoke(scope, 'cate.browser.open', { url: 'https://example.test/', newPanel: true }) as { panelId: string }
    expect(page.panelId).toStrictEqual(expect.any(String))

    // Typing reaches the terminal once; reading gives its output.
    await expect(dispatchCateInvoke(scope, 'cate.terminal.type', { panelId: term.panelId, text: 'echo hi\r' })).resolves.toStrictEqual({ ok: true })
    await expect(dispatchCateInvoke(scope, 'cate.terminal.read', { panelId: term.panelId })).resolves.toMatchObject({ panelId: term.panelId, text: '$ echo hi\n' })

    // The saved layout holds all five, on the canvas, as a screen opening the workspace reads it.
    const saved = (await loadProjectState(h.root))!.workspace
    const listed = listPanels(saved)
    expect(listed.map(p => p.panelId).sort()).toStrictEqual([worker.panelId, term.panelId, panel.panelId, note.panelId, page.panelId].sort())
    expect(listed.find(p => p.panelId === note.panelId)).toMatchObject({ type: 'editor', filePath: 'notes/plan.md', creatorActorId: agent.id })
    expect(listed.find(p => p.panelId === page.panelId)).toMatchObject({ type: 'browser', url: 'https://example.test/' })
    expect(listed.find(p => p.panelId === term.panelId)).toMatchObject({ type: 'terminal', name: 'build', creatorActorId: agent.id })
    const nodes = Object.values(saved.canvases![primaryCanvasId(saved)!].canvasNodes)
    expect(nodes).toHaveLength(5)
    // The panel list is the workspace's, with no window to ask.
    expect((await dispatchCateInvoke(scope, 'cate.panel.list', {}) as Array<{ panelId: string }>).map(p => p.panelId).sort()).toStrictEqual(listed.map(p => p.panelId).sort())
    // Each terminal is kept, running, for the screen that shows it.
    for (const id of [worker.panelId, term.panelId, panel.panelId]) expect(terminalHub.find({ folder: h.root, panelId: id })).not.toBeNull()
  })

  it('closing a panel the agent opened removes it and stops its terminal; an unknown panel is refused', async () => {
    const scope = agentScope([])
    const term = await dispatchCateInvoke(scope, 'cate.terminal.spawn', {}) as { panelId: string }
    const closed = await dispatchCateInvoke(scope, 'cate.panel.close', { panelId: term.panelId })
    expect(closed).toStrictEqual({ ok: true })
    expect(terminalHub.find({ folder: h.root, panelId: term.panelId })).toBeNull()
    expect(listPanels((await loadProjectState(h.root))!.workspace)).toStrictEqual([])
    await expect(dispatchCateInvoke(scope, 'cate.panel.close', { panelId: 'nope' })).resolves.toMatchObject({ ok: false, code: 'no-such-panel' })
  })

  it('a file outside the workspace and a missing file are refused; the agent’s page runs in the server app with nobody there', async () => {
    const scope = agentScope([])
    await expect(dispatchCateInvoke(scope, 'cate.editor.openFile', { path: '../outside.md' })).resolves.toMatchObject({ error: expect.any(String) })
    await expect(dispatchCateInvoke(scope, 'cate.editor.openFile', { path: 'notes/missing.md' })).resolves.toMatchObject({ error: 'file-not-found' })
    const page = await dispatchCateInvoke(scope, 'cate.browser.open', { url: 'https://example.test/', newPanel: true }) as { panelId: string }
    // The page runs in the server app from the start (REQ-023 AC4): a page command reaches it (step 18b).
    const { hostedBrowsers, hostedPagesMade } = await import('../browser/hostedBrowsers') as unknown as { hostedBrowsers: import('../browser/serverBrowser').ServedBrowsers; hostedPagesMade: Array<{ request: { url: string; jar: string } }> }
    expect(hostedBrowsers.pageOf(h.root, page.panelId)).not.toBeNull()
    expect(hostedPagesMade.at(-1)!.request).toMatchObject({ url: 'https://example.test/', jar: 'research' })
    await expect(dispatchCateInvoke(scope, 'cate.browser.current', { panelId: page.panelId })).resolves.toMatchObject({ panelId: page.panelId, url: 'https://example.test/' })
    // REQ-025 AC3: the command carries which browser it means; this device's isn't there yet.
    await expect(dispatchCateInvoke(scope, 'cate.browser.current', { panelId: page.panelId, browser: 'device' })).resolves.toMatchObject({ ok: false, code: 'browser-not-available' })
    await expect(dispatchCateInvoke(scope, 'cate.browser.current', { panelId: page.panelId, browser: 'server' })).resolves.toMatchObject({ panelId: page.panelId, url: 'https://example.test/' })
    // Closing the agent's page closes it in the server app (no orphan pages).
    await expect(dispatchCateInvoke(scope, 'cate.panel.close', { panelId: page.panelId })).resolves.toStrictEqual({ ok: true })
    expect(hostedBrowsers.pageOf(h.root, page.panelId)).toBeNull()
    expect(listPanels((await loadProjectState(h.root))!.workspace)).toStrictEqual([])
  })

  it('a coding agent starts, is listed, waited on and stopped with no window; its panel is saved for the next screen', async () => {
    const scope = agentScope([])
    const created = await dispatchCateInvoke(scope, 'cate.codingAgent.create', { prompt: 'Fix the flaky test' }) as { id: string; panelId: string; status: string; agentId: string }
    expect(created).toMatchObject({ agentId: 'claude-code', status: 'working', title: 'Fix the flaky test' })
    expect(h.started.at(-1)).toMatchObject({ cwd: h.root, workspaceId: 'ws-1', panelId: created.panelId, callerActorId: agent.id,
      codingAgentLaunch: expect.objectContaining({ runId: created.id, agentId: 'claude-code', prompt: 'Fix the flaky test', ownerPanelId: 'lead-terminal' }) })
    expect(listPanels((await loadProjectState(h.root))!.workspace).find(p => p.panelId === created.panelId)).toMatchObject({ type: 'terminal', title: 'Fix the flaky test', creatorActorId: agent.id })
    await expect(dispatchCateInvoke(scope, 'cate.codingAgent.list', {})).resolves.toMatchObject([{ id: created.id, status: 'working' }])
    await expect(dispatchCateInvoke(scope, 'cate.codingAgent.inspect', { runId: created.id })).resolves.toMatchObject({ id: created.id, recentOutput: '$ ' })
    const waiting = dispatchCateInvoke(scope, 'cate.codingAgent.wait', { runIds: [created.id], timeoutSeconds: 30 })
    // The worker's actor: the gate checks the caller may end it.
    await expect(dispatchCateInvoke(scope, 'cate.codingAgent.stop', { runId: created.id })).resolves.toMatchObject({ id: created.id, status: 'stopped' })
    await expect(waiting).resolves.toMatchObject({ timedOut: false, changedRunIds: [created.id], runs: [{ status: 'stopped' }] })
    expect(terminalHub.find({ folder: h.root, panelId: created.panelId })).toBeNull()
    // Failure cases through the dispatch: an unknown run, and no task.
    await expect(dispatchCateInvoke(scope, 'cate.codingAgent.inspect', { runId: 'nope' })).resolves.toStrictEqual({ error: 'coding-agent-not-found', method: 'cate.codingAgent.inspect' })
    await expect(dispatchCateInvoke(scope, 'cate.codingAgent.create', {})).resolves.toStrictEqual({ error: 'prompt-required', method: 'cate.codingAgent.create' })
  })

  it('a coding agent a window started is still listed and stoppable after every window closes', async () => {
    h.windows = [{ id: 1 }]
    // The window's terminal started through the real spawn, which recorded the run in main.
    codingAgentRunBook.started({ workspaceId: 'ws-1', panelId: 'win-term', ptyId: 'pty-win', cwd: h.root, now: 1,
      launch: { runId: 'r-win', agentId: 'codex', prompt: 'From the window', ownerPanelId: 'lead-terminal' } })
    h.windows = []
    const scope = agentScope([])
    await expect(dispatchCateInvoke(scope, 'cate.codingAgent.list', {})).resolves.toMatchObject([{ id: 'r-win', panelId: 'win-term', status: 'working' }])
    await expect(dispatchCateInvoke(scope, 'cate.codingAgent.stop', { runId: 'r-win' })).resolves.toMatchObject({ id: 'r-win', status: 'stopped' })
  })

  it('with a window open the workspace doesn\'t answer: the window does, as before', async () => {
    h.windows = [{ id: 1 }]
    const forwarded: string[] = []
    const result = await dispatchCateInvoke(agentScope(forwarded), 'cate.editor.openFile', { path: 'notes/plan.md' })
    // No main window to forward to, but a window is open: no layout change behind its back.
    expect(result).toMatchObject({ error: 'no-host-window' })
    await expect(loadProjectState(h.root)).resolves.toBeNull()
  })
})

/** The layout as a screen last knew it, and the changes the model sent it since. */
function followLayout(): { changes: LayoutChange[]; stop: () => void } {
  const changes: LayoutChange[] = []
  const stop = layoutModel.subscribe(change => changes.push(change))
  return { changes, stop }
}

describe('T-U-23.2.08 what main removes while a screen is joined stays removed', () => {
  it('a panel the agent closes with no window goes out to the screen live, and the screen\'s next change doesn\'t bring it back; the screen\'s own close sticks', async () => {
    const scope = agentScope([])
    const first = await dispatchCateInvoke(scope, 'cate.terminal.spawn', {}) as { panelId: string }
    const second = await dispatchCateInvoke(scope, 'cate.terminal.spawn', {}) as { panelId: string }
    // A screen joins and loads the layout with both panels.
    const shown = (await loadProjectState(h.root))!.workspace
    const screen = followLayout()
    // The agent closes one on the server: the screen is told at once.
    await expect(dispatchCateInvoke(scope, 'cate.panel.close', { panelId: first.panelId })).resolves.toStrictEqual({ ok: true })
    expect(screen.changes.flatMap(change => change.intents).filter(intent => intent.op === 'panel.remove')).toStrictEqual([{ op: 'panel.remove', panelId: first.panelId }])
    // The screen, before it showed the close, moves the other panel: only the move goes.
    const moved = structuredClone(shown)
    const canvas = moved.canvases![primaryCanvasId(moved)!]
    const nodeId = Object.keys(canvas.canvasNodes).find(id => JSON.stringify(canvas.canvasNodes[id].dockLayout).includes(second.panelId))!
    canvas.canvasNodes[nodeId].origin = { x: 999, y: 9 }
    await layoutModel.apply(h.root, diffLayouts(shown, moved), 'screen:1:v')
    const saved = (await loadProjectState(h.root))!.workspace
    expect(listPanels(saved).map(p => p.panelId)).toStrictEqual([second.panelId])
    expect(saved.canvases![primaryCanvasId(saved)!].canvasNodes[nodeId].origin).toStrictEqual({ x: 999, y: 9 })
    // The screen closes the other itself: that sticks.
    await layoutModel.apply(h.root, diffLayouts(moved, removePanel(moved, second.panelId)), 'screen:1:v')
    expect(listPanels((await loadProjectState(h.root))!.workspace)).toStrictEqual([])
    screen.stop()
  })

  it('a worktree a coding agent\'s discard removes with no window is dropped from the saved session (a joined screen never writes it)', async () => {
    const sessionFile = path.join(h.root, PROJECT_DIR, 'session.json')
    const kept = { id: 'wt-kept', path: path.join(h.root, 'wt-kept'), color: '#10b981' }
    const gone = { id: 'wt-run', path: path.join(h.root, 'wt-run'), color: '#f59e0b' }
    await fs.mkdir(path.dirname(sessionFile), { recursive: true })
    await fs.writeFile(sessionFile, JSON.stringify({ version: 1, workspaceId: 'ws-1', panels: {}, worktrees: [kept, gone] }))
    await codingAgentWorktreeRemoved('ws-1', gone)
    expect((JSON.parse(await fs.readFile(sessionFile, 'utf-8')) as { worktrees: Array<{ id: string }> }).worktrees.map(w => w.id)).toStrictEqual(['wt-kept'])
  })
})

/**
 * The server app's own window, as the agent's forwarded commands reach it: its
 * renderer opens or closes the panel in its copy of the layout and sends the
 * change to the model as intents (as liveLayout.ts's flush does), then answers
 * through the real forward reply.
 */
async function openServerWindow(): Promise<{ panelsOpened: string[]; refuseClose: Set<string> }> {
  const handler = (channel: string) => vi.mocked(ipcMain.on).mock.calls.find(call => call[0] === channel)?.[1] as ((event: unknown, payload: unknown) => void) | undefined
  if (!handler(CATE_HOST_FORWARD_REPLY)) registerExtensionHandlers()
  const reply = handler(CATE_HOST_FORWARD_REPLY)!
  let layout = (await loadProjectState(h.root))!.workspace as ProjectWorkspaceFile
  const panelsOpened: string[] = []
  // Panels whose close the window refuses (a person said no to unsaved work).
  const refuseClose = new Set<string>()
  const change = async (next: ProjectWorkspaceFile) => {
    await layoutModel.apply(h.root, diffLayouts(layout, next), 'window:server')
    layout = next
  }
  const answer = async (request: { method: string; args: { panelId?: string } }): Promise<unknown> => {
    if (request.method === 'cate.canvas.createPanel') {
      const panelId = `win-${panelsOpened.length + 1}`
      panelsOpened.push(panelId)
      await change(placePanel(layout, { panelId, type: 'terminal', title: 'Terminal', creatorActorId: agent.id }, { name: 'site', canvasTitle: 'Canvas' }, () => `node-${panelId}`))
      return { panelId }
    }
    if (request.method === 'cate.panel.close') {
      if (refuseClose.has(request.args.panelId!)) return { ok: false, closed: false }
      await change(removePanel(layout, request.args.panelId!))
      return { ok: true }
    }
    return { error: 'unsupported' }
  }
  const win = { id: 1, isDestroyed: () => false, isFocused: () => true, webContents: { id: 1, isDestroyed: () => false,
    send: (_channel: string, request: { requestId: string; method: string; args: { panelId?: string } }) => {
      void answer(request).then(result => reply({}, { requestId: request.requestId, ok: true, result }))
    } } }
  h.active = win
  h.windows = [win]
  // The panels the window reports, as main's window-panel list holds them.
  h.panels = listPanels(layout).map(panel => ({ panelId: panel.panelId, type: panel.type, title: panel.title, workspaceId: 'ws-1', ownerWindowId: 1, focused: false, creatorActorId: agent.id }))
  return { panelsOpened, refuseClose }
}

describe('T-U-23.2.08 the agent\'s panel changes a server window makes while a screen is joined', () => {
  it('a panel the agent opens in the server window reaches the joined screen live, and the screen\'s stale change doesn\'t drop it', async () => {
    const scope = agentScope([])
    const first = await dispatchCateInvoke(scope, 'cate.terminal.spawn', {}) as { panelId: string }
    // A screen joins and loads the layout; then the server's window opens on the folder.
    const shown = (await loadProjectState(h.root))!.workspace
    const screen = followLayout()
    const server = await openServerWindow()
    // The agent's `panel create` is forwarded to the window, which adds it and sends the change.
    const created = await dispatchCateInvoke(scope, 'cate.canvas.createPanel', { type: 'terminal' }) as { panelId: string }
    expect(created.panelId).toBe(server.panelsOpened[0])
    expect(screen.changes.flatMap(change => change.intents)).toContainEqual(expect.objectContaining({ op: 'panel.put', panelId: created.panelId }))
    // The screen renames its own panel from its stale copy: the new panel stays.
    const renamed = structuredClone(shown)
    renamed.panels![first.panelId].title = 'Build'
    await layoutModel.apply(h.root, diffLayouts(shown, renamed), 'screen:1:v')
    const saved = (await loadProjectState(h.root))!.workspace
    expect(listPanels(saved).map(p => p.panelId).sort()).toStrictEqual([first.panelId, created.panelId].sort())
    expect(saved.panels![first.panelId].title).toBe('Build')
    screen.stop()
  })

  it('a panel the agent closes in the server window stays closed through the joined screen\'s change; a close the window refuses changes nothing', async () => {
    const scope = agentScope([])
    const first = await dispatchCateInvoke(scope, 'cate.terminal.spawn', {}) as { panelId: string }
    const second = await dispatchCateInvoke(scope, 'cate.terminal.spawn', {}) as { panelId: string }
    const shown = (await loadProjectState(h.root))!.workspace
    const server = await openServerWindow()
    await expect(dispatchCateInvoke(scope, 'cate.panel.close', { panelId: first.panelId })).resolves.toStrictEqual({ ok: true })
    // The screen's change made on its stale copy (a rename of the other panel).
    const renamed = structuredClone(shown)
    renamed.panels![second.panelId].title = 'Kept'
    await layoutModel.apply(h.root, diffLayouts(shown, renamed), 'screen:1:v')
    const saved = (await loadProjectState(h.root))!.workspace
    expect(listPanels(saved).map(p => p.panelId)).toStrictEqual([second.panelId])
    expect(Object.values(saved.canvases![primaryCanvasId(saved)!].canvasNodes)).toHaveLength(1)
    server.refuseClose.add(second.panelId)
    await expect(dispatchCateInvoke(scope, 'cate.panel.close', { panelId: second.panelId })).resolves.toStrictEqual({ ok: false, closed: false })
    expect(listPanels((await loadProjectState(h.root))!.workspace).map(p => p.panelId)).toStrictEqual([second.panelId])
  })
})

describe('T-I-23.2.11 a command that acts on a screen, with nobody there', () => {
  it('show opens the file on the server and says nobody is there to see it', async () => {
    const scope = agentScope([])
    const shown = await dispatchCateInvoke(scope, 'cate.show', { kind: 'file', id: 'notes/plan.md' }) as { ok: boolean; panelId: string; panelShown: boolean; note: string }
    expect(shown).toMatchObject({ ok: true, panelShown: false, targetShown: false })
    expect(shown.note).toMatch(/Nobody has .+ open on a screen right now/)
    expect(listPanels((await loadProjectState(h.root))!.workspace).map(p => p.panelId)).toStrictEqual([shown.panelId])
    // Showing the panel itself says the same.
    await expect(dispatchCateInvoke(scope, 'cate.show', { kind: 'panel', id: shown.panelId })).resolves.toMatchObject({ ok: true, panelShown: false, note: shown.note })
  })

  it('showing a panel the workspace doesn\'t have is refused', async () => {
    await expect(dispatchCateInvoke(agentScope([]), 'cate.show', { kind: 'panel', id: 'nope' })).resolves.toMatchObject({ ok: false, code: 'no-such-panel' })
  })
})
