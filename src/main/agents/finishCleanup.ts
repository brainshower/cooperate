// =============================================================================
// finishCleanup — only the deliverable stays open (harness review 2026-12-16,
// cluster 5; Matt's rule).
//
// When an agent reports its work `done` (report_outcome), it names its
// deliverables: open panels or workspace files, which are opened. CoOperate then
// closes the panels the agent opened for that work: browsers, terminals, its own
// boards with no unfinished cards, editors and the workers it spawned. What is
// never closed:
// - a deliverable, of this finish or an earlier one, and a canvas holding one;
// - a panel the person opened or gave the agent (its creator is not the agent);
// - a board the agent doesn't own, or one with unfinished cards;
// - whatever the ordinary close checks refuse: the agent's own chat, its host
//   or a container holding it, a panel the person took back, a shared panel, a
//   running worker.
// A failed, incomplete, escalated or stopped agent closes nothing: the caller
// only runs this for a clean `done`.
//
// "Opened by the agent" is the panel's `creatorActorId`, set from the verified
// caller when the panel was made, never from the wire. The agent is the
// session's actor, never an argument. Every close goes through the ordinary
// `cate.panel.close` as the agent, so the journal records it as the closer.
// =============================================================================

import { englishT } from '../../shared/i18n'
import { toolFailure, type ToolFailure } from '../../shared/toolFailure'
import type { WindowPanelInfo } from '../../shared/types'

export type FinishPanel = Pick<WindowPanelInfo, 'panelId' | 'type' | 'name' | 'title' | 'creatorActorId' | 'boardId' | 'parentCanvasId'>

/** A board an agent's panel shows: whether it is the agent's own, and whether cards are left. */
export interface BoardUse { own: boolean; unfinished: boolean; retained?: boolean }

export interface FinishDeps {
  /** The workspace's open panels. */
  panels(): FinishPanel[]
  /** The visible panels a reference names: full ID, unique short ID, registered name, title. */
  matches(reference: string): string[]
  /** Open a workspace file as the agent; the reply names the panel it opened or revealed. */
  open(path: string): Promise<unknown>
  board(boardId: string): Promise<BoardUse | undefined>
  /** Close a panel as the agent, through the ordinary close and its checks. */
  close(panelId: string): Promise<unknown>
  /** The deliverables of the agent's earlier finishes, kept open from then on. */
  earlierDeliverables(): string[]
  rememberDeliverables(panelIds: string[]): void
  finishBoards?(delivered: ReadonlySet<string>, protectedBoards: ReadonlySet<string>): Promise<void>
}

export type KeptReason = 'deliverable' | 'holds-deliverable' | 'unfinished-cards' | 'not-own-board' | string

export interface FinishCleanup {
  closed: string[]
  kept: Array<{ panelId: string; reason: KeptReason }>
  deliverables: string[]
}

/** The most panels a refusal lists. */
const CHOICES_LIMIT = 20

function failed(reply: unknown): { code?: string } | undefined {
  if (!reply || typeof reply !== 'object') return reply === undefined ? undefined : {}
  const record = reply as { ok?: unknown; error?: unknown; code?: unknown; closed?: unknown }
  if (record.ok === false || typeof record.error === 'string' || record.closed === false) {
    return { code: typeof record.code === 'string' ? record.code : typeof record.error === 'string' ? record.error : undefined }
  }
  return undefined
}

const choice = (panel: FinishPanel) => ({ panelId: panel.panelId, type: panel.type, ...(panel.name ? { name: panel.name } : {}) })

/**
 * The panel of each deliverable the agent named: a panel it names, else a workspace file,
 * opened (or revealed) as the agent. A reference that is neither, or names several panels, is
 * refused with the choices, and nothing is closed (24c REQ-071 AC3).
 */
export async function openDeliverables(deps: FinishDeps, actorId: string, references: unknown): Promise<{ ok: true; panelIds: string[] } | ToolFailure> {
  if (references === undefined || references === null) return { ok: true, panelIds: [] }
  if (!Array.isArray(references) || references.some(reference => typeof reference !== 'string')) {
    return toolFailure('bad-args', englishT('agent:finish.deliverablesList'), { action: 'report_outcome' })
  }
  const panelIds: string[] = []
  for (const reference of (references as string[]).map(value => value.trim()).filter(Boolean)) {
    const matches = deps.matches(reference)
    if (matches.length > 1) {
      const panels = deps.panels()
      return toolFailure('ambiguous-deliverable', englishT('agent:finish.ambiguous', { reference }), {
        action: 'report_outcome',
        accepted: matches.slice(0, CHOICES_LIMIT).map(id => panels.find(panel => panel.panelId === id)).filter((panel): panel is FinishPanel => !!panel).map(choice),
        next: englishT('agent:finish.next'),
      })
    }
    if (matches.length === 1) { panelIds.push(matches[0]); continue }
    const opened = await deps.open(reference)
    const panelId = !failed(opened) && opened && typeof opened === 'object' ? (opened as { panelId?: unknown }).panelId : undefined
    if (typeof panelId === 'string' && panelId) { panelIds.push(panelId); continue }
    const own = deps.panels().filter(panel => panel.creatorActorId === actorId)
    return toolFailure('unknown-deliverable', englishT('agent:finish.unknown', { reference }), {
      action: 'report_outcome',
      accepted: own.slice(0, CHOICES_LIMIT).map(choice),
      next: englishT('agent:finish.next'),
      cause: failed(opened)?.code,
    })
  }
  return { ok: true, panelIds: [...new Set(panelIds)] }
}

/** What a clean finish closes and keeps among the agent's panels; pure. Inner panels come
 *  before the canvas holding them. */
export function planFinishCleanup(input: { actorId: string; panels: FinishPanel[]; keep: ReadonlySet<string>; boards: ReadonlyMap<string, BoardUse> }): { close: string[]; kept: Array<{ panelId: string; reason: KeptReason }> } {
  const byId = new Map(input.panels.map(panel => [panel.panelId, panel]))
  const depth = (panel: FinishPanel) => {
    let count = 0
    for (let at = panel.parentCanvasId, seen = new Set<string>(); at && !seen.has(at); at = byId.get(at)?.parentCanvasId) { seen.add(at); count++ }
    return count
  }
  const holding = new Set<string>()
  for (const id of input.keep) {
    for (let at = byId.get(id)?.parentCanvasId; at && !holding.has(at); at = byId.get(at)?.parentCanvasId) holding.add(at)
  }
  const close: FinishPanel[] = []
  const kept: Array<{ panelId: string; reason: KeptReason }> = []
  for (const panel of input.panels) {
    if (panel.creatorActorId !== input.actorId) continue
    if (input.keep.has(panel.panelId)) { kept.push({ panelId: panel.panelId, reason: 'deliverable' }); continue }
    if (holding.has(panel.panelId)) { kept.push({ panelId: panel.panelId, reason: 'holds-deliverable' }); continue }
    if (panel.type === 'kanban') {
      const use = panel.boardId ? input.boards.get(panel.boardId) : undefined
      if (!use?.own) { kept.push({ panelId: panel.panelId, reason: 'not-own-board' }); continue }
      if (use.retained) { kept.push({ panelId: panel.panelId, reason: 'kept-board' }); continue }
      if (use.unfinished) { kept.push({ panelId: panel.panelId, reason: 'unfinished-cards' }); continue }
    }
    close.push(panel)
  }
  return { close: close.sort((a, b) => depth(b) - depth(a)).map(panel => panel.panelId), kept }
}

/** Close the panels the agent opened for its work, keeping `deliverables`. */
export async function closeScratchPanels(deps: FinishDeps, actorId: string, deliverables: string[]): Promise<FinishCleanup> {
  const panels = [...deps.panels()]
  const open = new Set(panels.map(panel => panel.panelId))
  const keep = new Set([...deliverables, ...deps.earlierDeliverables()].filter(id => open.has(id)))
  const boards = new Map<string, BoardUse>()
  for (const panel of panels) {
    if (panel.creatorActorId !== actorId || panel.type !== 'kanban' || !panel.boardId || boards.has(panel.boardId)) continue
    const use = await deps.board(panel.boardId)
    if (use) boards.set(panel.boardId, use)
  }
  const plan = planFinishCleanup({ actorId, panels, keep, boards })
  const closed: string[] = []
  const kept = [...plan.kept]
  for (const panelId of plan.close) {
    let refusal: { code?: string } | undefined
    try { refusal = failed(await deps.close(panelId)) } catch { refusal = { code: 'close-unavailable' } }
    // Gone already: it closed with the canvas holding it.
    if (refusal?.code === 'no-such-panel') { closed.push(panelId); continue }
    if (refusal) kept.push({ panelId, reason: refusal.code ?? 'close-unavailable' })
    else closed.push(panelId)
  }
  const ids = (include: (panelId: string) => boolean) => new Set(panels.flatMap(panel =>
    panel.type === 'kanban' && panel.boardId && include(panel.panelId) ? [panel.boardId] : []))
  await deps.finishBoards?.(ids(id => keep.has(id)), ids(id => !closed.includes(id)))
  deps.rememberDeliverables(deliverables)
  return { closed, kept, deliverables }
}

/** The reply's account of a finish, for the agent: what closed and what stayed open, and why. */
export function finishSummary(cleanup: FinishCleanup, panels: FinishPanel[]): string {
  const label = (id: string) => {
    const panel = panels.find(candidate => candidate.panelId === id)
    return panel?.name || panel?.title || id
  }
  const reason = (code: KeptReason) => {
    switch (code) {
      case 'deliverable': return englishT('agent:finish.reason.deliverable')
      case 'holds-deliverable': return englishT('agent:finish.reason.holdsDeliverable')
      case 'kept-board': return englishT('agent:finish.reason.keptBoard')
      case 'unfinished-cards': return englishT('agent:finish.reason.unfinishedCards')
      case 'not-own-board': return englishT('agent:finish.reason.notOwnBoard')
      default: return code
    }
  }
  const closed = cleanup.closed.map(label).join(', ')
  const kept = cleanup.kept.map(item => `${label(item.panelId)} (${reason(item.reason)})`).join(', ')
  return [
    closed ? englishT('agent:finish.closed', { panels: closed }) : englishT('agent:finish.closedNone'),
    kept ? englishT('agent:finish.kept', { panels: kept }) : '',
  ].filter(Boolean).join(' ')
}
