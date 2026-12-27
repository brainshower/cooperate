// @vitest-environment jsdom
// =============================================================================
// A window as a view of the live layout (Always-On Server REQ-019, REQ-022;
// T-U-23.2.18, T-U-23.2.20): what this window changes goes to the model as
// intents; changes from elsewhere are applied to the stores in place, keeping
// this screen's zoom, view position and selection; its own echoes don't undo
// a newer local change; a missed number fetches the layout again without
// losing an unsent local change; a panel closed elsewhere is only let go here
// (its terminal runs on).
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
const terminals = vi.hoisted(() => ({ dispose: vi.fn(), release: vi.fn(), releaseForRestore: vi.fn(), setPendingRestore: vi.fn() }))
vi.mock('../terminal/terminalRegistry', () => ({ terminalRegistry: terminals }))

import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel, peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { getOrCreateWorkspaceDockStore } from './dockRegistry'
import { createCleanDockSnapshot } from '../../stores/appStore/helpers'
import { resetWorkspaceControlForTests, takeControl, useControlStore } from './workspaceControl'
import { getNodeDockStore } from '../../panels/nodeDockRegistry'
import { applyToStores, drawAgentCommand, drawAgentOpen, flushLiveLayouts, installLiveLayout, layoutNow, LIVE_VIEW_ID, onLayoutChange, resetLiveLayoutForTests } from './liveLayout'
import { beginRestoreQuiescence } from './sessionAutosave'
import { noteMovedOut, resetMovedOutForTests } from './movedOutPanels'
import { useWindowPanelStore } from '../../stores/windowPanelStore'
import type { WindowPanelInfo } from '../../../shared/types'
import { applyLayoutIntents, REPAIR_ORIGIN, type LayoutIntent, type LayoutSnapshotAnswer } from '../../../shared/layoutIntents'
import { t } from '../../../shared/i18n'
import type { CanvasNodeState, PanelState, ProjectWorkspaceFile } from '../../../shared/types'
import { confirmCloseDirtyPanels, confirmCloseUnsavedElsewhere } from '../confirmCloseDirty'
import { confirmClosePanels } from '../confirmClosePanels'
import { useTransientNoticeStore } from '../../ui/transientNoticeStore'

describe('T-U-23.2.20 focus and selection are each screen\'s: they send nothing (REQ-022 AC2)', () => {
  const listed = (panelId: string, ownerWindowType: 'main' | 'dock', focused = false): WindowPanelInfo =>
    ({ panelId, type: 'editor', title: panelId, workspaceId: ws, ownerWindowId: ownerWindowType === 'dock' ? 9 : 1, ownerWindowType, focused } as WindowPanelInfo)

  it('focusing or selecting a node here sends nothing', async () => {
    await goLive()
    canvas().focusNode('n1')
    canvas().selectNodes(['n1', 'n2'])
    flushLiveLayouts()
    expect(sent).toStrictEqual([])
  })

  it('a focus change in another window sends nothing, even with a change of this window waiting; a panel going into a dock window sends after the usual delay', async () => {
    await goLive()
    const stop = installLiveLayout()
    vi.useFakeTimers()
    try {
      // A move made here, waiting for its send.
      canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
      // Focus moves between windows: the cross-window panel list changes, only in `focused`.
      useWindowPanelStore.setState({ panels: [listed('ed', 'main', true)] })
      useWindowPanelStore.setState({ panels: [listed('ed', 'main', false)] })
      vi.advanceTimersByTime(1000)
      expect(sent).toStrictEqual([])
      // The editor goes into a dock window: not at once, but shortly.
      useWindowPanelStore.setState({ panels: [listed('ed', 'dock')] })
      expect(sent).toStrictEqual([])
      vi.advanceTimersByTime(200)
      expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n1', 'term', 900) }]])
    } finally {
      vi.useRealTimers()
      stop()
    }
  })
})

let n = 0
let ws = ''
let canvasId = ''
let root = ''
let model: { layout: ProjectWorkspaceFile; seq: number; live: boolean }
let sent: LayoutIntent[][]

const panel = (id: string, type: PanelState['type'], title = id): PanelState => ({ id, type, title, isDirty: false, owner: null, creatorActorId: 'human:process' })
const node = (id: string, panelId: string, x: number): CanvasNodeState => ({ id, origin: { x, y: 0 }, size: { width: 400, height: 300 }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs', id: `${id}-t`, panelIds: [panelId], activeIndex: 0 } })
const canvas = () => getOrCreateCanvasStoreForPanel(canvasId).getState()
const flushed = () => new Promise(resolve => setTimeout(resolve, 0))

/** Go live: the first flush asks, and the window goes on from the model's layout. */
async function goLive(): Promise<void> {
  flushLiveLayouts()
  await flushed()
  await flushed()
}

beforeEach(() => {
  n += 1
  ws = `ws-live-${n}`
  canvasId = `canvas-${n}`
  root = `/tmp/live-${n}`
  resetLiveLayoutForTests()
  resetMovedOutForTests()
  useWindowPanelStore.setState({ panels: [] })
  for (const fn of Object.values(terminals)) fn.mockClear()
  useAppStore.setState({
    workspaces: [{ id: ws, name: 'Live', color: '', rootPath: root, panels: { [canvasId]: panel(canvasId, 'canvas', 'Canvas'), term: panel('term', 'terminal'), ed: panel('ed', 'editor') } }],
    selectedWorkspaceId: ws,
  } as never)
  getOrCreateWorkspaceDockStore(ws).getState().restoreSnapshot(createCleanDockSnapshot())
  getOrCreateWorkspaceDockStore(ws).getState().dockPanel(canvasId, 'center')
  canvas().loadWorkspaceCanvas({ n1: node('n1', 'term', 0), n2: node('n2', 'ed', 500) }, { x: -120, y: 30 }, 1.75)
  canvas().selectNodes(['n2'])
  sent = []
  model = { layout: layoutNow(ws)!, seq: 7, live: true }
  const g = globalThis as unknown as { window: { electronAPI?: unknown } }
  g.window.electronAPI = {
    layoutSnapshot: vi.fn(async (): Promise<LayoutSnapshotAnswer> => model.live ? { live: true, layout: structuredClone(model.layout), seq: model.seq } : { live: false }),
    layoutApply: vi.fn(async (_root: string, intents: LayoutIntent[]) => { sent.push(intents); return model.seq + 1 }),
  }
})

describe('T-U-23.2.18 this window\'s changes go to the model as intents', () => {
  it('shares outline settings on the editor without adding a split or replacing local chat state', async () => {
    await goLive()
    const app = useAppStore.getState()
    app.setPanelAttachedChat(ws, 'ed')
    app.setEditorOutline(ws, 'ed', { outlineOpen: true, outlineWidth: 250 })
    flushLiveLayouts()
    const ref = { ...model.layout.panels!.ed, outlineOpen: true, outlineWidth: 250 }
    expect(sent).toStrictEqual([[{ op: 'panel.put', panelId: 'ed', ref }]])
    const remote = { ...ref, outlineOpen: false, outlineWidth: 310 }
    const changes: LayoutIntent[] = [{ op: 'panel.put', panelId: 'ed', ref: remote }]
    applyToStores(ws, changes, applyLayoutIntents(model.layout, changes))
    expect(app.getWorkspace(ws)!.panels.ed).toMatchObject({ outlineOpen: false, outlineWidth: 310, attachedChat: true })
  })

  it('a move goes as one node intent; a zoom or pan goes nowhere (REQ-022 AC2)', async () => {
    await goLive()
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 0.5)
    flushLiveLayouts()
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n1', 'term', 900) }]])
  })

  it('a workspace no model holds sends nothing', async () => {
    model.live = false
    await goLive()
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(sent).toStrictEqual([])
  })
})

describe('T-U-23.2.20 a change made elsewhere shows here, and this screen keeps its own view', () => {
  it('a panel opened and a node moved on another screen show in place; zoom, view and selection stay; nothing is sent back', async () => {
    await goLive()
    const intents: LayoutIntent[] = [
      { op: 'panel.put', panelId: 'term2', ref: { type: 'terminal', title: 'Build', owner: null, creatorActorId: 'human:process' } },
      { op: 'node.put', canvasId, node: node('n3', 'term2', 1200) },
      { op: 'node.put', canvasId, node: node('n1', 'term', 60) },
    ]
    onLayoutChange({ rootPath: root, seq: 8, intents, origin: 'screen:1:other-view' })
    const here = useAppStore.getState().getWorkspace(ws)!
    expect(here.panels.term2).toMatchObject({ type: 'terminal', title: 'Build' })
    // A terminal opened elsewhere is shown here, never started here.
    expect(terminals.setPendingRestore).toHaveBeenCalledWith('term2')
    expect(canvas().nodes.n1.origin).toStrictEqual({ x: 60, y: 0 })
    expect(Object.keys(canvas().nodes).sort()).toStrictEqual(['n1', 'n2', 'n3'])
    expect(canvas().zoomLevel).toBe(1.75)
    expect(canvas().viewportOffset).toStrictEqual({ x: -120, y: 30 })
    expect(canvas().selection).toStrictEqual(['n2'])
    flushLiveLayouts()
    expect(sent).toStrictEqual([])
  })

  it('a rename and a close elsewhere show here; the closed terminal is let go, not stopped', async () => {
    await goLive()
    onLayoutChange({ rootPath: root, seq: 8, intents: [
      { op: 'panel.put', panelId: 'ed', ref: { ...model.layout.panels!.ed, title: 'Renamed' } },
      { op: 'node.remove', canvasId, nodeId: 'n1' },
      { op: 'panel.remove', panelId: 'term' },
    ], origin: 'window:server' })
    const here = useAppStore.getState().getWorkspace(ws)!
    expect(here.panels.ed.title).toBe('Renamed')
    expect(here.panels.term).toBeUndefined()
    expect(Object.keys(canvas().nodes)).toStrictEqual(['n2'])
    expect(terminals.dispose).not.toHaveBeenCalled()
    expect(terminals.release).toHaveBeenCalledWith('term')
  })

  it('this window\'s own echo moves the base on but doesn\'t undo its newer change', async () => {
    await goLive()
    // Keep both positions clear of n2 at x=500 so restore does not also repair an overlap.
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 100) }, { x: -120, y: 30 }, 1.75)
    flushLiveLayouts()
    // Moved again before the echo of the first move came back.
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', -200) }, { x: -120, y: 30 }, 1.75)
    onLayoutChange({ rootPath: root, seq: 8, intents: sent[0], origin: `screen:1:${LIVE_VIEW_ID}` })
    expect(canvas().nodes.n1.origin.x).toBe(-200)
    flushLiveLayouts()
    expect(sent[1]).toStrictEqual([{ op: 'node.put', canvasId, node: node('n1', 'term', -200) }])
  })

  it('a missed number fetches the layout and applies only what the model changed; an unsent local change stays and goes next', async () => {
    await goLive()
    // The model moved n2 (changes 8 and 9; this window missed 8).
    model.layout = applyLayoutIntents(model.layout, [{ op: 'node.put', canvasId, node: node('n2', 'ed', 777) }])
    model.seq = 9
    // Meanwhile, here, n1 moved and isn't sent yet.
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 333) }, { x: -120, y: 30 }, 1.75)
    onLayoutChange({ rootPath: root, seq: 9, intents: [{ op: 'node.put', canvasId, node: node('n2', 'ed', 777) }], origin: 'window:server' })
    await flushed()
    await flushed()
    expect(canvas().nodes.n2.origin.x).toBe(777)
    expect(canvas().nodes.n1.origin.x).toBe(333)
    // The fetch done, the unsent change goes at once.
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n1', 'term', 333) }]])
    // A number already seen does nothing.
    onLayoutChange({ rootPath: root, seq: 9, intents: [{ op: 'node.remove', canvasId, nodeId: 'n2' }], origin: 'window:server' })
    expect(canvas().nodes.n2).toBeDefined()
  })
})

describe('T-U-007 a repair the server made says so on every screen (REQ-016)', () => {
  const notice = () => useTransientNoticeStore.getState().notice
  beforeEach(() => { useTransientNoticeStore.setState({ notice: null }) })
  const moved: LayoutIntent[] = []
  beforeEach(() => { moved.splice(0, moved.length, { op: 'node.put', canvasId, node: node('n2', 'ed', 900) }) })

  it('a live screen shows the repaired spot and the repair notice', async () => {
    await goLive()
    onLayoutChange({ rootPath: root, seq: 8, intents: moved, origin: REPAIR_ORIGIN })
    expect(canvas().nodes.n2.origin).toStrictEqual({ x: 900, y: 0 })
    expect(notice()).toMatchObject({ state: 'warning', text: t('canvas:overlapsRepaired'), holdMs: 3200 })
  })

  it('a screen still asking for the layout shows the notice too', () => {
    onLayoutChange({ rootPath: root, seq: 8, intents: moved, origin: REPAIR_ORIGIN })
    expect(notice()).toMatchObject({ text: t('canvas:overlapsRepaired') })
  })

  it('an ordinary change from the server or another screen shows no notice', async () => {
    await goLive()
    onLayoutChange({ rootPath: root, seq: 8, intents: moved, origin: 'server' })
    onLayoutChange({ rootPath: root, seq: 9, intents: [{ op: 'node.put', canvasId, node: node('n2', 'ed', 950) }], origin: 'screen:1:other-view' })
    expect(canvas().nodes.n2.origin).toStrictEqual({ x: 950, y: 0 })
    expect(notice()).toBeNull()
  })

  it('an answer that says the ask repaired the layout shows the notice; an ordinary answer shows none', async () => {
    const snapshot = vi.mocked(window.electronAPI.layoutSnapshot!)
    snapshot.mockResolvedValueOnce({ live: true, layout: structuredClone(model.layout), seq: model.seq })
    await goLive()
    expect(notice()).toBeNull()
    resetLiveLayoutForTests()
    snapshot.mockResolvedValueOnce({ live: true, layout: structuredClone(model.layout), seq: model.seq, repaired: true })
    await goLive()
    expect(notice()).toMatchObject({ state: 'warning', text: t('canvas:overlapsRepaired'), holdMs: 3200 })
  })

  it('a change for another folder shows no notice here', () => {
    onLayoutChange({ rootPath: '/tmp/elsewhere', seq: 8, intents: moved, origin: REPAIR_ORIGIN })
    expect(notice()).toBeNull()
  })
})

describe('T-U-23.2.18 a layout the model has nothing of yet', () => {
  /** The model hasn't a saved layout yet (a folder opened just now). */
  const nothingSaved = () => {
    const api = (globalThis as unknown as { window: { electronAPI: { layoutSnapshot: unknown } } }).window.electronAPI
    api.layoutSnapshot = vi.fn(async (): Promise<LayoutSnapshotAnswer> => ({ live: true, layout: null, seq: 0 }))
  }
  /** The workspace as a joined screen shows it. */
  const joined = () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
  }

  it('the server window gives the model all of its layout: canvas, nodes, panels and dock', async () => {
    nothingSaved()
    await goLive()
    const ops = sent.flat().map(i => `${i.op}:${'panelId' in i ? i.panelId : 'canvasId' in i ? i.canvasId : ''}`)
    expect(ops).toStrictEqual(expect.arrayContaining([`panel.put:${canvasId}`, 'panel.put:term', 'panel.put:ed', `canvas.put:${canvasId}`, 'dock.set:']))
    expect(sent.flat().filter(i => i.op === 'node.put')).toHaveLength(2)
  })

  it('a joined screen sends nothing until the server window has given its layout, then shows the server\'s canvas in place of its own', async () => {
    joined()
    nothingSaved()
    await goLive()
    expect(sent).toStrictEqual([])
    // The server window's canvas has another id; the screen's own default canvas goes.
    const serverLayout = JSON.parse(JSON.stringify(layoutNow(ws)).replaceAll(canvasId, 'server-canvas')) as ProjectWorkspaceFile
    model.layout = serverLayout
    model.seq = 1
    ;(window.electronAPI as unknown as { layoutSnapshot: unknown }).layoutSnapshot =
      vi.fn(async (): Promise<LayoutSnapshotAnswer> => ({ live: true, layout: structuredClone(model.layout), seq: model.seq }))
    onLayoutChange({ rootPath: root, seq: 1, intents: [], origin: 'window:server' })
    await flushed()
    await flushed()
    const here = useAppStore.getState().getWorkspace(ws)!
    expect(here.panels['server-canvas']?.type).toBe('canvas')
    expect(here.panels[canvasId]).toBeUndefined()
    // The panels the server shows on its canvas stay, and their terminal runs on.
    expect(Object.keys(here.panels).sort()).toStrictEqual(['ed', 'server-canvas', 'term'])
    expect(terminals.release).not.toHaveBeenCalledWith('term')
    expect(Object.keys(getOrCreateCanvasStoreForPanel('server-canvas').getState().nodes).sort()).toStrictEqual(['n1', 'n2'])
    expect(JSON.stringify(getOrCreateWorkspaceDockStore(ws).getState().getSnapshot().zones.center.layout)).toContain('server-canvas')
    flushLiveLayouts()
    expect(sent).toStrictEqual([])
  })

  it('the server window keeps what a screen added before it asked, and sends no removal of it', async () => {
    model.layout = applyLayoutIntents(model.layout, [
      { op: 'panel.put', panelId: 'ed2', ref: { type: 'editor', title: 'Notes', owner: null, creatorActorId: 'human:process' } },
      { op: 'node.put', canvasId, node: node('n3', 'ed2', 1500) },
    ])
    await goLive()
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed2).toMatchObject({ title: 'Notes' })
    expect(canvas().nodes.n3.origin.x).toBe(1500)
    flushLiveLayouts()
    expect(sent.flat().filter(i => i.op.endsWith('.remove'))).toStrictEqual([])
  })

  it('a change to a canvas this window has no panel for makes no store for it', async () => {
    await goLive()
    onLayoutChange({ rootPath: root, seq: 8, intents: [{ op: 'node.put', canvasId: 'elsewhere', node: node('n9', 'ed', 0) }], origin: 'window:server' })
    expect(peekCanvasStoreForPanel('elsewhere')).toBeUndefined()
    expect(Object.keys(canvas().nodes).sort()).toStrictEqual(['n1', 'n2'])
  })
})

describe('T-U-23.2.18 a joined screen on a folder nothing is saved for and no server window shows', () => {
  const joinedSeed = (refuseFirst = false) => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    const api = window.electronAPI as unknown as Record<string, unknown>
    let saved: ProjectWorkspaceFile | null = null
    const given: boolean[] = []
    api.layoutSnapshot = vi.fn(async (): Promise<LayoutSnapshotAnswer> => saved
      ? { live: true, layout: structuredClone(saved), seq: 1 }
      : { live: true, layout: null, seq: 0, seedHere: true })
    api.layoutApply = vi.fn(async (_root: string, intents: LayoutIntent[], _view: string, onlyIfEmpty?: boolean) => {
      given.push(onlyIfEmpty === true)
      if (onlyIfEmpty && refuseFirst) {
        // Another screen gave its layout first: the server's has a panel this one doesn't.
        saved = applyLayoutIntents(model.layout, [{ op: 'panel.put', panelId: 'ed9', ref: { type: 'editor', title: 'Other screen' } }])
        return null
      }
      sent.push(intents)
      return 1
    })
    return given
  }

  it('the screen gives the model its whole layout, only while the model has none (the headless server\'s case)', async () => {
    const given = joinedSeed()
    await goLive()
    expect(given).toStrictEqual([true])
    const ops = sent.flat().map(i => `${i.op}:${'panelId' in i ? i.panelId : 'canvasId' in i ? i.canvasId : ''}`)
    expect(ops).toStrictEqual(expect.arrayContaining([`panel.put:${canvasId}`, 'panel.put:term', 'panel.put:ed', `canvas.put:${canvasId}`, 'dock.set:']))
    // Its own echo moves it on; a later move goes as one intent.
    onLayoutChange({ rootPath: root, seq: 1, intents: sent[0], origin: `screen:1:${LIVE_VIEW_ID}` })
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(sent[1]).toStrictEqual([{ op: 'node.put', canvasId, node: node('n1', 'term', 900) }])
  })

  it('refused because another screen gave its layout first: it shows that one and sends nothing of its own', async () => {
    joinedSeed(true)
    await goLive()
    await flushed()
    expect(sent).toStrictEqual([])
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed9).toMatchObject({ title: 'Other screen' })
  })
})

describe('T-U-23.2.18 a joined screen told to ask while its ask is on its way asks again', () => {
  /** The workspace as a joined screen shows it; its asks are answered when the test says. */
  const joinedAsking = () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    const answers: Array<(answer: LayoutSnapshotAnswer) => void> = []
    const api = window.electronAPI as unknown as Record<string, unknown>
    api.layoutSnapshot = vi.fn(() => new Promise<LayoutSnapshotAnswer>(resolve => { answers.push(resolve) }))
    return answers
  }
  /** The model's layout now, as an answer. */
  const liveAnswer = (): LayoutSnapshotAnswer => ({ live: true, layout: structuredClone(model.layout), seq: model.seq })
  /** A move made here after the answers are in: it reaches the model only from a view. */
  const moveHere = () => {
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
  }

  it('asked before the join was up ("not live"), with the join\'s "ask again" arriving meanwhile: it asks again, becomes a view, and its change goes', async () => {
    const answers = joinedAsking()
    flushLiveLayouts()
    expect(answers).toHaveLength(1)
    // The join comes up while the first ask is on its way: main says "ask again".
    onLayoutChange({ rootPath: root, seq: 0, intents: [], origin: 'server', resync: true })
    // The first answer was made before the join: not live.
    answers[0]({ live: false })
    await flushed()
    await flushed()
    expect(answers).toHaveLength(2)
    answers[1](liveAnswer())
    await flushed()
    moveHere()
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n1', 'term', 900) }]])
  })

  it('asked before the server window gave its layout (nothing saved), with that change arriving meanwhile: it asks again, shows it, and its change goes', async () => {
    const answers = joinedAsking()
    flushLiveLayouts()
    // The server window gives its layout (change 1) while the ask is on its way.
    model.layout = applyLayoutIntents(model.layout, [{ op: 'node.put', canvasId, node: node('n2', 'ed', 2222) }])
    model.seq = 1
    onLayoutChange({ rootPath: root, seq: 1, intents: [{ op: 'node.put', canvasId, node: node('n2', 'ed', 2222) }], origin: 'window:server' })
    // The answer was made before that change: nothing saved, and a server window shows the folder.
    answers[0]({ live: true, layout: null, seq: 0 })
    await flushed()
    await flushed()
    expect(answers).toHaveLength(2)
    answers[1](liveAnswer())
    await flushed()
    expect(canvas().nodes.n2.origin.x).toBe(2222)
    moveHere()
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n1', 'term', 900) }]])
  })

  it('a panel opened here while it asked again stays, and goes to the model as this screen\'s; the server\'s other changes still show', async () => {
    const answers = joinedAsking()
    flushLiveLayouts()
    onLayoutChange({ rootPath: root, seq: 0, intents: [], origin: 'server', resync: true })
    // A panel is opened here while the asks are on their way.
    useAppStore.getState().addPanel(ws, panel('ed2', 'editor', 'Notes'))
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n3: node('n3', 'ed2', 1100) }, { x: 0, y: 0 }, 1)
    answers[0]({ live: false })
    await flushed()
    await flushed()
    // The server moved n2 meanwhile.
    model.layout = applyLayoutIntents(model.layout, [{ op: 'node.put', canvasId, node: node('n2', 'ed', 2500) }])
    answers[1](liveAnswer())
    await flushed()
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed2).toMatchObject({ title: 'Notes' })
    expect(canvas().nodes.n3.origin.x).toBe(1100)
    expect(canvas().nodes.n2.origin.x).toBe(2500)
    const ops = sent.flat().map(i => `${i.op}:${i.op === 'node.put' ? i.node.id : 'panelId' in i ? i.panelId : ''}`)
    expect(ops.sort()).toStrictEqual(['node.put:n3', 'panel.put:ed2'])
  })

  it('showing the answer starts no second ask, whose answer would take back a panel opened here after the first', async () => {
    const answers = joinedAsking()
    const stop = installLiveLayout()
    try {
      expect(answers).toHaveLength(1)
      // The server's layout has a panel this window doesn't: showing it changes the stores.
      model.layout = applyLayoutIntents(model.layout, [
        { op: 'panel.put', panelId: 'ed9', ref: { type: 'editor', title: 'Server notes', owner: null, creatorActorId: 'human:process' } },
        { op: 'node.put', canvasId, node: node('n9', 'ed9', 1800) },
      ])
      answers[0](liveAnswer())
      await flushed()
      await flushed()
      expect(useAppStore.getState().getWorkspace(ws)!.panels.ed9).toMatchObject({ title: 'Server notes' })
      expect(answers).toHaveLength(1)
    } finally {
      stop()
    }
  })

  it('a change that arrived while the ask that made it a view was on its way is fetched, though no later number shows it missing', async () => {
    const answers = joinedAsking()
    flushLiveLayouts()
    const before = liveAnswer()
    // Change 8 is made after the answer (seq 7) was, and arrives before it.
    model.layout = applyLayoutIntents(model.layout, [{ op: 'node.put', canvasId, node: node('n2', 'ed', 3333) }])
    model.seq = 8
    onLayoutChange({ rootPath: root, seq: 8, intents: [{ op: 'node.put', canvasId, node: node('n2', 'ed', 3333) }], origin: 'window:server' })
    answers[0](before)
    await flushed()
    await flushed()
    expect(answers).toHaveLength(2)
    answers[1](liveAnswer())
    await flushed()
    await flushed()
    expect(canvas().nodes.n2.origin.x).toBe(3333)
  })
})

describe('T-U-23.2.18 a joined screen asks again once a restore ends', () => {
  it('an answer that comes back while a restore fills the stores is not applied; the screen asks again when it ends, at once', async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    // The server moved n1.
    model.layout = applyLayoutIntents(model.layout, [{ op: 'node.put', canvasId, node: node('n1', 'term', 4321) }])
    let answer: (() => void) | null = null
    const api = window.electronAPI as unknown as Record<string, unknown>
    const snapshot = vi.fn(() => new Promise<LayoutSnapshotAnswer>(resolve => {
      answer = () => resolve({ live: true, layout: structuredClone(model.layout), seq: model.seq })
    }))
    api.layoutSnapshot = snapshot
    const stop = installLiveLayout()
    try {
      expect(snapshot).toHaveBeenCalledTimes(1)
      // A restore starts while the answer is on its way; the answer lands mid-restore.
      const end = beginRestoreQuiescence()
      answer!()
      await flushed()
      expect(canvas().nodes.n1.origin.x).toBe(0)
      // The restore ends: asked again straight away, not at the next change.
      api.layoutSnapshot = vi.fn(async (): Promise<LayoutSnapshotAnswer> => ({ live: true, layout: structuredClone(model.layout), seq: model.seq }))
      end()
      await flushed()
      await flushed()
      expect(api.layoutSnapshot).toHaveBeenCalledTimes(1)
      expect(canvas().nodes.n1.origin.x).toBe(4321)
    } finally {
      stop()
    }
  })
})

describe('T-U-23.2.18 a fresh join\'s own canvas goes whole (GAP-053)', () => {
  it('a terminal put on the pre-join canvas while the first ask is on its way goes with that canvas: closed, its shell ended, nothing sent, no record left', async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    // The server's layout: the same panels on its own canvas (another id).
    model.layout = JSON.parse(JSON.stringify(layoutNow(ws)).replaceAll(canvasId, 'server-canvas')) as ProjectWorkspaceFile
    let answer: (() => void) | null = null
    const api = window.electronAPI as unknown as Record<string, unknown>
    api.layoutSnapshot = vi.fn(() => new Promise<LayoutSnapshotAnswer>(resolve => {
      answer = () => resolve({ live: true, layout: structuredClone(model.layout), seq: model.seq })
    }))
    flushLiveLayouts()
    // A terminal is opened on this window's own canvas while the ask is on its way.
    useAppStore.getState().addPanel(ws, panel('term2', 'terminal', 'Terminal 2'))
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n4: node('n4', 'term2', 1400) }, { x: 0, y: 0 }, 1)
    answer!()
    await flushed()
    await flushed()
    const here = useAppStore.getState().getWorkspace(ws)!
    expect(here.panels[canvasId]).toBeUndefined()
    expect(here.panels.term2).toBeUndefined()
    expect(terminals.dispose).toHaveBeenCalledWith('term2')
    // The server's own panels stay, and their terminal runs on.
    expect(Object.keys(here.panels).sort()).toStrictEqual(['ed', 'server-canvas', 'term'])
    expect(terminals.dispose).not.toHaveBeenCalledWith('term')
    flushLiveLayouts()
    expect(sent.flat().filter(i => ('panelId' in i && i.panelId === 'term2') || (i.op === 'node.put' && i.node.id === 'n4'))).toStrictEqual([])
  })
})

describe('T-U-23.2.18 a restore inside a joined screen\'s first ask (GAP-054)', () => {
  it('a restore that starts and ends while the ask is on its way: what it brought isn\'t sent as this screen\'s; the screen shows the server\'s layout', async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    let answer: (() => void) | null = null
    const api = window.electronAPI as unknown as Record<string, unknown>
    api.layoutSnapshot = vi.fn(() => new Promise<LayoutSnapshotAnswer>(resolve => {
      answer = () => resolve({ live: true, layout: structuredClone(model.layout), seq: model.seq })
    }))
    const stop = installLiveLayout()
    try {
      expect(api.layoutSnapshot).toHaveBeenCalledTimes(1)
      // A restore (the server's saved workspace.json, read at connect) runs and ends while
      // the ask is on its way. It brings a panel the live model has since removed.
      const end = beginRestoreQuiescence(ws)
      useAppStore.getState().addPanel(ws, panel('stale', 'editor', 'Closed on the server'))
      canvas().loadWorkspaceCanvas({ ...canvas().nodes, n7: node('n7', 'stale', 1600) }, { x: 0, y: 0 }, 1)
      end()
      await flushed()
      answer!()
      await flushed()
      await flushed()
      flushLiveLayouts()
      expect(sent.flat().filter(i => ('panelId' in i && i.panelId === 'stale') || (i.op === 'node.put' && i.node.id === 'n7'))).toStrictEqual([])
      expect(useAppStore.getState().getWorkspace(ws)!.panels.stale).toBeUndefined()
      expect(canvas().nodes.n7).toBeUndefined()
    } finally {
      stop()
    }
  })

  it('a panel opened here after that restore, while the ask is still on its way, is kept and sent as this screen\'s', async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    let answer: (() => void) | null = null
    const api = window.electronAPI as unknown as Record<string, unknown>
    api.layoutSnapshot = vi.fn(() => new Promise<LayoutSnapshotAnswer>(resolve => {
      answer = () => resolve({ live: true, layout: structuredClone(model.layout), seq: model.seq })
    }))
    const stop = installLiveLayout()
    try {
      const end = beginRestoreQuiescence(ws)
      end()
      await flushed()
      useAppStore.getState().addPanel(ws, panel('mine', 'editor', 'Opened here'))
      canvas().loadWorkspaceCanvas({ ...canvas().nodes, n8: node('n8', 'mine', 1700) }, { x: 0, y: 0 }, 1)
      answer!()
      await flushed()
      await flushed()
      expect(useAppStore.getState().getWorkspace(ws)!.panels.mine).toMatchObject({ title: 'Opened here' })
      const ops = sent.flat().map(i => `${i.op}:${i.op === 'node.put' ? i.node.id : 'panelId' in i ? i.panelId : ''}`)
      expect(ops.sort()).toStrictEqual(['node.put:n8', 'panel.put:mine'])
    } finally {
      stop()
    }
  })

  it('a panel opened here while asking, then a restore of another workspace ends: the panel is kept and sent as this screen\'s (GAP-055)', async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    let answer: (() => void) | null = null
    const api = window.electronAPI as unknown as Record<string, unknown>
    api.layoutSnapshot = vi.fn(() => new Promise<LayoutSnapshotAnswer>(resolve => {
      answer = () => resolve({ live: true, layout: structuredClone(model.layout), seq: model.seq })
    }))
    const stop = installLiveLayout()
    try {
      expect(api.layoutSnapshot).toHaveBeenCalledTimes(1)
      // Opened here while the first ask is on its way.
      useAppStore.getState().addPanel(ws, panel('mine', 'editor', 'Opened here'))
      canvas().loadWorkspaceCanvas({ ...canvas().nodes, n8: node('n8', 'mine', 1700) }, { x: 0, y: 0 }, 1)
      // Another workspace's restore (a switch to it hydrates it) begins and ends.
      const end = beginRestoreQuiescence('another-workspace')
      end()
      await flushed()
      answer!()
      await flushed()
      await flushed()
      expect(useAppStore.getState().getWorkspace(ws)!.panels.mine).toMatchObject({ title: 'Opened here' })
      expect(canvas().nodes.n8).toBeDefined()
      const ops = sent.flat().map(i => `${i.op}:${i.op === 'node.put' ? i.node.id : 'panelId' in i ? i.panelId : ''}`)
      expect(ops.sort()).toStrictEqual(['node.put:n8', 'panel.put:mine'])
    } finally {
      stop()
    }
  })
})

describe('T-U-23.2.20 a panel in a dock window stays in the layout (REQ-022 AC3)', () => {
  const inDock = (panelId: string): WindowPanelInfo => ({ panelId, type: 'editor', title: panelId, workspaceId: ws, ownerWindowId: 9, ownerWindowType: 'dock' } as WindowPanelInfo)

  it('moved into a dock window here: its node goes, the panel stays until that window closes it', async () => {
    await goLive()
    // The editor leaves this window for a new dock window (removePanelFromWindow 'transfer').
    noteMovedOut(ws, ['ed'])
    canvas().loadWorkspaceCanvas({ n1: node('n1', 'term', 0) }, { x: -120, y: 30 }, 1.75)
    useAppStore.getState().removePanelRecord(ws, 'ed')
    flushLiveLayouts()
    expect(sent).toStrictEqual([[{ op: 'node.remove', canvasId, nodeId: 'n2' }]])
    // The dock window reports it; still nothing is removed.
    onLayoutChange({ rootPath: root, seq: 8, intents: sent[0], origin: `window:${LIVE_VIEW_ID}` })
    useWindowPanelStore.setState({ panels: [inDock('ed')] })
    flushLiveLayouts()
    expect(sent).toHaveLength(1)
    // A rename from another screen doesn't put the panel back here: the dock window has it.
    onLayoutChange({ rootPath: root, seq: 9, intents: [{ op: 'panel.put', panelId: 'ed', ref: { ...model.layout.panels!.ed, title: 'Renamed' } }], origin: 'screen:1:other' })
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed).toBeUndefined()
    // Closed in the dock window: now the removal goes (the dock store's change flushes it).
    useWindowPanelStore.setState({ panels: [] })
    flushLiveLayouts()
    expect(sent[1]).toStrictEqual([{ op: 'panel.remove', panelId: 'ed' }])
  })

  it('a panel another screen moved into its dock window: its node goes here, its record stays and no removal is sent', async () => {
    await goLive()
    onLayoutChange({ rootPath: root, seq: 8, intents: [{ op: 'node.remove', canvasId, nodeId: 'n2' }], origin: 'screen:1:other' })
    expect(canvas().nodes.n2).toBeUndefined()
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed).toBeDefined()
    flushLiveLayouts()
    expect(sent).toStrictEqual([])
  })
})


describe('T-U-23.2.18 a server window on another folder is no view of the joined one', () => {
  it('a workspace only listed in this window, with nothing built yet, is never asked about and gives the model nothing', async () => {
    const listed = { id: `${ws}-listed`, name: 'fresh', color: '', rootPath: `${root}-listed`, panels: {} }
    useAppStore.setState(state => ({ workspaces: [...state.workspaces, listed] }) as never)
    model.layout = null as never
    await goLive()
    const asked = (window.electronAPI as unknown as { layoutSnapshot: ReturnType<typeof vi.fn> }).layoutSnapshot.mock.calls.map(call => call[0])
    expect(asked).not.toContain(listed.rootPath)
    onLayoutChange({ rootPath: listed.rootPath, seq: 1, intents: [], origin: 'screen:1:other' })
    await flushed()
    expect((window.electronAPI as unknown as { layoutSnapshot: ReturnType<typeof vi.fn> }).layoutSnapshot.mock.calls.map(call => call[0])).not.toContain(listed.rootPath)
  })
})

describe('T-U-23.2.18 a view whose last panel closes', () => {
  it('sends that removal: a workspace with no panels left is still a view', async () => {
    await goLive()
    // Tabs only, then the last tab closed: nothing left in the workspace here.
    getOrCreateWorkspaceDockStore(ws).getState().restoreSnapshot(createCleanDockSnapshot())
    for (const id of [canvasId, 'term', 'ed']) useAppStore.getState().removePanelRecord(ws, id)
    flushLiveLayouts()
    expect(sent.flat().filter(i => i.op === 'panel.remove').map(i => (i as { panelId: string }).panelId).sort()).toStrictEqual([canvasId, 'ed', 'term'].sort())
  })
})

describe('T-U-23.2.20 which tab is in front is each screen\'s (step 16c)', () => {
  const twoTabs = (active: number): CanvasNodeState => ({ ...node('n1', 'term', 0), dockLayout: { type: 'tabs', id: 'n1-t', panelIds: ['term', 'ed'], activeIndex: active } })

  it('switching tabs here sends nothing; a tab added elsewhere keeps this screen\'s front tab', async () => {
    canvas().loadWorkspaceCanvas({ n1: twoTabs(0) }, { x: 0, y: 0 }, 1)
    model.layout = layoutNow(ws)!
    await goLive()
    canvas().loadWorkspaceCanvas({ n1: twoTabs(1) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(sent).toStrictEqual([])
    // Another screen (its front tab the first) adds a tab to the same node.
    const theirs: CanvasNodeState = { ...node('n1', 'term', 0), dockLayout: { type: 'tabs', id: 'other-id', panelIds: ['term', 'ed', 'term2'], activeIndex: 0 } }
    onLayoutChange({ rootPath: root, seq: 8, intents: [
      { op: 'panel.put', panelId: 'term2', ref: { type: 'terminal', title: 'Build', owner: null, creatorActorId: 'human:process' } },
      { op: 'node.put', canvasId, node: theirs },
    ], origin: 'screen:1:other-view' })
    const shown = canvas().nodes.n1.dockLayout
    expect(shown.type === 'tabs' && shown.panelIds).toStrictEqual(['term', 'ed', 'term2'])
    // `ed` stays in front here.
    expect(shown.type === 'tabs' && shown.activeIndex).toBe(1)
    const nodeDock = getNodeDockStore(canvasId, 'n1')
    const zone = nodeDock?.getState().getSnapshot().zones.center.layout
    if (zone) expect(zone.type === 'tabs' && zone.activeIndex).toBe(1)
  })
})

describe('T-U-23.2.19 a joined screen not in control sends nothing (REQ-020 AC2)', () => {
  beforeEach(() => { resetWorkspaceControlForTests() })

  it('while another screen is in control its changes stay here; once it holds control they go', async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    await goLive()
    useControlStore.getState().set(root, { inControl: false, holderName: 'home-mac', lost: false })
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(sent).toStrictEqual([])
    useControlStore.getState().set(root, { inControl: true, holderName: null, lost: false })
    flushLiveLayouts()
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n1', 'term', 900) }]])
  })

  it('the server\'s own window watching: main refuses a person\'s change and it is taken back here; the agent\'s work it draws goes, tagged as the agent\'s (AC2, AC4)', async () => {
    await goLive()
    const api = (globalThis as unknown as { window: { electronAPI: { layoutApply: ReturnType<typeof vi.fn> } } }).window.electronAPI
    // Main refuses a person's change while another screen is in control.
    api.layoutApply.mockImplementation(async (_root: string, intents: LayoutIntent[], _view: string, _empty?: boolean, by?: string) => {
      if (by !== 'agent') return null
      sent.push(intents)
      return model.seq + 1
    })
    useControlStore.getState().set(root, { inControl: false, holderName: 'Work Laptop', lost: false })
    const before = canvas().nodes.n1
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(api.layoutApply.mock.calls.at(-1)?.[4]).toBe('person')
    // Refused: the move is taken back here, so it never goes later with the agent's work.
    await vi.waitFor(() => expect(canvas().nodes.n1.origin).toStrictEqual(before.origin))
    // The agent's command (forwarded by main) is drawn here: what changed goes as the agent's.
    const done = drawAgentCommand(ws)
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n2: node('n2', 'ed', 640) }, { x: 0, y: 0 }, 1)
    done()
    flushLiveLayouts()
    expect(api.layoutApply.mock.calls.at(-1)?.[4]).toBe('agent')
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n2', 'ed', 640) }]])
    // Once the agent's work went, a person's next change is theirs again (refused).
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 700) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(api.layoutApply.mock.calls.at(-1)?.[4]).toBe('person')
  })

  it('T-U-23.4.37 the server\'s own window watching: an artifact, board or map the agent opened (main sent the open, no reply) is drawn and sent as the agent\'s', async () => {
    await goLive()
    const api = (globalThis as unknown as { window: { electronAPI: { layoutApply: ReturnType<typeof vi.fn> } } }).window.electronAPI
    api.layoutApply.mockImplementation(async (_root: string, intents: LayoutIntent[], _view: string, _empty?: boolean, by?: string) => {
      if (by !== 'agent') return null
      sent.push(intents)
      return model.seq + 1
    })
    useControlStore.getState().set(root, { inControl: false, holderName: 'Work Laptop', lost: false })
    // The open the agent asked for: what it draws goes as the agent's, even with a laptop in control.
    await drawAgentOpen(async ({ workspaceId }: { workspaceId: string }) => {
      expect(workspaceId).toBe(ws)
      canvas().loadWorkspaceCanvas({ ...canvas().nodes, n2: node('n2', 'ed', 640) }, { x: 0, y: 0 }, 1)
    })({ workspaceId: ws })
    flushLiveLayouts()
    expect(api.layoutApply.mock.calls.at(-1)?.[4]).toBe('agent')
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n2', 'ed', 640) }]])
    // Once the agent's work went, a person's next change is theirs again (refused).
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 700) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(api.layoutApply.mock.calls.at(-1)?.[4]).toBe('person')
  })

  it('the server\'s own window in control sends a person\'s change as a person\'s', async () => {
    await goLive()
    const api = (globalThis as unknown as { window: { electronAPI: { layoutApply: ReturnType<typeof vi.fn> } } }).window.electronAPI
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
    expect(sent).toStrictEqual([[{ op: 'node.put', canvasId, node: node('n1', 'term', 900) }]])
    expect(api.layoutApply.mock.calls.at(-1)?.[4]).toBe('person')
  })
})

describe('T-U-23.2.19 control moving away never loses what a screen opened in control (REQ-020)', () => {
  beforeEach(() => { resetWorkspaceControlForTests() })

  const api = () => (globalThis as unknown as { window: { electronAPI: Record<string, ReturnType<typeof vi.fn>> } }).window.electronAPI
  const IN_CONTROL = { inControl: true, holderName: null, lost: false }
  const SERVER_TOOK = { inControl: false, holderName: 'home-mac', holderIsServer: true, lost: true }
  /** A terminal opened here: its record and its node, not sent yet (the send waits for the autosave). */
  const openTerminal = () => {
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, panels: { ...w.panels, term2: panel('term2', 'terminal', 'Build') } })) }))
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, n3: node('n3', 'term2', 1200) }, { x: 0, y: 0 }, 1)
  }
  const joinedScreen = async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    await goLive()
    useControlStore.getState().set(root, IN_CONTROL)
  }

  it('a joined screen: the terminal it opened just before the server window took control is handed over at once, as a handover', async () => {
    await joinedScreen()
    const stop = installLiveLayout()
    try {
      openTerminal()
      useControlStore.getState().set(root, SERVER_TOOK)
      const call = api().layoutApply.mock.calls.at(-1)!
      expect(call[4]).toBe('handover')
      expect(call[2]).toBe(LIVE_VIEW_ID)
      expect(sent.at(-1)).toStrictEqual(expect.arrayContaining([
        expect.objectContaining({ op: 'panel.put', panelId: 'term2' }),
        { op: 'node.put', canvasId, node: node('n3', 'term2', 1200) },
      ]))
    } finally { stop() }
  })

  it('the handover refused (an older server): the terminal stays while watching and after Take control back, and goes then as this screen\'s; an input that slipped through while watching is still dropped', async () => {
    await joinedScreen()
    api().layoutApply.mockImplementation(async (_root: string, intents: LayoutIntent[], _view: string, _empty?: boolean, by?: string) => {
      if (by === 'handover' || watchingNow()) return null
      sent.push(intents)
      return model.seq + 1
    })
    const watchingNow = () => !useControlStore.getState().views[root]?.inControl
    api().controlTake = vi.fn(async () => IN_CONTROL)
    const stop = installLiveLayout()
    try {
      openTerminal()
      useControlStore.getState().set(root, SERVER_TOOK)
      flushLiveLayouts()
      expect(sent, 'a watching screen sends nothing of its own').toStrictEqual([])
      expect(useAppStore.getState().getWorkspace(ws)!.panels.term2, 'kept while watching').toBeTruthy()
      // An input that slipped through while watching: a move of n1.
      canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
      await takeControl(ws)
      expect(useAppStore.getState().getWorkspace(ws)!.panels.term2, 'kept after Take control back').toBeTruthy()
      expect(canvas().nodes.n3).toBeTruthy()
      expect(canvas().nodes.n1.origin, 'the slipped-through move is dropped').toStrictEqual({ x: 0, y: 0 })
      flushLiveLayouts()
      expect(sent.at(-1)).toStrictEqual(expect.arrayContaining([expect.objectContaining({ op: 'panel.put', panelId: 'term2' })]))
      expect(sent.at(-1)!.some(intent => intent.op === 'node.put' && intent.node.id === 'n1'), 'nothing of the slipped-through move goes').toBe(false)
    } finally { stop() }
  })

  it('a first answer or a reload that says this screen watches hands nothing over', async () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    await goLive()
    const stop = installLiveLayout()
    try {
      openTerminal()
      const before = api().layoutApply.mock.calls.length
      useControlStore.getState().set(root, SERVER_TOOK)
      expect(api().layoutApply.mock.calls.length).toBe(before)
    } finally { stop() }
  })

  it('the server\'s own window: what it opened just before a joined screen took control is handed over, and never taken back when a later change is refused', async () => {
    await goLive()
    useControlStore.getState().set(root, IN_CONTROL)
    api().layoutApply.mockImplementation(async (_root: string, intents: LayoutIntent[], _view: string, _empty?: boolean, by?: string) => {
      sent.push(intents)
      return by === 'handover' ? null : (useControlStore.getState().views[root]?.inControl ? model.seq + 1 : null)
    })
    const stop = installLiveLayout()
    try {
      openTerminal()
      useControlStore.getState().set(root, { inControl: false, holderName: 'Work Laptop', lost: true })
      expect(api().layoutApply.mock.calls.at(-1)?.[4]).toBe('handover')
      // A person's change while watching: refused and taken back; the terminal stays.
      const before = canvas().nodes.n1.origin
      canvas().loadWorkspaceCanvas({ ...canvas().nodes, n1: node('n1', 'term', 900) }, { x: 0, y: 0 }, 1)
      flushLiveLayouts()
      const person = api().layoutApply.mock.calls.at(-1)!
      expect(person[4]).toBe('person')
      expect((person[1] as LayoutIntent[]).some(intent => intent.op === 'node.put' && intent.node.id === 'n3'), 'the handed-over node isn\'t sent again as a person\'s').toBe(false)
      await vi.waitFor(() => expect(canvas().nodes.n1.origin).toStrictEqual(before))
      expect(canvas().nodes.n3).toBeTruthy()
      expect(useAppStore.getState().getWorkspace(ws)!.panels.term2).toBeTruthy()
    } finally { stop() }
  })
})

describe('T-I-23.3.27 an editor\'s unsaved mark is this screen\'s own (REQ-017, DGAP-017)', () => {
  const editor = () => useAppStore.getState().getWorkspace(ws)!.panels.ed
  /** What an editor's own buffer does here when it gains or loses unsaved edits (useFileSync). */
  const markHere = (dirty: boolean) => {
    useAppStore.getState().setPanelDirty(ws, 'ed', dirty)
    useAppStore.getState().updatePanelTitle(ws, 'ed', dirty ? 'ed •' : 'ed')
  }
  const fromElsewhere = (seq: number, title: string) =>
    onLayoutChange({ rootPath: root, seq, intents: [{ op: 'panel.put', panelId: 'ed', ref: { ...model.layout.panels!.ed, title } }], origin: 'screen:2:other-view' })
  /** Main's unsaved-changes question, answered Cancel. */
  const question = () => {
    const ask = vi.fn(async () => 'cancel' as const)
    ;(globalThis as unknown as { window: { electronAPI: Record<string, unknown> } }).window.electronAPI.confirmUnsavedChanges = ask
    return ask
  }
  const joined = () => {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    model.layout = layoutNow(ws)!
  }

  it('T-I-23.3.27 typing here, and the edits going clean again, send nothing: on the server\'s own window and on a joined screen', async () => {
    await goLive()
    markHere(true)
    flushLiveLayouts()
    markHere(false)
    flushLiveLayouts()
    expect(sent, 'the server\'s own window').toStrictEqual([])
    expect(layoutNow(ws)!.panels!.ed.title, 'the layout holds the title with no mark').toBe('ed')
    resetLiveLayoutForTests()
    joined()
    await goLive()
    markHere(true)
    flushLiveLayouts()
    expect(sent, 'a joined screen').toStrictEqual([])
  })

  it('T-I-23.3.27 a real rename here still goes, without this screen\'s mark', async () => {
    await goLive()
    markHere(true)
    useAppStore.getState().updatePanelTitle(ws, 'ed', 'renamed.txt •')
    flushLiveLayouts()
    expect(sent).toStrictEqual([[{ op: 'panel.put', panelId: 'ed', ref: expect.objectContaining({ title: 'renamed.txt' }) }]])
  })

  it('T-I-23.3.27 another screen\'s mark doesn\'t mark a clean editor here, and closing it asks nothing', async () => {
    await goLive()
    fromElsewhere(8, 'ed •')
    expect(editor().title).toBe('ed')
    expect(editor().isDirty).toBe(false)
    const ask = question()
    expect(await confirmCloseDirtyPanels([editor()])).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('T-I-23.3.27 another screen going clean leaves this screen\'s mark and its close question', async () => {
    await goLive()
    markHere(true)
    fromElsewhere(8, 'ed')
    expect(editor().title).toBe('ed •')
    expect(editor().isDirty).toBe(true)
    const ask = question()
    expect(await confirmCloseDirtyPanels([editor()]), 'Cancel keeps it open').toBe(false)
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'ed' }))
  })

  it('T-I-23.3.27 a rename elsewhere keeps this screen\'s mark on the new name; a fetched layout, and one from an older screen with a mark in it, do too', async () => {
    joined()
    await goLive()
    markHere(true)
    fromElsewhere(8, 'renamed.txt')
    expect(editor().title).toBe('renamed.txt •')
    // A missed number: the layout is fetched again, its title marked by an older screen.
    model.layout = applyLayoutIntents(model.layout, [{ op: 'panel.put', panelId: 'ed', ref: { ...model.layout.panels!.ed, title: 'again.txt •' } }])
    model.seq = 10
    onLayoutChange({ rootPath: root, seq: 10, intents: [], origin: 'screen:2:other-view' })
    await vi.waitFor(() => expect(editor().title).toBe('again.txt •'))
    markHere(false)
    model.layout = applyLayoutIntents(model.layout, [{ op: 'panel.put', panelId: 'ed', ref: { ...model.layout.panels!.ed, title: 'third.txt •' } }])
    onLayoutChange({ rootPath: root, seq: 11, intents: [{ op: 'panel.put', panelId: 'ed', ref: { ...model.layout.panels!.ed, title: 'third.txt •' } }], origin: 'screen:2:other-view' })
    expect(editor().title, 'clean here: no mark').toBe('third.txt')
    expect(editor().isDirty).toBe(false)
  })

  it('T-I-23.3.27 an editor opened elsewhere, its record marked by an older screen, opens here clean', async () => {
    await goLive()
    onLayoutChange({ rootPath: root, seq: 8, intents: [
      { op: 'panel.put', panelId: 'ed2', ref: { type: 'editor', title: 'other.txt •', owner: null, creatorActorId: 'human:process' } },
    ], origin: 'screen:2:other-view' })
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed2).toMatchObject({ title: 'other.txt', isDirty: false })
  })
})

// T-I-23.3.29 (part) — closing an editor another screen has unsaved edits in (Always-On Server
// Fixes REQ-017, GAP-039). The screen in control is asked (main's unsaved-changes question, its
// "another screen" form): Close Anyway closes, Cancel keeps it; nothing known (an older server or
// screen) asks nothing. The screen whose edits went is told by a short note naming the screen in
// control; its own changes taken back, or a clean editor, say nothing.
describe('T-I-23.3.29 another screen\'s unsaved edits when a panel closes (REQ-017, GAP-039)', () => {
  const editor = () => useAppStore.getState().getWorkspace(ws)!.panels.ed
  const api = () => (globalThis as unknown as { window: { electronAPI: Record<string, unknown> } }).window.electronAPI
  /** Which screens main says have unsaved edits, and the question it is asked, answered `answer`. */
  const elsewhere = (found: Array<{ name: string; panelIds: string[] }> | Error, answer: 'discard' | 'cancel' | 'save' = 'cancel') => {
    const asked = vi.fn(async () => { if (found instanceof Error) throw found; return found })
    const question = vi.fn(async () => answer)
    api().controlUnsavedElsewhere = asked
    api().confirmUnsavedChanges = question
    return { asked, question }
  }
  const removedElsewhere = (seq: number) => onLayoutChange({ rootPath: root, seq, intents: [{ op: 'panel.remove', panelId: 'ed' }], origin: 'screen:2:other-view' })
  const notice = () => useTransientNoticeStore.getState().notice
  beforeEach(() => { useTransientNoticeStore.setState({ notice: null }) })

  it('another screen has edits in it: the question names that screen and the file; Close Anyway closes, Cancel keeps it', async () => {
    const { asked, question } = elsewhere([{ name: 'Made-up Laptop', panelIds: ['ed'] }], 'cancel')
    expect(await confirmClosePanels(ws, ['ed']), 'Cancel keeps it open').toBe(false)
    expect(asked).toHaveBeenCalledWith(root, ['ed'])
    expect(question).toHaveBeenCalledWith({ fileName: 'ed', multiple: false, elsewhere: { screens: ['Made-up Laptop'] } })
    elsewhere([{ name: 'Made-up Laptop', panelIds: ['ed'] }], 'discard')
    expect(await confirmClosePanels(ws, ['ed']), 'Close Anyway closes').toBe(true)
  })

  it('several files on several screens: counted, every screen named once', async () => {
    useAppStore.getState().addPanel(ws, panel('ed2', 'editor', 'b.txt'))
    const { question } = elsewhere([{ name: 'Made-up Laptop', panelIds: ['ed', 'ed2'] }, { name: 'Made-up Studio', panelIds: ['ed'] }], 'discard')
    expect(await confirmCloseUnsavedElsewhere(ws, [editor(), useAppStore.getState().getWorkspace(ws)!.panels.ed2])).toBe(true)
    expect(question).toHaveBeenCalledWith({ fileCount: 2, multiple: true, elsewhere: { screens: ['Made-up Laptop', 'Made-up Studio'] } })
  })

  it('edits here too: this screen\'s own question comes first, and the other screen\'s after it', async () => {
    useAppStore.getState().setPanelDirty(ws, 'ed', true)
    const order: string[] = []
    api().controlUnsavedElsewhere = vi.fn(async () => [{ name: 'Made-up Laptop', panelIds: ['ed'] }])
    api().confirmUnsavedChanges = vi.fn(async (payload: { elsewhere?: unknown }) => { order.push(payload.elsewhere ? 'elsewhere' : 'here'); return payload.elsewhere ? 'discard' : 'discard' })
    expect(await confirmClosePanels(ws, ['ed'])).toBe(true)
    expect(order).toStrictEqual(['here', 'elsewhere'])
  })

  it('no other screen has edits, nothing known (an older server), or the question can\'t be asked: nothing is asked and it closes', async () => {
    const none = elsewhere([])
    expect(await confirmClosePanels(ws, ['ed'])).toBe(true)
    expect(none.question).not.toHaveBeenCalled()
    const older = elsewhere(new Error('unknown method control.unsavedElsewhere'))
    expect(await confirmClosePanels(ws, ['ed'])).toBe(true)
    expect(older.question).not.toHaveBeenCalled()
    delete api().controlUnsavedElsewhere
    expect(await confirmClosePanels(ws, ['ed'])).toBe(true)
  })

  it('only editors are asked about: a terminal closes with no question about other screens', async () => {
    const { asked } = elsewhere([{ name: 'Made-up Laptop', panelIds: ['term'] }])
    expect(await confirmCloseUnsavedElsewhere(ws, [useAppStore.getState().getWorkspace(ws)!.panels.term])).toBe(true)
    expect(asked).not.toHaveBeenCalled()
  })

  it('closed on the screen in control while it had edits here: a short note names that screen and the file; the editor goes', async () => {
    joinedRoot()
    await goLive()
    useControlStore.getState().set(root, { inControl: false, holderName: 'Made-up Studio', lost: true })
    useAppStore.getState().setPanelDirty(ws, 'ed', true)
    removedElsewhere(8)
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed).toBeUndefined()
    expect(notice()).toMatchObject({ state: 'warning', lead: 'ed was closed on Made-up Studio', what: 'Its unsaved edits here were discarded.', holdMs: 6_000 })
  })

  it('T-I-23.3.34 the note names its file as the part that gives way first, and keeps what was lost whole (DGAP-019); several files name none', async () => {
    joinedRoot()
    await goLive()
    useControlStore.getState().set(root, { inControl: false, holderName: 'Made-up Studio', lost: true })
    const long = 'a-rather-long-made-up-file-name-for-the-discarded-note-check.txt'
    useAppStore.getState().updatePanelTitle(ws, 'ed', long)
    useAppStore.getState().setPanelDirty(ws, 'ed', true)
    removedElsewhere(8)
    expect(notice()).toMatchObject({
      lead: `${long} was closed on Made-up Studio`,
      leadName: long,
      what: 'Its unsaved edits here were discarded.',
      text: `${long} was closed on Made-up Studio. Its unsaved edits here were discarded.`,
      keepWhat: true,
    })

    useTransientNoticeStore.setState({ notice: null })
    useAppStore.getState().addPanel(ws, panel('ed2', 'editor', 'b.txt'))
    useAppStore.getState().addPanel(ws, panel('ed3', 'editor', 'c.txt'))
    for (const id of ['ed2', 'ed3']) useAppStore.getState().setPanelDirty(ws, id, true)
    onLayoutChange({ rootPath: root, seq: 9, intents: [{ op: 'panel.remove', panelId: 'ed2' }, { op: 'panel.remove', panelId: 'ed3' }], origin: 'screen:2:other-view' })
    expect(notice()).toMatchObject({ lead: '2 files were closed on Made-up Studio', keepWhat: true })
    expect(notice()!.leadName).toBeUndefined()
  })

  it('a clean editor closed elsewhere, or this screen\'s own change taken back, says nothing', async () => {
    await goLive()
    useAppStore.getState().addPanel(ws, panel('ed2', 'editor', 'b.txt'))
    useAppStore.getState().setPanelDirty(ws, 'ed2', true)
    // This window's own change undone (as takeBack and dropUnsentChanges apply it): no note.
    applyToStores(ws, [{ op: 'panel.remove', panelId: 'ed2' }], model.layout)
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed2).toBeUndefined()
    removedElsewhere(8)
    expect(useAppStore.getState().getWorkspace(ws)!.panels.ed).toBeUndefined()
    expect(notice()).toBeNull()
  })

  it('a fetched layout (a missed number) without the edited editor notes it too', async () => {
    joinedRoot()
    await goLive()
    useControlStore.getState().set(root, { inControl: false, holderName: 'Made-up Studio', lost: false })
    useAppStore.getState().setPanelDirty(ws, 'ed', true)
    model.layout = applyLayoutIntents(model.layout, [{ op: 'panel.remove', panelId: 'ed' }])
    model.seq = 12
    onLayoutChange({ rootPath: root, seq: 12, intents: [], origin: 'screen:2:other-view' })
    await vi.waitFor(() => expect(useAppStore.getState().getWorkspace(ws)!.panels.ed).toBeUndefined())
    expect(notice()).toMatchObject({ lead: 'ed was closed on Made-up Studio' })
  })

  /** The workspace as a joined screen has it. */
  function joinedRoot() {
    root = `cooperate-runtime://srv_test/tmp/live-${n}`
    useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, rootPath: root })) }))
    model.layout = layoutNow(ws)!
  }
})

it('T-I-007 applies a peer section and its members together without echoing or changing the camera', async () => {
  await goLive()
  const before = canvas()
  const section = {
    id: 'research', name: 'Research', colorKey: 'teal' as const, appearance: 'outline' as const,
    bounds: { x: -24, y: -68, w: 448, h: 392 }, memberNodeIds: ['n1'],
  }
  onLayoutChange({ rootPath: root, seq: 8, origin: 'screen:peer', intents: [
    { op: 'sections.set', canvasId, sections: [section] },
  ] })
  expect(canvas().sections).toStrictEqual([section])
  expect(canvas().viewportOffset).toStrictEqual(before.viewportOffset)
  expect(canvas().zoomLevel).toBe(before.zoomLevel)
  flushLiveLayouts()
  expect(sent).toStrictEqual([])
})

it('T-I-007 takes a rejected section edit back and does not send it again after resync', async () => {
  await goLive()
  useTransientNoticeStore.setState({ notice: null })
  const apply = vi.mocked(window.electronAPI.layoutApply!)
  apply.mockResolvedValueOnce(null)
  const prior = canvas()
  vi.mocked(log.warn).mockClear()
  prior.pushHistory()
  getOrCreateCanvasStoreForPanel(canvasId).setState({ sections: [{
    id: 'test', name: 'Research', memberNodeIds: ['n1'], appearance: 'outline', colorKey: 'blue',
    bounds: { x: -24, y: -68, w: 448, h: 392 },
  }] })
  flushLiveLayouts()
  await flushed()
  await flushed()
  expect(canvas().sections).toStrictEqual([])
  expect(log.warn).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(vi.mocked(log.warn).mock.calls[0][1]))).toMatchObject({
    reason: 'server-refused', connection: 'server', workspaceId: ws, canvasId, sectionId: 'test', baseSeq: 7,
    proposed: { x: -24, y: -68, w: 448, h: 392 },
  })
  // The person is told why the section went away (REQ-007 AC2: explain the conflict).
  expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'warning', lead: t('canvas:layoutConflict') })
  expect(canvas().history).toStrictEqual(prior.history)
  expect(canvas().sharedRevision).toBe(prior.sharedRevision)
  flushLiveLayouts()
  expect(apply).toHaveBeenCalledTimes(1)
})

it('T-I-007 preserves an unrelated rename and sends a pending geometry batch once', async () => {
  await goLive()
  const apply = vi.mocked(window.electronAPI.layoutApply!)
  apply.mockResolvedValueOnce(null)
  useAppStore.getState().renameWorkspace(ws, 'New title')
  canvas().moveNode('n1', { x: -500, y: 0 })
  flushLiveLayouts()
  flushLiveLayouts()
  expect(apply).toHaveBeenCalledTimes(1)
  await flushed()
  await flushed()
  expect(canvas().nodes.n1.origin.x).toBe(0)
  expect(useAppStore.getState().getWorkspace(ws)?.name).toBe('New title')
  expect(sent.flat().map(i => i.op)).toStrictEqual(['meta.set'])
})

it('T-U-23.2.18 two browser opens before the first layout echo use successive revisions', async () => {
  await goLive()
  const apply = vi.mocked(window.electronAPI.layoutApply!)
  // As main does (it broadcasts the change while applying it), a send is answered only
  // after its echo: an answer that came first would end the wait on this machine's speed.
  const answers: Array<(seq: number) => void> = []
  apply.mockImplementation(async (_root: string, intents: LayoutIntent[]) => {
    sent.push(intents)
    return new Promise<number>(resolve => { answers.push(resolve) })
  })
  const add = (id: string, x: number) => {
    useAppStore.getState().addPanel(ws, panel(id, 'browser'))
    canvas().loadWorkspaceCanvas({ ...canvas().nodes, [id]: node(id, id, x) }, { x: 0, y: 0 }, 1)
    flushLiveLayouts()
  }
  add('first', 1100)
  add('second', 1700)
  expect(apply).toHaveBeenCalledTimes(1)
  expect(apply.mock.calls[0][5]).toBe(7)
  onLayoutChange({ rootPath: root, seq: 8, intents: sent[0], origin: `screen:1:${LIVE_VIEW_ID}` })
  answers[0](8)
  await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
  expect(apply.mock.calls[1][5]).toBe(8)
  expect(sent[1].filter(i => i.op === 'node.put').map(i => i.node.id)).toStrictEqual(['second'])
})
