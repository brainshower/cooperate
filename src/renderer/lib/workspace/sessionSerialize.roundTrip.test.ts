// =============================================================================
// Session persistence round-trip — SessionSnapshot → on-disk project files
// (.cooperate/workspace.json + .cooperate/session.json, through real JSON) → snapshot.
// Builds the dock layout and canvas geometry with the REAL dockStore /
// canvasStore so this exercises the same shapes saveSession persists, and
// asserts the shareable / machine-local split: workspace.json carries no
// absolute paths, scratch content, or worktree tags; session.json carries
// exactly those and nothing for panels that have none.
// =============================================================================

import { describe, it, expect, test } from 'vitest'
import {
  buildWorkspaceFile,
  buildSessionFile,
  projectFilesToSnapshot,
  collectPanelIdsFromDockState,
} from './sessionSerialize'
import { createDockStore } from '../../stores/dockStore'
import { createCanvasStore } from '../../stores/canvasStore'
import type {
  SessionSnapshot,
  PanelState,
  DetachedDockWindowSnapshot,
  CanvasSnapshot,
} from '../../../shared/types'

const ROOT = '/Users/dev/my-repo'
const WORKTREE_PATH = `${ROOT}/.cooperate/worktrees/fix-login`

function panel(p: Partial<PanelState> & Pick<PanelState, 'id' | 'type'>): PanelState {
  return { title: p.id, isDirty: false, owner: null, creatorActorId: 'human:process', ...p }
}

/** Build a realistic snapshot: a center canvas holding two editors, a bottom
 *  dock with a browser | terminal split, plus worktree + remote metadata. */
function buildSnapshot(): { snapshot: SessionSnapshot; canvasSnapshot: CanvasSnapshot } {
  // Dock layout via the real dock store.
  const dock = createDockStore()
  dock.getState().dockPanel('canvas-1', 'center')
  dock.getState().dockPanel('web-1', 'bottom')
  const webStack = dock.getState().getPanelLocation('web-1')!
  dock.getState().dockPanel('term-1', 'bottom', {
    type: 'split',
    stackId: webStack.type === 'dock' ? webStack.stackId : '',
    edge: 'right',
  })
  const dockState = dock.getState().getSnapshot()

  // Canvas geometry via the real canvas store.
  const canvas = createCanvasStore()
  canvas.getState().addNode('ed-1', 'editor', { x: 100, y: 80 }, { width: 600, height: 400 })
  canvas.getState().addNode('ed-scratch', 'editor', { x: 900, y: 80 }, { width: 500, height: 300 })
  canvas.getState().setZoomAndOffset(0.8, { x: -120, y: 40 })
  const canvasSnapshot: CanvasSnapshot = {
    id: 'canvas-1',
    canvasNodes: canvas.getState().nodes,
    zoomLevel: canvas.getState().zoomLevel,
    viewportOffset: canvas.getState().viewportOffset,
  }

  const snapshot: SessionSnapshot = {
    workspaceId: 'ws-uuid-1',
    workspaceName: 'My Repo',
    rootPath: ROOT,
    dockState,
    panels: {
      'canvas-1': panel({ id: 'canvas-1', type: 'canvas' }),
      'ed-1': panel({ id: 'ed-1', type: 'editor', filePath: `${ROOT}/src/app.ts` }),
      'ed-scratch': panel({ id: 'ed-scratch', type: 'editor', unsavedContent: 'SCRATCH-CONTENT' }),
      'term-1': panel({ id: 'term-1', type: 'terminal', worktreeId: 'wt-1' }),
      'web-1': panel({
        id: 'web-1',
        type: 'browser',
        tabs: [
          { id: 'tab-1', url: 'https://docs.example', title: 'Docs' },
          { id: 'tab-2', url: 'http://localhost:3000', title: 'App' },
        ],
        activeTabId: 'tab-2',
        proxyUrl: 'http://user:pass@proxy:8080',
      }),
    },
    canvases: { 'canvas-1': canvasSnapshot },
    terminalCwds: { 'term-1': WORKTREE_PATH },
    worktrees: [{ id: 'wt-1', path: WORKTREE_PATH, color: '#ff5555', label: 'fix-login' }],
    connection: {
      kind: 'server',
      runtimeId: 'comp-1',
      host: 'devbox',
      user: 'anton',
      remotePath: '/srv/my-repo',
    },
  }
  return { snapshot, canvasSnapshot }
}

/** Simulate the disk: serialize to JSON text and parse back, like a real save/load. */
function throughDisk<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}

describe('workspace.json + session.json round-trip', () => {
  it('T-I-26.2.02 saves ordered quick chats and their geometry only in the local session', () => {
    const { snapshot } = buildSnapshot()
    const quickChats = [{ chatId: 'a', offset: { x: -12, y: 20 } }, { chatId: 'b', size: { w: 350, h: 360 } }, { chatId: 'c' }]
    snapshot.panels!['ed-1'].quickChats = quickChats
    const workspace = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    expect(workspace.panels!['ed-1']).not.toHaveProperty('quickChats')
    const session = throughDisk(buildSessionFile(snapshot))
    expect(projectFilesToSnapshot(workspace, session, ROOT).panels!['ed-1'].quickChats).toEqual(quickChats)
  })

  it('T-I-26.2.03 restores an old attachment as one pending chat', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['ed-1'].attachedChat = true
    snapshot.panels!['ed-1'].attachedChatRatio = 0.42
    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const sessionFile = throughDisk(buildSessionFile(snapshot))
    expect(workspaceFile.panels!['ed-1']).not.toHaveProperty('attachedChat')
    expect(workspaceFile.panels!['ed-1']).not.toHaveProperty('attachedChatRatio')
    expect(sessionFile.panels['ed-1']).toEqual({ panelId: 'ed-1', attachedChat: true, attachedChatRatio: 0.42 })
    expect(projectFilesToSnapshot(workspaceFile, sessionFile, ROOT).panels!['ed-1']).toMatchObject({ quickChats: [{ chatId: '' }], attachedChatRatio: 0.42 })
  })

  it('T-I-023 restores old outline splits on the editor and removes orphan windows', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['outline-1'] = panel({
      id: 'outline-1',
      type: 'outline',
      sourceEditorPanelId: 'ed-1',
    })

    const nodes = snapshot.canvases!['canvas-1'].canvasNodes
    const [editor, sibling] = Object.values(nodes)
    const original = editor.dockLayout
    const outline = { id: 'old', type: 'tabs' as const, panelIds: ['outline-1'], activeIndex: 0 }
    editor.dockLayout = { type: 'split', id: 'split', direction: 'horizontal', ratios: [0.75, 0.25], children: [original, outline] }
    snapshot.panels!.orphan = panel({ id: 'orphan', type: 'outline', sourceEditorPanelId: 'gone' })
    nodes.detached = { ...editor, id: 'detached', dockLayout: { ...outline, panelIds: ['orphan'] } }
    const restored = projectFilesToSnapshot(throughDisk(buildWorkspaceFile(snapshot, ROOT)), null, ROOT)
    expect(restored.panels!['outline-1']).toBeUndefined()
    expect(restored.panels!.orphan).toBeUndefined()
    expect(restored.panels!['ed-1'].outlineOpen).toBe(true)
    expect(restored.canvases!['canvas-1'].canvasNodes).toEqual({
      [editor.id]: { ...editor, dockLayout: original }, [sibling.id]: sibling,
    })
    expect(editor.dockLayout.type).toBe('split')
  })

  it('persists an embedded outline alongside the editor chat', () => {
    const { snapshot } = buildSnapshot()
    const fields = { outlineOpen: true, outlineWidth: 291, attachedChat: true, attachedChatRatio: 0.31 }
    Object.assign(snapshot.panels!['ed-1'], fields)
    const restored = projectFilesToSnapshot(throughDisk(buildWorkspaceFile(snapshot, ROOT)), throughDisk(buildSessionFile(snapshot)), ROOT)
    expect(restored.panels!['ed-1']).toMatchObject(fields)
  })

  it('round-trips a PDF document initial page through workspace persistence', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['pdf-1'] = panel({
      id: 'pdf-1',
      type: 'document',
      filePath: `${ROOT}/docs/report.pdf`,
      documentType: 'pdf',
      initialPage: 7,
    })

    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(workspaceFile, null, ROOT)

    expect(workspaceFile.panels!['pdf-1'].initialPage).toBe(7)
    expect(restored.panels!['pdf-1'].initialPage).toBe(7)
  })

  // Video Support Test Plan §4.2.4 (REQ-006).
  it('T-U-018 (Video Support) round-trips a media panel position and captions setting', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['vid-1'] = panel({
      id: 'vid-1',
      type: 'document',
      filePath: `${ROOT}/recordings/call.mp4`,
      documentType: 'video',
      mediaTime: 872.4,
      captionsOn: false,
    })

    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(workspaceFile, null, ROOT)

    expect(workspaceFile.panels!['vid-1']).toMatchObject({ documentType: 'video', mediaTime: 872.4, captionsOn: false })
    expect(restored.panels!['vid-1']).toMatchObject({ documentType: 'video', mediaTime: 872.4, captionsOn: false, filePath: `${ROOT}/recordings/call.mp4` })
  })

  // PDF Thumbnails Test Plan §4.1.7 (REQ-007).
  it('T-U-012 (PDF Thumbnails) round-trips a PDF panel\'s strip state and width', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['pdf-2'] = panel({ id: 'pdf-2', type: 'document', filePath: `${ROOT}/deck.pdf`, documentType: 'pdf', pdfThumbnails: 'hidden', pdfThumbnailsWidth: 240 })

    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(workspaceFile, null, ROOT)

    expect(workspaceFile.panels!['pdf-2']).toMatchObject({ pdfThumbnails: 'hidden', pdfThumbnailsWidth: 240 })
    expect(restored.panels!['pdf-2']).toMatchObject({ pdfThumbnails: 'hidden', pdfThumbnailsWidth: 240 })
  })

  it('T-U-032 (Video Support) round-trips chosen transcripts, saved relative to the workspace root', () => {
    const { snapshot } = buildSnapshot()
    snapshot.mediaTranscripts = {
      [`${ROOT}/recordings/call.mp4`]: `${ROOT}/recordings/notes/call transcript.vtt`,
      [`${ROOT}/demo.mov`]: `${ROOT}/demo.srt`,
    }
    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    expect(workspaceFile.mediaTranscripts).toEqual({
      'recordings/call.mp4': 'recordings/notes/call transcript.vtt',
      'demo.mov': 'demo.srt',
    })
    expect(projectFilesToSnapshot(workspaceFile, null, ROOT).mediaTranscripts).toEqual(snapshot.mediaTranscripts)
    // None chosen: the field is left out of workspace.json.
    const { snapshot: plain } = buildSnapshot()
    expect('mediaTranscripts' in buildWorkspaceFile(plain, ROOT)).toBe(false)
  })

  it('T-U-050 round-trips each pinned search query and result snapshot independently', () => {
    const { snapshot } = buildSnapshot()
    const search = {
      workspaceId: 'ws-uuid-1',
      query: 'architecture',
      mode: 'ranked' as const,
      results: {
        hits: [{ path: `${ROOT}/docs/architecture.pdf`, section: 'p4', sectionLabel: 'p. 4', snippet: 'architecture', score: 0.42 }],
        stats: { indexed: 1, total: 1, failed: 0, failures: [] },
      },
    }
    snapshot.panels!['search-1'] = panel({ id: 'search-1', type: 'search', search })

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(wsFile, null, ROOT)

    expect(wsFile.panels!['search-1'].search).toEqual({
      ...search,
      results: {
        ...search.results,
        hits: [{ ...search.results.hits[0], path: 'docs/architecture.pdf' }],
      },
    })
    expect(restored.panels!['search-1'].search).toEqual(search)
  })

  it('T-U-2.2.13 nullable PanelState.owner persists through the panel passthrough contract', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['web-1'] = { ...snapshot.panels!['web-1'], owner: null }
    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(workspaceFile, null, ROOT)
    expect(workspaceFile.panels!['web-1']).toHaveProperty('owner', null)
    expect(restored.panels!['web-1'].owner).toBeNull()
  })

  it('T-U-2.2.14 required creatorActorId persists through the panel passthrough contract', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['web-1'] = { ...snapshot.panels!['web-1'], creatorActorId: 'agent:codex:creator' }
    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(workspaceFile, null, ROOT)
    expect(workspaceFile.panels!['web-1'].creatorActorId).toBe('agent:codex:creator')
    expect(restored.panels!['web-1'].creatorActorId).toBe('agent:codex:creator')
  })

  it('T-U-2.2.15 optional PanelState.name persists through the panel passthrough contract', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['web-1'] = { ...snapshot.panels!['web-1'], name: 'research' }
    const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(workspaceFile, null, ROOT)
    expect(workspaceFile.panels!['web-1'].name).toBe('research')
    expect(restored.panels!['web-1'].name).toBe('research')
  })

  it('T-U-2.2.26 panel name persists across a simulated app restart', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['web-1'] = { ...snapshot.panels!['web-1'], name: 'Research Notes' }
    const restarted = projectFilesToSnapshot(
      throughDisk(buildWorkspaceFile(snapshot, ROOT)),
      throughDisk(buildSessionFile(snapshot)),
      ROOT,
    )
    expect(restarted.panels!['web-1'].name).toBe('Research Notes')
  })

  it('restores an equivalent snapshot through real JSON serialization', () => {
    const { snapshot, canvasSnapshot } = buildSnapshot()

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT, '#00ff00'))
    const sessFile = throughDisk(buildSessionFile(snapshot))
    const restored = projectFilesToSnapshot(wsFile, sessFile, ROOT)

    expect(wsFile.panels!['web-1']).not.toHaveProperty('url')
    expect(wsFile.panels!['web-1'].tabs).toEqual(snapshot.panels!['web-1'].tabs)

    // Identity + reconnect metadata.
    expect(restored.workspaceId).toBe('ws-uuid-1')
    expect(restored.workspaceName).toBe('My Repo')
    expect(restored.rootPath).toBe(ROOT)
    expect(restored.connection).toEqual(snapshot.connection)
    expect(restored.worktrees).toEqual(snapshot.worktrees)

    // Every placed panel comes back, with machine-local facts re-attached.
    expect(Object.keys(restored.panels!).sort()).toEqual(
      Object.keys(snapshot.panels!).sort(),
    )
    expect(restored.panels!['ed-1'].filePath).toBe(`${ROOT}/src/app.ts`)
    expect(restored.panels!['ed-scratch'].unsavedContent).toBe('SCRATCH-CONTENT')
    expect(restored.panels!['term-1'].worktreeId).toBe('wt-1')
    expect(restored.panels!['web-1'].tabs).toEqual(snapshot.panels!['web-1'].tabs)
    expect(restored.panels!['web-1'].activeTabId).toBe('tab-2')
    expect(restored.panels!['web-1'].proxyUrl).toBe('http://user:pass@proxy:8080')
    expect(restored.terminalCwds).toEqual({ 'term-1': WORKTREE_PATH })

    // Dock layout and canvas geometry survive byte-for-byte.
    expect(restored.dockState).toEqual(throughDisk(snapshot.dockState))
    expect(restored.canvases).toEqual(throughDisk({ 'canvas-1': canvasSnapshot }))
    expect(collectPanelIdsFromDockState(restored.dockState!.zones).sort()).toEqual([
      'canvas-1',
      'term-1',
      'web-1',
    ])
  })

  it('keeps machine-local facts OUT of the committed workspace.json', () => {
    const { snapshot } = buildSnapshot()

    const wsText = JSON.stringify(buildWorkspaceFile(snapshot, ROOT, ''))

    // No absolute paths — the editor's file is stored relative to the root.
    expect(wsText).not.toContain(ROOT)
    expect(wsText).toContain('"src/app.ts"')
    // No scratch buffers, worktree tags, or terminal cwds.
    expect(wsText).not.toContain('SCRATCH-CONTENT')
    expect(wsText).not.toContain('wt-1')
    expect(wsText).not.toContain('workingDirectory')
  })

  it('keeps shareable metadata OUT of session.json and skips panels with no machine-local facts', () => {
    const { snapshot } = buildSnapshot()

    const sessFile = buildSessionFile(snapshot)

    // Only the terminal (cwd + worktree) and the scratch editor have session facts.
    expect(Object.keys(sessFile.panels).sort()).toEqual(['ed-scratch', 'term-1'])
    expect(sessFile.panels['term-1']).toEqual({
      panelId: 'term-1',
      workingDirectory: WORKTREE_PATH,
      unsavedContent: undefined,
      worktreeId: 'wt-1',
    })
    const sessText = JSON.stringify(sessFile)
    expect(sessText).not.toContain('src/app.ts')
    expect(sessText).not.toContain('localhost:3000')
  })

  it('round-trips a terminal agent-session stamp through session.json only', () => {
    const { snapshot } = buildSnapshot()
    const agentSession = {
      agentId: 'claude-code',
      sessionId: '11111111-1111-4111-8111-111111111111',
      cwd: WORKTREE_PATH,
    }
    snapshot.panels!['term-1'] = { ...snapshot.panels!['term-1'], agentSession }

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT, ''))
    const sessFile = throughDisk(buildSessionFile(snapshot))
    const restored = projectFilesToSnapshot(wsFile, sessFile, ROOT)

    // The stamp survives restore (TerminalPanel consumes it to type the resume
    // command) but never reaches the committed workspace.json — session ids
    // reference stores on this machine's runtime host.
    expect(restored.panels!['term-1'].agentSession).toEqual(agentSession)
    expect(JSON.stringify(wsFile)).not.toContain(agentSession.sessionId)
  })

  it('round-trips Cate-owned run metadata but never its one-shot launch', () => {
    const { snapshot } = buildSnapshot()
    const codingAgentRun = {
      id: 'run-1',
      agentId: 'codex' as const,
      panelId: 'term-1',
      ownerPanelId: 'agent-1',
      prompt: 'Implement the parser',
      createdAt: 123,
      worktreeId: 'wt-1',
      followUps: [{ prompt: 'Add the edge-case test', sentAt: 456 }],
    }
    snapshot.panels!['term-1'] = {
      ...snapshot.panels!['term-1'],
      codingAgentRun,
      codingAgentLaunch: {
        runId: 'run-1',
        agentId: 'codex',
        prompt: 'Implement the parser',
        ownerPanelId: 'agent-1',
      },
    }

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT, ''))
    const sessFile = throughDisk(buildSessionFile(snapshot))
    const restored = projectFilesToSnapshot(wsFile, sessFile, ROOT)

    expect(restored.panels!['term-1'].codingAgentRun).toEqual(codingAgentRun)
    expect(restored.panels!['term-1'].codingAgentLaunch).toBeUndefined()
    expect(JSON.stringify(wsFile)).not.toContain('Implement the parser')
  })

  it('a file outside the workspace root keeps its absolute path through the round trip', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['ed-out'] = panel({
      id: 'ed-out',
      type: 'editor',
      filePath: '/etc/hosts',
    })

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(wsFile, null, ROOT)

    expect(restored.panels!['ed-out'].filePath).toBe('/etc/hosts')
  })

  it('round-trips an extension panel so it re-binds to its extension on reload', () => {
    // Regression: extensionId/extensionPanelId used to be dropped by
    // buildWorkspaceFile, so a restored extension panel came back with no
    // extension binding and rendered "Extension unavailable" — even though a
    // freshly created one worked. They must survive the disk round-trip.
    const { snapshot } = buildSnapshot()
    snapshot.panels!['ext-1'] = panel({
      id: 'ext-1',
      type: 'extension',
      title: 'Kitchen Sink',
      extensionId: 'cate.kitchensink',
      extensionPanelId: 'main',
    })

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT, ''))
    // The binding is shareable metadata — it belongs in the committed file.
    expect(wsFile.panels!['ext-1'].extensionId).toBe('cate.kitchensink')
    expect(wsFile.panels!['ext-1'].extensionPanelId).toBe('main')

    const restored = projectFilesToSnapshot(wsFile, throughDisk(buildSessionFile(snapshot)), ROOT)
    expect(restored.panels!['ext-1'].type).toBe('extension')
    expect(restored.panels!['ext-1'].extensionId).toBe('cate.kitchensink')
    expect(restored.panels!['ext-1'].extensionPanelId).toBe('main')
  })

  it('leaves the extension binding undefined for non-extension panels', () => {
    const { snapshot } = buildSnapshot()
    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(wsFile, null, ROOT)
    expect(restored.panels!['ed-1'].extensionId).toBeUndefined()
    expect(restored.panels!['ed-1'].extensionPanelId).toBeUndefined()
  })

  it('restores from workspace.json alone (no session.json) without machine-local facts', () => {
    const { snapshot } = buildSnapshot()

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const restored = projectFilesToSnapshot(wsFile, null, ROOT)

    expect(restored.workspaceId).toBeUndefined()
    expect(restored.connection).toBeUndefined()
    expect(restored.worktrees).toBeUndefined()
    expect(restored.terminalCwds).toBeUndefined()
    expect(restored.panels!['term-1'].worktreeId).toBeUndefined()
    // Shareable structure still restores fully.
    expect(restored.panels!['ed-1'].filePath).toBe(`${ROOT}/src/app.ts`)
    expect(restored.dockState).toEqual(throughDisk(snapshot.dockState))
    expect(restored.canvases).toEqual(throughDisk(snapshot.canvases))
  })

  it('includes detached dock windows in session.json only when there are any', () => {
    const { snapshot } = buildSnapshot()
    expect(buildSessionFile(snapshot, []).dockWindows).toBeUndefined()

    const detachedDock = createDockStore()
    detachedDock.getState().dockPanel('term-2', 'center')
    const dw: DetachedDockWindowSnapshot = {
      dockState: detachedDock.getState().getSnapshot(),
      panels: { 'term-2': panel({ id: 'term-2', type: 'terminal' }) },
      bounds: { x: 50, y: 60, width: 800, height: 600 },
      workspaceId: 'ws-uuid-1',
      terminalCwds: { 'term-2': ROOT },
      canvasStates: {},
    }

    const sessFile = throughDisk(buildSessionFile(snapshot, [dw]))
    expect(sessFile.dockWindows).toHaveLength(1)
    expect(sessFile.dockWindows![0].bounds).toEqual({ x: 50, y: 60, width: 800, height: 600 })
    expect(collectPanelIdsFromDockState(sessFile.dockWindows![0].dockState.zones)).toEqual([
      'term-2',
    ])
  })

  it('restores a bare workspace.json with no panels, canvases, or dock state', () => {
    const restored = projectFilesToSnapshot({ version: 1, name: 'Bare', color: '' }, null, ROOT)

    expect(restored.workspaceName).toBe('Bare')
    expect(restored.rootPath).toBe(ROOT)
    expect(restored.panels).toBeUndefined()
    expect(restored.canvases).toBeUndefined()
    expect(restored.dockState).toBeUndefined()
    expect(restored.terminalCwds).toBeUndefined()
  })

  it('ignores session.json entries for panels missing from workspace.json', () => {
    const { snapshot } = buildSnapshot()
    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    // A stale session.json referencing a panel that was since closed.
    const staleSess = throughDisk(buildSessionFile(snapshot))
    staleSess.panels['ghost'] = {
      panelId: 'ghost',
      workingDirectory: '/tmp/elsewhere',
      worktreeId: 'wt-stale',
    }

    const restored = projectFilesToSnapshot(wsFile, staleSess, ROOT)

    expect(restored.panels!['ghost']).toBeUndefined()
    expect(restored.terminalCwds).toEqual({ 'term-1': WORKTREE_PATH })
  })

  it('drops legacy worktree tags from Cate Agent panel records', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels!['agent-1'] = panel({
      id: 'agent-1',
      type: 'cateAgent',
      worktreeId: 'wt-residue',
    })

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    const sessFile = throughDisk(buildSessionFile(snapshot))
    expect(sessFile.panels['agent-1']).toBeUndefined()

    sessFile.panels['agent-1'] = { panelId: 'agent-1', worktreeId: 'wt-residue' }
    const restored = projectFilesToSnapshot(wsFile, sessFile, ROOT)
    expect(restored.panels!['agent-1'].worktreeId).toBeUndefined()
  })

  it('a Windows-style root round-trips editor paths with native separators', () => {
    const winRoot = 'C:\\Users\\dev\\repo'
    const { snapshot } = buildSnapshot()
    snapshot.panels = {
      'ed-1': panel({ id: 'ed-1', type: 'editor', filePath: 'C:\\Users\\dev\\repo\\src\\app.ts' }),
    }

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, winRoot))
    expect(wsFile.panels!['ed-1'].filePath).toBe('src/app.ts')

    const restored = projectFilesToSnapshot(wsFile, null, winRoot)
    expect(restored.panels!['ed-1'].filePath).toBe('C:\\Users\\dev\\repo\\src\\app.ts')
  })

  // T-U-039 (Test Plan §3.4) — REQ-027 requires the jar to be "recorded in
  // panel state and survive session restore". The jar is only meaningful if it
  // comes back: a panel that loses it on restart silently rejoins the
  // authenticated jar, which is the failure this pins.
  it('T-U-039 a browser panel\'s jar survives the workspace.json round trip', () => {
    const { snapshot } = buildSnapshot()
    snapshot.panels = {
      'web-research': panel({
        id: 'web-research',
        type: 'browser',
        tabs: [{ id: 'tab-1', url: 'https://docs.example', title: 'Docs' }],
        activeTabId: 'tab-1',
        browserJar: 'research',
      }),
      'web-auth': panel({
        id: 'web-auth',
        type: 'browser',
        tabs: [{ id: 'tab-2', url: 'https://mail.example', title: 'Mail' }],
        activeTabId: 'tab-2',
        browserJar: 'authenticated',
      }),
      // Persisted before the field existed. Must come back absent, not
      // defaulted to research — it was using the authenticated session.
      'web-legacy': panel({
        id: 'web-legacy',
        type: 'browser',
        tabs: [{ id: 'tab-3', url: 'https://old.example', title: 'Old' }],
        activeTabId: 'tab-3',
      }),
    }

    const wsFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
    // Written to the shared file, so the jar travels with the panel rather than
    // being re-guessed from creation origin, which is not recoverable later.
    expect(wsFile.panels!['web-research'].browserJar).toBe('research')
    expect(wsFile.panels!['web-auth'].browserJar).toBe('authenticated')

    const restored = projectFilesToSnapshot(wsFile, null, ROOT)
    expect(restored.panels!['web-research'].browserJar).toBe('research')
    expect(restored.panels!['web-auth'].browserJar).toBe('authenticated')
    expect(restored.panels!['web-legacy'].browserJar).toBeUndefined()
  })

})

test('T-U-078 slideout widths survive canvas and dock session round trips', () => {
  const { snapshot } = buildSnapshot()
  snapshot.panels!['web-1'].questionSlideoutWidth = 440
  const nodes = Object.values(snapshot.canvases!['canvas-1'].canvasNodes)
  nodes[0].questionSlideoutWidth = 390
  const workspaceFile = throughDisk(buildWorkspaceFile(snapshot, ROOT))
  const sessionFile = throughDisk(buildSessionFile(snapshot))
  const restored = projectFilesToSnapshot(workspaceFile, sessionFile, ROOT)
  expect(restored.panels!['web-1'].questionSlideoutWidth).toBe(440)
  expect(Object.values(restored.canvases!['canvas-1'].canvasNodes)[0].questionSlideoutWidth).toBe(390)
  expect(restored.panels!['term-1'].questionSlideoutWidth).toBeUndefined()
})

// Always-On Server Fixes REQ-009 AC3 / REQ-012 (found by T-E-23.3.26): a joined screen's panel names
// its file as a locator on the server, each path segment escaped. The layout it sends keeps the
// file's own name relative to the folder, so the server window opens the same file.
// Test Plan: always-on-server-fixes §4.6.2
describe('T-I-23.3.25 a joined screen\'s layout names a file with a space by its own name', () => {
  it('T-I-23.3.25 an escaped locator under the server folder is written relative and unescaped, and read back to the same file', () => {
    const root = 'cooperate-runtime://srv_joined/srv%20home/proj'
    const snapshot = {
      panels: { 'ed-1': panel({ id: 'ed-1', type: 'editor', filePath: `${root}/notes/made-up%20notes.md` }) },
    } as unknown as SessionSnapshot
    const file = buildWorkspaceFile(snapshot, root)
    expect(file.panels!['ed-1'].filePath).toBe('notes/made-up notes.md')
    // The server window, on its bare folder, reads its own file.
    const onServer = projectFilesToSnapshot(JSON.parse(JSON.stringify(file)), null, '/srv home/proj')
    expect(onServer.panels!['ed-1'].filePath).toBe('/srv home/proj/notes/made-up notes.md')
  })

  it('T-I-23.3.25 a joined screen reads the server\'s relative name back as a locator on the server, escaped once, even with a % in it', () => {
    const root = 'cooperate-runtime://srv_joined/srv%20home/proj'
    const fromServer = buildWorkspaceFile({
      panels: { a: panel({ id: 'a', type: 'editor', filePath: '/srv home/proj/notes/50% done.md' }) },
    } as unknown as SessionSnapshot, '/srv home/proj')
    expect(fromServer.panels!.a.filePath).toBe('notes/50% done.md')
    const onScreen = projectFilesToSnapshot(JSON.parse(JSON.stringify(fromServer)), null, root)
    expect(onScreen.panels!.a.filePath).toBe(`${root}/notes/50%25%20done.md`)
    expect(buildWorkspaceFile(onScreen, root).panels!.a.filePath).toBe('notes/50% done.md')
  })

  it('T-I-23.3.25 a file on another server, or outside the folder, keeps its full locator', () => {
    const root = 'cooperate-runtime://srv_joined/proj'
    const other = 'cooperate-runtime://srv_other/proj/a%20b.md'
    const outside = 'cooperate-runtime://srv_joined/elsewhere/a%20b.md'
    const snapshot = {
      panels: {
        a: panel({ id: 'a', type: 'editor', filePath: other }),
        b: panel({ id: 'b', type: 'editor', filePath: outside }),
      },
    } as unknown as SessionSnapshot
    const file = buildWorkspaceFile(snapshot, root)
    expect(file.panels!.a.filePath).toBe(other)
    expect(file.panels!.b.filePath).toBe(outside)
  })
})
