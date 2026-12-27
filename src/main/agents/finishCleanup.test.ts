// Finish cleanup — panel and board retention on success.
// Test Plan: provisional-boards §2
// NO-TRACE: Existing panel cases cover the original finish behavior.
// Only the deliverable stays open (harness review 2026-12-16, cluster 5): what an agent's clean
// finish closes and keeps, with made-up panels and boards.
import { describe, expect, it, test, vi } from 'vitest'
import { toolFailureProblems } from '../../shared/toolFailure'
import { closeScratchPanels, finishSummary, openDeliverables, planFinishCleanup, type BoardUse, type FinishDeps, type FinishPanel } from './finishCleanup'

const LEAD = 'cate-agent:ws:lead'
const PERSON = 'human:person'

function workspace(panels: FinishPanel[], boards: Record<string, BoardUse> = {}, refusals: Record<string, unknown> = {}) {
  const open = [...panels]
  let remembered: string[] = []
  const deps: FinishDeps = {
    panels: () => open,
    matches: reference => open.filter(panel => panel.panelId === reference || panel.name === reference).map(panel => panel.panelId),
    open: vi.fn(async (path: string) => {
      if (!path.endsWith('.md')) return { error: 'file-not-found' }
      const panel = { panelId: `editor:${path}`, type: 'editor', title: path, creatorActorId: LEAD } as FinishPanel
      open.push(panel)
      return { panelId: panel.panelId, filePath: path, type: 'editor' }
    }),
    board: async boardId => boards[boardId],
    close: vi.fn(async (panelId: string) => {
      if (refusals[panelId]) return refusals[panelId]
      const index = open.findIndex(panel => panel.panelId === panelId)
      if (index < 0) return { ok: false, code: 'no-such-panel' }
      open.splice(index, 1)
      for (const child of open.filter(panel => panel.parentCanvasId === panelId)) open.splice(open.indexOf(child), 1)
      return { ok: true }
    }),
    earlierDeliverables: () => remembered,
    rememberDeliverables: ids => { remembered = [...new Set([...remembered, ...ids])] },
  }
  return { deps, open, remembered: () => remembered }
}

const panel = (panelId: string, type: string, creatorActorId: string | undefined, extra: Partial<FinishPanel> = {}): FinishPanel =>
  ({ panelId, type, title: panelId, creatorActorId, ...extra }) as FinishPanel

describe('a clean finish closes the panels the agent opened for its work', () => {
  it('closes its browser, terminal, finished board and finished worker; keeps and opens the deliverable', async () => {
    const w = workspace([
      panel('browser', 'browser', LEAD), panel('terminal', 'terminal', LEAD, { name: 'build' }),
      panel('todo', 'kanban', LEAD, { boardId: 'brd_done' }), panel('worker-host', 'cateAgent', LEAD),
      panel('notes', 'editor', LEAD),
    ], { brd_done: { own: true, unfinished: false } })
    const opened = await openDeliverables(w.deps, LEAD, ['notes', 'docs/report.md'])
    expect(opened).toStrictEqual({ ok: true, panelIds: ['notes', 'editor:docs/report.md'] })
    const before = w.deps.panels().slice()
    const cleanup = await closeScratchPanels(w.deps, LEAD, opened.ok ? opened.panelIds : [])
    expect(cleanup.closed).toStrictEqual(['browser', 'terminal', 'todo', 'worker-host'])
    expect(w.open.map(p => p.panelId)).toStrictEqual(['notes', 'editor:docs/report.md'])
    expect(cleanup.kept).toStrictEqual([{ panelId: 'notes', reason: 'deliverable' }, { panelId: 'editor:docs/report.md', reason: 'deliverable' }])
    expect(w.remembered()).toStrictEqual(['notes', 'editor:docs/report.md'])
    expect(finishSummary(cleanup, before)).toBe('Closed the panels you opened for this work: browser, build, todo, worker-host. Kept open: notes (deliverable), docs/report.md (deliverable).')
  })

  it('keeps a board with unfinished cards, and a board that is not its own', async () => {
    const w = workspace([
      panel('open-board', 'kanban', LEAD, { boardId: 'brd_open' }), panel('their-board', 'kanban', LEAD, { boardId: 'brd_theirs' }),
    ], { brd_open: { own: true, unfinished: true }, brd_theirs: { own: false, unfinished: false } })
    const cleanup = await closeScratchPanels(w.deps, LEAD, [])
    expect(cleanup.closed).toStrictEqual([])
    expect(cleanup.kept).toStrictEqual([{ panelId: 'open-board', reason: 'unfinished-cards' }, { panelId: 'their-board', reason: 'not-own-board' }])
    expect(w.deps.close).not.toHaveBeenCalled()
  })

  it('never touches a panel the person opened or gave it, or one another agent opened', async () => {
    const w = workspace([
      panel('person-browser', 'browser', PERSON), panel('given-terminal', 'terminal', PERSON),
      panel('other-agent', 'browser', 'cate-agent:ws:other'), panel('no-creator', 'editor', undefined),
      panel('mine', 'browser', LEAD),
    ])
    const cleanup = await closeScratchPanels(w.deps, LEAD, [])
    expect(cleanup.closed).toStrictEqual(['mine'])
    expect(vi.mocked(w.deps.close).mock.calls.map(([id]) => id)).toStrictEqual(['mine'])
  })

  it('keeps what the ordinary close refuses: its own host, a panel the person took back, a running worker', async () => {
    const w = workspace([panel('own-host', 'canvas', LEAD), panel('taken-back', 'browser', LEAD), panel('running', 'cateAgent', LEAD)], {}, {
      'own-host': { ok: false, code: 'self-close' }, 'taken-back': { ok: false, code: 'panel-not-owned' }, running: { ok: false, code: 'agent-running' },
    })
    const cleanup = await closeScratchPanels(w.deps, LEAD, [])
    expect(cleanup.closed).toStrictEqual([])
    expect(cleanup.kept).toStrictEqual([{ panelId: 'own-host', reason: 'self-close' }, { panelId: 'taken-back', reason: 'panel-not-owned' }, { panelId: 'running', reason: 'agent-running' }])
  })

  it('keeps an earlier finish\'s deliverable, and a canvas holding a deliverable; closes the inner scratch panel first', async () => {
    const w = workspace([
      panel('canvas', 'canvas', LEAD), panel('scratch', 'browser', LEAD, { parentCanvasId: 'canvas' }), panel('doc', 'editor', LEAD, { parentCanvasId: 'canvas' }),
      panel('old-report', 'editor', LEAD), panel('scratch-canvas', 'canvas', LEAD), panel('inner', 'terminal', LEAD, { parentCanvasId: 'scratch-canvas' }),
    ])
    w.deps.rememberDeliverables(['old-report'])
    const cleanup = await closeScratchPanels(w.deps, LEAD, ['doc'])
    expect(vi.mocked(w.deps.close).mock.calls.map(([id]) => id)).toStrictEqual(['scratch', 'inner', 'scratch-canvas'])
    expect(cleanup.kept).toStrictEqual([{ panelId: 'canvas', reason: 'holds-deliverable' }, { panelId: 'doc', reason: 'deliverable' }, { panelId: 'old-report', reason: 'deliverable' }])
  })

  it('the plan reads the creator from the panel, never from anything the agent says', () => {
    const plan = planFinishCleanup({ actorId: LEAD, panels: [panel('a', 'browser', 'cate-agent:ws:other'), panel('b', 'browser', LEAD)], keep: new Set(), boards: new Map() })
    expect(plan.close).toStrictEqual(['b'])
  })
})

describe('a deliverable that can\'t be found refuses the finish, and nothing closes', () => {
  it('an unknown deliverable lists the agent\'s own panels in the one failure shape', async () => {
    const w = workspace([panel('browser', 'browser', LEAD, { name: 'Research' }), panel('person', 'editor', PERSON)])
    const refused = await openDeliverables(w.deps, LEAD, ['report.docx'])
    expect(refused).toMatchObject({ ok: false, code: 'unknown-deliverable', action: 'report_outcome', accepted: [{ panelId: 'browser', type: 'browser', name: 'Research' }] })
    expect(toolFailureProblems(refused)).toStrictEqual([])
    expect(w.deps.close).not.toHaveBeenCalled()
  })

  it('a reference that names several panels lists them', async () => {
    const w = workspace([panel('one', 'browser', LEAD, { name: 'Notes' }), panel('two', 'editor', LEAD, { name: 'Notes' })])
    const refused = await openDeliverables(w.deps, LEAD, ['Notes'])
    expect(refused).toMatchObject({ ok: false, code: 'ambiguous-deliverable', accepted: [{ panelId: 'one', type: 'browser', name: 'Notes' }, { panelId: 'two', type: 'editor', name: 'Notes' }] })
    expect(toolFailureProblems(refused)).toStrictEqual([])
  })

  it('deliverables that are not a list of text are refused', async () => {
    const w = workspace([])
    await expect(openDeliverables(w.deps, LEAD, 'report.md')).resolves.toMatchObject({ ok: false, code: 'bad-args' })
    await expect(openDeliverables(w.deps, LEAD, undefined)).resolves.toStrictEqual({ ok: true, panelIds: [] })
  })
})

// Requirement: REQ-003: The app shall distinguish deliverables from other protected boards.
test('T-U-12.9.08 distinguishes delivered, closed and protected board panels on finish', async () => {
  const w = workspace(['report', 'scratch', 'claimed'].map(id => panel(id, 'kanban', LEAD, { boardId: id })),
    Object.fromEntries(['report', 'scratch', 'claimed'].map(id => [id, { own: true, unfinished: false }])),
    { claimed: { ok: false, code: 'held' } })
  const finish = vi.fn<NonNullable<FinishDeps['finishBoards']>>(async () => {})
  await closeScratchPanels({ ...w.deps, finishBoards: finish }, LEAD, ['report'])
  expect(finish).toHaveBeenCalledWith(new Set(['report']), new Set(['report', 'claimed']))
})
