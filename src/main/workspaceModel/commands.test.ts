// Test Plans: always-on-server §4.2.2, always-on-server-fixes §4.6.7, remote-works-like-local §4.1.3
/**
 * T-U-23.2.08 — Always-On Server REQ-007 AC1, AC3 (Spec §7.3, Phase A form):
 * with no window, the agent's terminal, panel, canvas, browser, show, links and
 * coding-agent commands act on the workspace itself — terminals start in main,
 * panels go into the saved layout — and nothing needs a renderer to answer.
 * The layout helpers (layout.ts) are covered here too: where a panel lands,
 * what closing removes, and what a joining screen's save keeps.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest'
import type { ProjectWorkspaceFile } from '../../shared/types'
import { ACCEPTED_KEY_FORMS } from '../../shared/terminalKeys'
import { createWindowlessCommands, plainText, WINDOWLESS_METHODS, type HostedPage, type StartTerminal, type WindowlessDeps, type WorkerChat } from './commands'
import { createCodingAgentDriver, createCodingAgentRunBook, type CodingAgentDeps } from './codingAgentRuns'
import { emptyLayout, listPanels, placePanel, primaryCanvasId, removePanel } from './layout'

const FOLDER = '/work/site'
const TEXT = {
  canvasTitle: 'Canvas', terminalTitle: 'Terminal', browserTitle: 'Browser', untitledTitle: 'Untitled', artifactTitle: 'Artifact', boardTitle: 'Board', mapTitle: 'Map',
  nobodyThere: 'NOBODY', pageNotLoaded: 'NOT-LOADED', pathRequired: 'PATH', pathOutside: 'OUTSIDE', pathIsDirectory: 'DIR',
  panelIdRequired: 'ID', titleRequired: 'TITLE', renameArgs: 'RENAME', panelMissing: 'MISSING', unknownPanel: 'UNKNOWN',
  workerTitle: 'Worker', creatorRequired: 'CREATOR', unsavedElsewhere: (screens: string[]) => `UNSAVED:${screens.join('+')}`,
}

function setup(options: { failStart?: boolean; failWrite?: boolean; failChat?: boolean; layout?: ProjectWorkspaceFile | null; unreachable?: boolean; onStart?: (start: StartTerminal, ptyId: string) => void; extra?: Partial<WindowlessDeps> } = {}) {
  let n = 0
  const chats: WorkerChat[] = []
  let layout: ProjectWorkspaceFile | null = options.layout ?? null
  const started: StartTerminal[] = []
  const running = new Map<string, { id: string; out: string }>()
  const written: Array<[string, string]> = []
  const stopped: string[] = []
  const files = new Map<string, 'file' | 'directory'>([[`${FOLDER}/notes/plan.md`, 'file'], [`${FOLDER}/notes`, 'directory'], [`${FOLDER}/deck.pdf`, 'file']])
  const deps: WindowlessDeps = {
    workspace: id => id === 'ws-1' ? { locator: FOLDER, folder: FOLDER, name: 'site' } : null,
    readLayout: async () => layout,
    updateLayout: async (_folder, change) => {
      const next = change(layout)
      if (next === null) return layout
      if (options.failWrite) throw new Error('disk full')
      layout = next
      return layout
    },
    startTerminal: async (start) => {
      if (options.failStart) throw new Error('no shell')
      started.push(start)
      const id = `pty-${started.length}`
      running.set(start.panelId, { id, out: '' })
      options.onStart?.(start, id)
      return id
    },
    findTerminal: (_folder, panelId) => {
      const found = running.get(panelId)
      return found ? { id: found.id, text: () => found.out } : null
    },
    writeTerminal: (id, data) => { if (options.unreachable) return false; written.push([id, data]); return true },
    stopTerminal: id => { stopped.push(id); for (const [panelId, t] of running) if (t.id === id) running.delete(panelId) },
    fileKind: async file => files.get(file) ?? null,
    addWorkerChat: async (_locator, chat) => { if (options.failChat) throw new Error('chats unreadable'); chats.push(chat) },
    patchWorkerChat: async (_locator, id, patch) => {
      const index = chats.findIndex(chat => chat.id === id)
      if (index < 0) return false
      chats[index] = { ...chats[index], ...patch }
      return true
    },
    newId: () => `id-${++n}`,
    text: TEXT,
    ...options.extra,
  }
  const commands = createWindowlessCommands(deps)
  return { commands, started, running, written, stopped, chats, get layout() { return layout } }
}

describe('T-U-23.2.08 the agent\'s screen commands act on the workspace with no window', () => {
  let s: ReturnType<typeof setup>
  beforeEach(() => { s = setup() })

  it('terminal.spawn starts the shell in the workspace folder as the calling agent, then places its panel on the canvas', async () => {
    const result = await s.commands.answer('ws-1', 'cate.terminal.spawn', { agentName: 'builder', name: 'build', creatorActorId: 'agent:a1' }) as { panelId: string }
    expect(s.started).toStrictEqual([{ workspaceId: 'ws-1', panelId: result.panelId, cwd: FOLDER, callerActorId: 'agent:a1', requestedActorName: 'builder' }])
    const ws = s.layout!
    expect(ws.panels![result.panelId]).toMatchObject({ type: 'terminal', title: 'builder', name: 'build', creatorActorId: 'agent:a1' })
    const canvas = ws.canvases![primaryCanvasId(ws)!]
    const holding = Object.values(canvas.canvasNodes).filter(node => node.dockLayout.type === 'tabs' && node.dockLayout.panelIds.includes(result.panelId))
    expect(holding).toHaveLength(1)
  })

  it('a terminal that cannot start leaves no panel behind', async () => {
    const failing = setup({ failStart: true })
    await expect(failing.commands.answer('ws-1', 'cate.terminal.spawn', { creatorActorId: 'agent:a1' })).rejects.toThrow('no shell')
    expect(failing.layout).toBeNull()
  })

  it('a layout that cannot be saved stops the terminal it started', async () => {
    const failing = setup({ failWrite: true })
    await expect(failing.commands.answer('ws-1', 'cate.terminal.spawn', { creatorActorId: 'agent:a1' })).rejects.toThrow('disk full')
    expect(failing.stopped).toStrictEqual(['pty-1'])
  })

  it('terminal.read gives the kept output as plain text; type and press write to the shell', async () => {
    const { panelId } = await s.commands.answer('ws-1', 'cate.terminal.spawn', { creatorActorId: 'agent:a1' }) as { panelId: string }
    s.running.get(panelId)!.out = '\x1b[32mready\x1b[0m\r\n$ '
    await expect(s.commands.answer('ws-1', 'cate.terminal.read', { panelId })).resolves.toStrictEqual({ panelId, foregroundApp: null, alt: false, text: 'ready\n$ ' })
    await expect(s.commands.answer('ws-1', 'cate.terminal.type', { panelId, text: 'ls' })).resolves.toStrictEqual({ ok: true })
    await expect(s.commands.answer('ws-1', 'cate.terminal.press', { panelId, key: 'Enter' })).resolves.toStrictEqual({ ok: true })
    expect(s.written).toStrictEqual([['pty-1', 'ls'], ['pty-1', '\r']])
  })

  it('terminal commands on an unknown panel, an unknown key or empty text are refused without writing', async () => {
    await expect(s.commands.answer('ws-1', 'cate.terminal.read', { panelId: 'nope' })).resolves.toStrictEqual({ error: 'terminal-not-found' })
    const { panelId } = await s.commands.answer('ws-1', 'cate.terminal.spawn', { creatorActorId: 'agent:a1' }) as { panelId: string }
    await expect(s.commands.answer('ws-1', 'cate.terminal.press', { panelId, key: 'NotAKey' })).resolves.toStrictEqual({ error: 'unsupported-key', accepted: ACCEPTED_KEY_FORMS })
    await expect(s.commands.answer('ws-1', 'cate.terminal.type', { panelId, text: '' })).resolves.toStrictEqual({ error: 'text-required' })
    s.running.clear()
    await expect(s.commands.answer('ws-1', 'cate.terminal.type', { panelId, text: 'x' })).resolves.toStrictEqual({ error: 'terminal-not-ready' })
    expect(s.written).toStrictEqual([])
  })

  it('typing into a terminal whose shell nothing here reaches answers not ready, never ok (GAP-017)', async () => {
    const unreachable = setup({ unreachable: true })
    const { panelId } = await unreachable.commands.answer('ws-1', 'cate.terminal.spawn', { creatorActorId: 'agent:a1' }) as { panelId: string }
    await expect(unreachable.commands.answer('ws-1', 'cate.terminal.type', { panelId, text: 'ls' })).resolves.toStrictEqual({ error: 'terminal-not-ready' })
    await expect(unreachable.commands.answer('ws-1', 'cate.terminal.press', { panelId, key: 'Enter' })).resolves.toStrictEqual({ error: 'terminal-not-ready' })
  })

  it('canvas.createPanel places terminal, browser and editor panels side by side, each recording its creator', async () => {
    const term = await s.commands.answer('ws-1', 'cate.canvas.createPanel', { type: 'terminal' }, { actorId: 'agent:a1' }) as { panelId: string }
    const page = await s.commands.answer('ws-1', 'cate.canvas.createPanel', { type: 'browser', url: 'https://example.test/' }, { actorId: 'agent:a1' }) as { panelId: string }
    const note = await s.commands.answer('ws-1', 'cate.canvas.createPanel', { type: 'editor', filePath: 'notes/plan.md' }, { actorId: 'agent:a1' }) as { panelId: string }
    const ws = s.layout!
    expect(ws.panels![page.panelId]).toMatchObject({ type: 'browser', browserJar: 'research', tabs: [{ url: 'https://example.test/' }], creatorActorId: 'agent:a1' })
    expect(ws.panels![note.panelId]).toMatchObject({ type: 'editor', filePath: 'notes/plan.md', title: 'plan.md' })
    expect(ws.panels![term.panelId]).toMatchObject({ type: 'terminal', creatorActorId: 'agent:a1' })
    const nodes = Object.values(ws.canvases![primaryCanvasId(ws)!].canvasNodes).sort((a, b) => a.creationIndex - b.creationIndex)
    expect(nodes).toHaveLength(3)
    // No two overlap: each starts right of the one before.
    expect(nodes[1].origin.x).toBeGreaterThanOrEqual(nodes[0].origin.x + nodes[0].size.width)
    expect(nodes[2].origin.x).toBeGreaterThanOrEqual(nodes[1].origin.x + nodes[1].size.width)
    await expect(s.commands.answer('ws-1', 'cate.canvas.createPanel', { type: 'kanban' })).resolves.toStrictEqual({ error: 'UNKNOWN' })
  })

  it('editor.openFile opens a file once (a second open gives the same panel), a PDF as a document; outside, missing and folder paths are refused', async () => {
    const first = await s.commands.answer('ws-1', 'cate.editor.openFile', { path: 'notes/plan.md' }, { actorId: 'agent:a1' })
    expect(first).toMatchObject({ filePath: `${FOLDER}/notes/plan.md`, type: 'editor', created: true })
    const again = await s.commands.answer('ws-1', 'cate.editor.openFile', { path: `${FOLDER}/notes/plan.md` })
    expect(again).toStrictEqual({ panelId: (first as { panelId: string }).panelId, filePath: `${FOLDER}/notes/plan.md`, type: 'editor' })
    await expect(s.commands.answer('ws-1', 'cate.editor.openFile', { path: 'deck.pdf' })).resolves.toMatchObject({ type: 'document' })
    await expect(s.commands.answer('ws-1', 'cate.editor.openFile', { path: '../secrets.txt' })).resolves.toStrictEqual({ error: 'OUTSIDE' })
    await expect(s.commands.answer('ws-1', 'cate.editor.openFile', { path: 'missing.md' })).resolves.toStrictEqual({ error: 'file-not-found' })
    await expect(s.commands.answer('ws-1', 'cate.editor.openFile', { path: 'notes' })).resolves.toStrictEqual({ error: 'DIR' })
    await expect(s.commands.answer('ws-1', 'cate.editor.openFile', {})).resolves.toStrictEqual({ error: 'PATH' })
    expect(listPanels(s.layout)).toHaveLength(2)
  })

  it('browser.open places a page, and with a panel id changes that page\'s address', async () => {
    const { panelId } = await s.commands.answer('ws-1', 'cate.browser.open', { url: 'https://a.test/', name: 'docs' }) as { panelId: string }
    await expect(s.commands.answer('ws-1', 'cate.browser.open', { panelId, url: 'https://b.test/' })).resolves.toStrictEqual({ panelId, url: 'https://b.test/' })
    expect(listPanels(s.layout)).toStrictEqual([expect.objectContaining({ panelId, type: 'browser', name: 'docs', url: 'https://b.test/' })])
    await expect(s.commands.answer('ws-1', 'cate.browser.open', { panelId: 'nope', url: 'https://c.test/' })).resolves.toStrictEqual({ error: 'browser-not-found' })
    // Reading or driving the page waits for a screen to load it; an unknown page keeps the usual answer.
    await expect(s.commands.answer('ws-1', 'cate.browser.snapshot', { panelId })).resolves.toStrictEqual({ ok: false, code: 'page-not-loaded', message: 'NOT-LOADED' })
    await expect(s.commands.answer('ws-1', 'cate.browser.snapshot', { panelId: 'nope' })).resolves.toBeUndefined()
  })

  it('panel.list, rename, setTitle and close act on the saved layout; closing a terminal stops its shell', async () => {
    const { panelId } = await s.commands.answer('ws-1', 'cate.terminal.spawn', { creatorActorId: 'agent:a1' }) as { panelId: string }
    await expect(s.commands.answer('ws-1', 'cate.panel.rename', { panelId, name: 'server' })).resolves.toStrictEqual({ ok: true, panelId, panelName: 'server' })
    await expect(s.commands.answer('ws-1', 'cate.panel.setTitle', { panelId, title: 'Dev server' })).resolves.toStrictEqual({ ok: true })
    await expect(s.commands.answer('ws-1', 'cate.panel.list', {})).resolves.toStrictEqual([
      { panelId, type: 'terminal', title: 'Dev server', name: 'server', foregroundApp: null, owner: null, creatorActorId: 'agent:a1', focused: false },
    ])
    await expect(s.commands.answer('ws-1', 'cate.panel.close', { panelId: 'server' }, { actorId: 'agent:a1' })).resolves.toStrictEqual({ ok: true })
    expect(s.stopped).toStrictEqual(['pty-1'])
    expect(listPanels(s.layout)).toStrictEqual([])
    expect(Object.values(s.layout!.canvases![primaryCanvasId(s.layout!)!].canvasNodes)).toStrictEqual([])
    // Closed on purpose: a load doesn't take the empty canvas for a lost one.
    expect(s.layout!.canvasesEmptied).toBe(true)
  })

  it('panel commands on a panel that isn\'t there are refused', async () => {
    await expect(s.commands.answer('ws-1', 'cate.panel.close', { panelId: 'nope' })).resolves.toStrictEqual({ error: 'panel-not-in-window' })
    await expect(s.commands.answer('ws-1', 'cate.panel.rename', { panelId: 'nope', name: 'x' })).resolves.toStrictEqual({ ok: false, code: 'no-such-panel', message: 'MISSING' })
    await expect(s.commands.answer('ws-1', 'cate.panel.rename', { panelId: 'nope' })).resolves.toStrictEqual({ ok: false, code: 'bad-args', message: 'RENAME' })
    await expect(s.commands.answer('ws-1', 'cate.panel.setTitle', { panelId: 'nope', title: 'x' })).resolves.toStrictEqual({ error: 'panel-not-in-window' })
    await expect(s.commands.answer('ws-1', 'cate.panel.focus', { panelId: 'nope' })).resolves.toStrictEqual({ error: 'panel-not-in-window' })
  })

  it('show and focus succeed, open what was asked for, and say nobody is there to see it (REQ-007 AC5)', async () => {
    const shown = await s.commands.answer('ws-1', 'cate.show', { kind: 'file', id: 'notes/plan.md' }, { actorId: 'agent:a1' }) as { panelId: string }
    expect(shown).toMatchObject({ ok: true, panelShown: false, targetShown: false, note: 'NOBODY' })
    expect(listPanels(s.layout).map(panel => panel.panelId)).toStrictEqual([shown.panelId])
    await expect(s.commands.answer('ws-1', 'cate.show', { kind: 'panel', id: shown.panelId })).resolves.toMatchObject({ ok: true, panelShown: false, note: 'NOBODY' })
    await expect(s.commands.answer('ws-1', 'cate.panel.focus', { panelId: shown.panelId })).resolves.toStrictEqual({ ok: true, panelShown: false, note: 'NOBODY' })
    await expect(s.commands.answer('ws-1', 'cate.show', { kind: 'panel', id: 'nope' })).resolves.toMatchObject({ ok: false, code: 'no-such-panel' })
    // Boards, maps, artifacts and extension items keep their own answer.
    await expect(s.commands.answer('ws-1', 'cate.show', { kind: 'board', id: 'b1' })).resolves.toBeUndefined()
  })

  it('a worker\'s name reaches its panel title', async () => {
    const { panelId } = await s.commands.answer('ws-1', 'cate.terminal.spawn', { agentName: 'w1', creatorActorId: 'agent:a1' }) as { panelId: string }
    await expect(s.commands.answer('ws-1', 'cate.team.updateWorkerIdentity', { panelId, actorId: 'agent:w', displayName: 'Worker one' })).resolves.toStrictEqual({ ok: true })
    expect(listPanels(s.layout)[0].title).toBe('Worker one')
  })

  it('team.createWorkerPanel places a sub-agent\'s chat panel and adds its chat to the chat list; its identity and session file reach that chat', async () => {
    const result = await s.commands.answer('ws-1', 'cate.team.createWorkerPanel', { name: 'Reader', creatorActorId: 'agent:a1', model: { provider: 'faux', model: 'faux-1' } }) as { panelId: string; sessionId: string }
    expect(s.layout!.panels![result.panelId]).toMatchObject({ type: 'cateAgent', title: 'Reader', creatorActorId: 'agent:a1' })
    expect(s.chats).toStrictEqual([{ id: result.sessionId.replace('cate-direct:', ''), title: 'Reader', hostPanelId: result.panelId, model: { provider: 'faux', model: 'faux-1' } }])
    expect(result.sessionId).toMatch(/^cate-direct:/)
    await s.commands.answer('ws-1', 'cate.team.updateWorkerIdentity', { panelId: result.panelId, sessionId: result.sessionId, actorId: 'agent:w', displayName: 'Reader two', parentActorId: 'agent:a1', sessionFile: '/s/w.jsonl' })
    expect(s.chats[0]).toMatchObject({ title: 'Reader two', workerIdentity: { actorId: 'agent:w', displayName: 'Reader two', parentActorId: 'agent:a1' }, sessionFile: '/s/w.jsonl' })
    expect(listPanels(s.layout).find(panel => panel.panelId === result.panelId)?.title).toBe('Reader two')
  })

  it('team.createWorkerPanel with no creator is refused; with no name it is called Worker; a chat list that cannot be written leaves no panel', async () => {
    await expect(s.commands.answer('ws-1', 'cate.team.createWorkerPanel', {})).resolves.toStrictEqual({ error: 'CREATOR' })
    expect(s.layout).toBeNull()
    const unnamed = await s.commands.answer('ws-1', 'cate.team.createWorkerPanel', { creatorActorId: 'agent:a1' }) as { panelId: string }
    expect(s.layout!.panels![unnamed.panelId].title).toBe('Worker')
    const failing = setup({ failChat: true })
    await expect(failing.commands.answer('ws-1', 'cate.team.createWorkerPanel', { creatorActorId: 'agent:a1' })).rejects.toThrow('chats unreadable')
    expect(listPanels(failing.layout)).toStrictEqual([])
  })

  it('a workspace not on this computer, or another method, is not answered here', async () => {
    await expect(s.commands.answer('ws-other', 'cate.terminal.spawn', {})).resolves.toBeUndefined()
    await expect(s.commands.answer('ws-1', 'cate.board.show', {})).resolves.toBeUndefined()
    expect(WINDOWLESS_METHODS.has('cate.links.open')).toBe(false)
  })
})

/** A coding agent's runs with no window: main's record (codingAgentRuns.ts) and the windowless commands' terminal start. */
function codingSetup(options: { agent?: 'claude-code' | { error: string }; windowOpen?: boolean; newWorktree?: CodingAgentDeps['newWorktree'] } = {}) {
  const book = createCodingAgentRunBook()
  let now = 1_000
  const killed: string[] = []
  const discarded: string[] = []
  const removed: Array<{ id: string; path: string }> = []
  const s = setup({ onStart: (start, ptyId) => {
    if (start.codingAgentLaunch) book.started({ workspaceId: start.workspaceId, panelId: start.panelId, ptyId, cwd: start.cwd, launch: start.codingAgentLaunch, now: now++ })
  } })
  const deps: CodingAgentDeps = {
    book,
    saved: async () => [],
    workspaceRoot: id => id === 'ws-1' ? FOLDER : null,
    worktrees: async () => [],
    newWorktree: options.newWorktree ?? (async () => { throw new Error('no git') }),
    windowOpen: () => options.windowOpen ?? false,
    launch: (workspaceId, start) => s.commands.launchCodingAgent(workspaceId, start),
    resolveAgent: async () => options.agent ?? 'claude-code',
    write: async () => true,
    kill: ptyId => { killed.push(ptyId); book.ended(ptyId, 143, now++) },
    git: { review: async () => { throw new Error('no git') }, merge: async () => ({ ok: true }), discard: async (_id, _root, worktree) => { discarded.push(worktree) } },
    worktreeRemoved: (_id, worktree) => { removed.push(worktree) },
    newId: () => `run-${now}`,
    now: () => now++,
    text: { exited: detail => `exited ${detail}`, failed: detail => `failed ${detail}`, worktreeFailed: detail => `worktree-create-failed: ${detail}` },
  }
  return { s, book, killed, discarded, removed, agents: createCodingAgentDriver(deps) }
}

describe('T-U-23.2.08 coding agents with no window: started, listed, waited on and stopped by main', () => {
  it('create starts the agent\'s terminal in the workspace folder with its task and places its panel; list shows the run working', async () => {
    const { s, agents } = codingSetup()
    const created = await agents.answer('ws-1', 'owner-1', 'create', { prompt: 'Fix the build', creatorActorId: 'agent:a1' })
    expect(created).toMatchObject({ ok: true, result: { agentId: 'claude-code', title: 'Fix the build', status: 'working', alive: true, cwd: FOLDER } })
    const run = (created as { result: { id: string; panelId: string } }).result
    expect(s.started).toStrictEqual([expect.objectContaining({ workspaceId: 'ws-1', panelId: run.panelId, cwd: FOLDER, callerActorId: 'agent:a1',
      codingAgentLaunch: expect.objectContaining({ runId: run.id, agentId: 'claude-code', prompt: 'Fix the build', ownerPanelId: 'owner-1' }) })])
    expect(s.layout!.panels![run.panelId]).toMatchObject({ type: 'terminal', title: 'Fix the build', creatorActorId: 'agent:a1' })
    await expect(agents.answer('ws-1', 'owner-1', 'list', {})).resolves.toMatchObject({ ok: true, result: [{ id: run.id, status: 'working' }] })
    // Another caller's runs are its own.
    await expect(agents.answer('ws-1', 'owner-2', 'list', {})).resolves.toStrictEqual({ ok: true, result: [] })
  })

  it('wait wakes when the run ends; stop ends its terminal and says stopped', async () => {
    const { book, killed, agents } = codingSetup()
    const first = (await agents.answer('ws-1', 'owner-1', 'create', { prompt: 'one' }) as { result: { id: string } }).result
    const second = (await agents.answer('ws-1', 'owner-1', 'create', { prompt: 'two' }) as { result: { id: string } }).result
    const waiting = agents.answer('ws-1', 'owner-1', 'wait', { runIds: [first.id], timeoutSeconds: 30 })
    book.ended('pty-1', 0, 5_000)
    await expect(waiting).resolves.toMatchObject({ ok: true, result: { timedOut: false, changedRunIds: [first.id], runs: [{ id: first.id, status: 'ready' }] } })
    await expect(agents.answer('ws-1', 'owner-1', 'stop', { runId: second.id })).resolves.toMatchObject({ ok: true, result: { id: second.id, status: 'stopped', alive: false } })
    expect(killed).toStrictEqual(['pty-2'])
    await expect(agents.answer('ws-1', 'owner-1', 'list', {})).resolves.toMatchObject({ ok: true, result: [{ status: 'ready' }, { status: 'stopped' }] })
  })

  it('a run started with a window open goes on being listed, waited on and stopped by main once the window is gone', async () => {
    const { book, killed, agents } = codingSetup()
    // A window drew it: its terminal started through the same spawn, which recorded the run.
    book.started({ workspaceId: 'ws-1', panelId: 'p-win', ptyId: 'pty-win', cwd: FOLDER, now: 1,
      launch: { runId: 'r-win', agentId: 'codex', prompt: 'task', ownerPanelId: 'owner-1', title: 'From the window' } })
    await expect(agents.answer('ws-1', 'owner-1', 'list', {})).resolves.toMatchObject({ ok: true, result: [{ id: 'r-win', panelId: 'p-win', status: 'working' }] })
    const waiting = agents.answer('ws-1', 'owner-1', 'wait', { timeoutSeconds: 30 })
    book.agentEvent('pty-win', 'turn-end')
    await expect(waiting).resolves.toMatchObject({ ok: true, result: { changedRunIds: ['r-win'], runs: [{ status: 'waiting' }] } })
    await expect(agents.answer('ws-1', 'owner-1', 'stop', { runId: 'r-win' })).resolves.toMatchObject({ ok: true, result: { status: 'stopped' } })
    expect(killed).toStrictEqual(['pty-win'])
  })

  it('failures: no prompt, no agent CLI ready, an unknown run, the limit of five, and a wait that times out', async () => {
    const { s, agents } = codingSetup()
    await expect(agents.answer('ws-1', 'owner-1', 'create', {})).resolves.toStrictEqual({ ok: false, error: 'prompt-required' })
    await expect(codingSetup({ agent: { error: 'agent-hooks-not-ready:none:not-reporting: none' } }).agents.answer('ws-1', 'owner-1', 'create', { prompt: 'x' })).resolves
      .toStrictEqual({ ok: false, error: 'agent-hooks-not-ready:none:not-reporting: none' })
    await expect(agents.answer('ws-1', 'owner-1', 'stop', { runId: 'nope' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-not-found' })
    await expect(agents.answer('ws-1', 'owner-1', 'wait', { runIds: ['nope'] })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-not-found' })
    await expect(agents.answer('ws-1', '', 'list', {})).resolves.toStrictEqual({ ok: false, error: 'mission-owner-required' })
    for (let i = 0; i < 5; i++) await expect(agents.answer('ws-1', 'owner-1', 'create', { prompt: `task ${i}` })).resolves.toMatchObject({ ok: true })
    await expect(agents.answer('ws-1', 'owner-1', 'create', { prompt: 'sixth' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-limit' })
    expect(s.started).toHaveLength(5)
    vi.useFakeTimers()
    try {
      const waiting = agents.answer('ws-1', 'owner-1', 'wait', { timeoutSeconds: 5 })
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(waiting).resolves.toMatchObject({ ok: true, result: { timedOut: true, changedRunIds: [] } })
    } finally { vi.useRealTimers() }
  })

  it('create with a new worktree makes it here and starts the agent\'s terminal in it; the run owns it', async () => {
    const newWorktree = vi.fn(async () => ({ id: 'wt-new', path: `${FOLDER}/.cooperate/worktrees/fix-login` }))
    const { s, agents } = codingSetup({ newWorktree })
    const created = await agents.answer('ws-1', 'owner-1', 'create', { prompt: 'Fix the login', newWorktree: 'fix login', baseRef: 'main' })
    expect(newWorktree).toHaveBeenCalledWith('ws-1', FOLDER, 'fix login', 'main')
    expect(created).toMatchObject({ ok: true, result: { worktreeId: 'wt-new', cwd: `${FOLDER}/.cooperate/worktrees/fix-login`, status: 'working' } })
    expect(s.started).toStrictEqual([expect.objectContaining({ cwd: `${FOLDER}/.cooperate/worktrees/fix-login`,
      codingAgentLaunch: expect.objectContaining({ worktreeId: 'wt-new', ownsWorktree: true }) })])
  })

  it('create with a new worktree: a git failure says why and starts nothing; an agent CLI that isn\'t ready removes the new worktree again', async () => {
    const broken = codingSetup({ newWorktree: async () => { throw new Error('fatal: a branch named \'fix\' already exists') } })
    await expect(broken.agents.answer('ws-1', 'owner-1', 'create', { prompt: 'x', newWorktree: 'fix' })).resolves
      .toStrictEqual({ ok: false, error: 'worktree-create-failed: fatal: a branch named \'fix\' already exists' })
    expect(broken.s.started).toStrictEqual([])
    expect(broken.s.layout).toBeNull()
    const made = { id: 'wt-new', path: `${FOLDER}/.cooperate/worktrees/fix` }
    const notReady = codingSetup({ agent: { error: 'agent-hooks-not-ready:none:not-reporting: none' }, newWorktree: async () => made })
    await expect(notReady.agents.answer('ws-1', 'owner-1', 'create', { prompt: 'x', newWorktree: 'fix' })).resolves
      .toStrictEqual({ ok: false, error: 'agent-hooks-not-ready:none:not-reporting: none' })
    expect(notReady.discarded).toStrictEqual([made.path])
    expect(notReady.removed).toStrictEqual([made])
    expect(notReady.s.started).toStrictEqual([])
  })

  it('a terminal that cannot start leaves no run and no panel', async () => {
    const book = createCodingAgentRunBook()
    const s = setup({ failStart: true })
    const agents = createCodingAgentDriver({ book, saved: async () => [], workspaceRoot: () => FOLDER, worktrees: async () => [], newWorktree: async () => { throw new Error('x') },
      windowOpen: () => false, launch: (id, start) => s.commands.launchCodingAgent(id, start), resolveAgent: async () => 'claude-code',
      write: async () => true, kill: () => {}, git: { review: async () => { throw new Error('x') }, merge: async () => ({ ok: true }), discard: async () => {} },
      worktreeRemoved: () => {}, newId: () => 'r1', now: () => 1, text: { exited: d => d, failed: d => d, worktreeFailed: d => d } })
    await expect(agents.answer('ws-1', 'owner-1', 'create', { prompt: 'x' })).rejects.toThrow('no shell')
    expect(book.list('ws-1')).toStrictEqual([])
    expect(s.layout).toBeNull()
  })
})

describe('T-U-23.2.08 the saved layout as the server app changes it', () => {
  const ids = () => { let n = 0; return () => `n${++n}` }

  it('places a panel on the canvas shown in the middle, not a later one', () => {
    const ws = emptyLayout('site', 'Canvas', ids())
    const main = primaryCanvasId(ws)!
    ws.panels!.second = { type: 'canvas', title: 'Canvas 2' }
    ws.canvases!.second = { id: 'second', canvasNodes: {}, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } }
    const next = placePanel(ws, { panelId: 'p1', type: 'terminal', title: 'Terminal' }, { name: 'site', canvasTitle: 'Canvas' }, ids())
    expect(Object.keys(next.canvases![main].canvasNodes)).toHaveLength(1)
    expect(Object.keys(next.canvases!.second.canvasNodes)).toHaveLength(0)
    // The input is left as it was.
    expect(Object.keys(ws.canvases![main].canvasNodes)).toHaveLength(0)
  })

  it('a layout with no canvas gets one; a panel already placed is left alone', () => {
    const bare: ProjectWorkspaceFile = { version: 1, name: 'site', color: '', panels: {} }
    const next = placePanel(bare, { panelId: 'p1', type: 'browser', title: 'Browser', url: 'https://a.test/' }, { name: 'site', canvasTitle: 'Canvas' }, ids())
    expect(primaryCanvasId(next)).not.toBeNull()
    expect(next.dockState?.zones.center.layout).toMatchObject({ type: 'tabs' })
    expect(placePanel(next, { panelId: 'p1', type: 'browser', title: 'Other' }, { name: 'site', canvasTitle: 'Canvas' }, ids())).toStrictEqual(next)
  })

  it('removing a panel from a tab stack keeps its neighbour; from a dock zone too', () => {
    let ws = placePanel(null, { panelId: 'a', type: 'terminal', title: 'A' }, { name: 's', canvasTitle: 'Canvas' }, ids())
    const canvas = ws.canvases![primaryCanvasId(ws)!]
    const node = Object.values(canvas.canvasNodes)[0]
    node.dockLayout = { type: 'tabs', id: 'stack', panelIds: ['a', 'b'], activeIndex: 1 }
    ws.panels!.b = { type: 'terminal', title: 'B' }
    ws.panels!.c = { type: 'editor', title: 'C' }
    ws.dockState!.zones.right.layout = { type: 'split', id: 'sp', direction: 'vertical', children: [
      { type: 'tabs', id: 't1', panelIds: ['c'], activeIndex: 0 }, { type: 'tabs', id: 't2', panelIds: ['b'], activeIndex: 0 }], ratios: [0.5, 0.5] }
    ws = removePanel(ws, 'b')
    expect(Object.values(ws.canvases![primaryCanvasId(ws)!].canvasNodes)[0].dockLayout).toStrictEqual({ type: 'tabs', id: 'stack', panelIds: ['a'], activeIndex: 0 })
    expect(ws.dockState!.zones.right.layout).toStrictEqual({ type: 'tabs', id: 't1', panelIds: ['c'], activeIndex: 0 })
    expect(Object.keys(ws.panels!)).not.toContain('b')
  })
})

describe('plain text of a terminal\'s output', () => {
  it('drops colour, title and cursor sequences and keeps the last lines', () => {
    expect(plainText('\x1b]0;title\x07\x1b[1;31mred\x1b[0m\r\nnext\x1b[2K')).toBe('red\nnext')
    const long = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n')
    const kept = plainText(long).split('\n')
    expect(kept).toHaveLength(200)
    expect(kept[0]).toBe('line 100')
  })
})

describe('T-U-23.2.08 the agent\'s browser with no window: its pages run in the server app (REQ-023 AC4; step 18b)', () => {
  /** A stand-in for the app's hosted pages: one per panel, each recording what the agent did. */
  function hosted() {
    const pages = new Map<string, HostedPage & { url: string; jar: string; ran: Array<[string, Record<string, unknown>]>; closed: boolean }>()
    const made: string[] = []
    const deps: Pick<WindowlessDeps, 'hostedPage' | 'closeHostedPage'> = {
      async hostedPage(_folder, panel) {
        let page = pages.get(panel.panelId)
        if (!page) {
          made.push(panel.panelId)
          const created = {
            url: panel.url, jar: panel.jar, ran: [] as Array<[string, Record<string, unknown>]>, closed: false, history: [panel.url],
            state: () => ({ url: created.url, title: 'Page', loading: false, canGoBack: created.history.length > 1, canGoForward: false }),
            async navigate(url: string) { created.url = url; created.history.push(url); return url },
            reload() { created.ran.push(['reload', {}]) },
            async back() { created.history.pop(); created.url = created.history.at(-1)!; return created.url },
            async forward() { return created.url },
            async agent(method: string, args: Record<string, unknown>) {
              created.ran.push([method, args])
              return method === 'click' && args.selector === '#missing' ? { error: 'no element' } : { result: { method, url: created.url } }
            },
          }
          page = created
          pages.set(panel.panelId, page)
        }
        return page
      },
      closeHostedPage(_folder, panelId) { const page = pages.get(panelId); if (page) { page.closed = true; pages.delete(panelId) } },
    }
    return { pages, made, deps }
  }

  function withHost() {
    const host = hosted()
    const s = setup({ extra: host.deps })
    return { host, commands: s.commands, get layout() { return s.layout } }
  }

  it('browser.open makes the page in the server app at once, in the agent\'s jar; a page command acts on it, and reads its answer', async () => {
    const s = withHost()
    const { panelId, url } = await s.commands.answer('ws-1', 'cate.browser.open', { url: 'http://127.0.0.1:9/a.html', newPanel: true }) as { panelId: string; url: string }
    expect(url).toBe('http://127.0.0.1:9/a.html')
    expect(s.host.made).toStrictEqual([panelId])
    expect(s.host.pages.get(panelId)).toMatchObject({ url: 'http://127.0.0.1:9/a.html', jar: 'research' })
    await expect(s.commands.answer('ws-1', 'cate.browser.snapshot', { panelId, interactive: true })).resolves.toStrictEqual({ method: 'snapshot', url: 'http://127.0.0.1:9/a.html' })
    expect(s.host.pages.get(panelId)!.ran).toStrictEqual([['snapshot', { interactive: true }]])
    await expect(s.commands.answer('ws-1', 'cate.browser.current', { panelId })).resolves.toMatchObject({ panelId, url: 'http://127.0.0.1:9/a.html', loading: false })
    // Navigating the placed page moves the same page; back returns.
    await expect(s.commands.answer('ws-1', 'cate.browser.open', { panelId, url: 'http://127.0.0.1:9/b.html' })).resolves.toStrictEqual({ panelId, url: 'http://127.0.0.1:9/b.html' })
    expect(s.host.made).toStrictEqual([panelId])
    await expect(s.commands.answer('ws-1', 'cate.browser.back', { panelId })).resolves.toStrictEqual({ url: 'http://127.0.0.1:9/a.html' })
  })

  it('a page the layout has but no page yet is made at its saved address; a failed command, no history and an unknown page say so', async () => {
    const s = withHost()
    const { panelId } = await s.commands.answer('ws-1', 'cate.browser.open', { url: 'http://127.0.0.1:9/a.html' }) as { panelId: string }
    // The app restarted: the page is gone, the panel stays.
    s.host.pages.clear()
    await expect(s.commands.answer('ws-1', 'cate.browser.click', { panelId, selector: '#missing' })).resolves.toStrictEqual({ error: 'no element' })
    expect(s.host.pages.get(panelId)).toMatchObject({ url: 'http://127.0.0.1:9/a.html' })
    await expect(s.commands.answer('ws-1', 'cate.browser.forward', { panelId })).resolves.toStrictEqual({ error: 'no-history' })
    await expect(s.commands.answer('ws-1', 'cate.browser.snapshot', { panelId: 'nope' })).resolves.toBeUndefined()
  })

  it('closing the agent\'s browser panel closes its page (no orphan pages)', async () => {
    const s = withHost()
    const { panelId } = await s.commands.answer('ws-1', 'cate.browser.open', { url: 'http://127.0.0.1:9/a.html' }) as { panelId: string }
    const page = s.host.pages.get(panelId)!
    await expect(s.commands.answer('ws-1', 'cate.panel.close', { panelId })).resolves.toStrictEqual({ ok: true })
    expect(page.closed).toBe(true)
    expect(s.host.pages.size).toBe(0)
    expect(listPanels(s.layout)).toStrictEqual([])
  })
})

// T-I-23.3.29 (part) — with nobody at the server app, the agent's or the CLI's close can't be
// asked about (Always-On Server Fixes REQ-017, GAP-039): a panel a screen has unsaved edits in
// stays open and the answer names the screens; with none, it closes as before.
describe('T-I-23.3.29 a windowless close of a panel a screen has unsaved edits in', () => {
  it('is refused, the layout unchanged, naming the screens; another panel, or none held, closes', async () => {
    const holding = new Map<string, string[]>()
    const s = setup({ extra: { unsavedOnScreens: (folder, panelId) => (folder === FOLDER ? holding.get(panelId) ?? [] : []) } })
    const { panelId } = await s.commands.answer('ws-1', 'cate.editor.openFile', { path: 'notes/plan.md' }) as { panelId: string }
    holding.set(panelId, ['Made-up Laptop', 'Made-up Studio'])
    await expect(s.commands.answer('ws-1', 'cate.panel.close', { panelId }, { actorId: 'agent:a1' })).resolves.toStrictEqual({
      ok: false, error: 'unsaved-elsewhere', code: 'unsaved-elsewhere', message: 'UNSAVED:Made-up Laptop+Made-up Studio', panelId,
    })
    expect(listPanels(s.layout).map(panel => panel.panelId)).toStrictEqual([panelId])
    // Saved there (nothing held): it closes.
    holding.delete(panelId)
    await expect(s.commands.answer('ws-1', 'cate.panel.close', { panelId })).resolves.toStrictEqual({ ok: true })
    expect(listPanels(s.layout)).toStrictEqual([])
  })
})

// Remote Works Like Local REQ-001 to REQ-003 (T-U-23.4.38): an artifact, board, map or extension item
// the agent opens while no window of the server app shows the workspace goes into the layout the
// server holds, which every screen showing the workspace shows (Always-On Server REQ-019).
describe('T-U-23.4.38 a viewer the agent opens with no window showing the workspace', () => {
  const holding = (ws: ProjectWorkspaceFile, panelId: string) => Object.values(ws.canvases![primaryCanvasId(ws)!].canvasNodes)
    .filter(node => node.dockLayout.type === 'tabs' && node.dockLayout.panelIds.includes(panelId))

  it('places an artifact, a board, a map and an extension item on the canvas, each naming what it shows', async () => {
    const s = setup()
    const artifact = await s.commands.openViewer('ws-1', { type: 'artifact', artifactId: 'art_1' })
    const board = await s.commands.openViewer('ws-1', { type: 'kanban', boardId: 'brd_1' })
    const map = await s.commands.openViewer('ws-1', { type: 'map', mapId: 'map_1' })
    const item = await s.commands.openViewer('ws-1', { type: 'extension', extensionId: 'notes', extensionPanelId: 'board', itemId: 'itm_1', recordId: 'note-7' }, { title: 'Vendor renewal' })
    const panels = s.layout!.panels!
    expect(panels[artifact!.panelId]).toStrictEqual({ type: 'artifact', title: 'Artifact', owner: null, artifactId: 'art_1' })
    expect(panels[board!.panelId]).toStrictEqual({ type: 'kanban', title: 'Board', owner: null, boardId: 'brd_1' })
    expect(panels[map!.panelId]).toStrictEqual({ type: 'map', title: 'Map', owner: null, mapId: 'map_1' })
    expect(panels[item!.panelId]).toStrictEqual({ type: 'extension', title: 'Vendor renewal', owner: null, extensionId: 'notes', extensionPanelId: 'board', extensionItemId: 'itm_1', extensionRecordId: 'note-7' })
    for (const opened of [artifact, board, map, item]) {
      expect(opened!.alreadyOpen).toBe(false)
      expect(holding(s.layout!, opened!.panelId)).toHaveLength(1)
    }
  })

  it('a second open of the same thing gives the viewer already there, and adds none', async () => {
    const s = setup()
    const first = await s.commands.openViewer('ws-1', { type: 'artifact', artifactId: 'art_1' })
    const panelsBefore = Object.keys(s.layout!.panels!)
    const again = await s.commands.openViewer('ws-1', { type: 'artifact', artifactId: 'art_1' })
    expect(again).toStrictEqual({ panelId: first!.panelId, alreadyOpen: true })
    expect(Object.keys(s.layout!.panels!)).toStrictEqual(panelsBefore)
    // Another artifact is another viewer.
    const other = await s.commands.openViewer('ws-1', { type: 'artifact', artifactId: 'art_2' })
    expect(other).toMatchObject({ alreadyOpen: false })
    expect(other!.panelId).not.toBe(first!.panelId)
  })

  it('a workspace not on this computer opens nothing; a layout that cannot be saved fails the open', async () => {
    const s = setup()
    await expect(s.commands.openViewer('ws-other', { type: 'map', mapId: 'map_1' })).resolves.toBeNull()
    expect(s.layout).toBeNull()
    const failing = setup({ failWrite: true })
    await expect(failing.commands.openViewer('ws-1', { type: 'map', mapId: 'map_1' })).rejects.toThrow('disk full')
  })
})
