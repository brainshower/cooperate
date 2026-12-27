import { recordJournalEvent } from '../journal/captureRuntime'
import { personEditEvent } from '../journal/interventions'
import { commentRemovalIndex } from '../nodes/comments'
import { actorChanges, recordSeen } from '../nodes/changes'
import { releaseHandoff } from '../nodes/release'
import fs from 'fs/promises'
import path from 'path'
import { randomBytes } from 'crypto'
import { stringify } from 'yaml'
import type { BoardCaller, BoardColumn, BoardConfig, BoardEventInput, BoardHistoryAction, BoardListEntry, BoardOperation, BoardOperationMap, BoardPosition, CardRecord, CardSummary } from '../../shared/boards'
import { isActorId } from '../../shared/actorIds'
import { writeTextAtomic } from '../writeJsonAtomic'
import type { WorkspaceBoardStore } from './boardRegistry'
import { openBoard, slugify, type BoardStore } from './boardStore'
import { validBlockedOn } from './cardFile'
import { appendHistory, readHistory } from './history'
import { badArgs, BoardError, failureOf, privateAccessError } from './errors'
import { DEFAULT_COLUMNS, namedColumns, templates } from './templates'
import { cleanDescription, DESCRIPTION_MAX } from '../../shared/descriptions'
import { t, englishT } from '../../shared/i18n'
export { BoardError } from './errors'
export { deriveCardTiming } from './history'

import { resolveReference, resolveDiscoverableReference } from '../nodes/resolve'
import { keyBetween, positionKeys, validatePosition, validateMoveSelection } from '../nodes/ordering'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { BRAND } from '../../shared/brand'
export { keyBetween } from '../nodes/ordering'
export function canRead(caller: BoardCaller, board: BoardConfig): boolean {
  return caller.actor.kind === 'human' || board.visibility === 'workspace' || board.owner === caller.actor.id || board.created_by === caller.actor.id || board.participants.includes(caller.actor.id)
}
const ownerVerbs = new Set(['release', 'assign', 'restore', 'invite', 'remove', 'rename', 'columnAdd', 'columnRename', 'columnRemove', 'columnReorder', 'settings', 'relocate', 'archiveBoard'])
// A voice selection covers work on the selected content, while membership,
// ownership and human-only operations still use their regular gates.
const selectionVerbs = new Set(['read', 'add', 'edit', 'move', 'reorder', 'link', 'unlink', 'setBlocked', 'archive', 'restore', 'comment', 'uncomment', 'rename', 'columnAdd', 'columnRename', 'columnReorder', 'columnRemove', 'settings', 'archiveBoard'])
const holderVerbs = new Set(['edit', 'move', 'reorder', 'link', 'unlink', 'setBlocked', 'archive'])
export function gate(caller: BoardCaller, store: BoardStore, verb: string, card?: CardSummary | CardRecord, allowArchived = false, workspace?: WorkspaceBoardStore, columnId?: string) {
  const board = store.read().board
  const selected = selectionVerbs.has(verb) && caller.selectedBoard?.(board.id, card?.id, card ? card.status : columnId)
  if (!selected && !canRead(caller, board)) throw privateAccessError('board', board)
  const holder = card?.assignee ?? board.owner
  const holderName = workspace?.resolveActor?.(holder)?.displayName ?? holder
  const human = caller.actor.kind === 'human'; const owner = board.owner === caller.actor.id
  if (['delete', 'deleteBoard'].includes(verb) && !human) throw new BoardError('human-only', englishT('boards:operations.humanOnly', { action: String(verb) }))
  if (verb === 'read' || verb === 'join') return board
  if (!human && !owner && !selected) {
    if (!board.participants.includes(caller.actor.id)) throw new BoardError('not-participant', englishT('boards:operations.participationRequired', { actor: String(caller.actor.displayName), board: String(board.name), cliCommand: String(BRAND.pinned.cliCommand) }))
    if (ownerVerbs.has(verb)) throw new BoardError('owner-only', englishT('boards:operations.ownerOnly', { action: String(verb) }))
    if (holderVerbs.has(verb) && card?.assignee !== caller.actor.id) throw new BoardError('not-card-holder', englishT('boards:operations.cardHeld', { card: String(card?.id), holder: String(card?.assignee ? holderName : 'none'), verb: String(verb) }))
  }
  if (board.archived_at && !allowArchived) badArgs({ key: 'boards:errors.board.archived', params: { name: board.name } })
  return board
}
export function resolveBoardFor(caller: BoardCaller, store: WorkspaceBoardStore, reference: string, selectedColumn?: string): BoardStore {
  const records = store.list().map(found => ({ ...found.read().board, title: found.read().board.name, path: found.folder, store: found }))
  return resolveDiscoverableReference(reference, records, board => canRead(caller, board) || !!caller.selectedBoard?.(board.id, undefined, selectedColumn), 'board', /^brd_[0-9a-f]{6}$/).store
}
function boardFor(caller: BoardCaller, store: WorkspaceBoardStore, board: string, verb: string, allowArchived = false, selectedColumn?: string) {
  const found = resolveBoardFor(caller, store, board, selectedColumn)
  gate(caller, found, verb, undefined, allowArchived, store, selectedColumn)
  return found
}
function cardFor(caller: BoardCaller, store: WorkspaceBoardStore, card: string, verb: string) {
  const found = store.resolveCard(card); const record = found.read().cards.find((candidate) => candidate.id === card)!
  gate(caller, found, verb, record, false, store); return { found, record }
}
async function checkedWrite(caller: BoardCaller, workspace: WorkspaceBoardStore, board: BoardStore, verb: string, id: string, mutate: Parameters<BoardStore['write']>[1], history: Parameters<BoardStore['write']>[2], clearsEscalation = false) {
  // REQ-034: only an owner/human resolution clears an escalation's blocked state.
  // GAP-046: the human clearing the escalation's Interrupt counts as clearing it.
  const resolving = (['assign', 'move', 'setBlocked', 'remove'].includes(verb) || clearsEscalation)
    && (caller.actor.kind === 'human' || board.read().board.owner === caller.actor.id)
  const events = resolving ? (await readHistory(board)).filter(row => row.card === id && ['escalation-raised', 'escalation-resolved'].includes(row.action)) : []
  const escalated = events.at(-1)?.action === 'escalation-raised'
  let resolution: 'reassigned' | 'moved' | 'cleared' | undefined
  return board.write(id, (current) => {
    if (workspace.resolveCard(id) !== board) badArgs({ key: 'boards:errors.board.moved' })
    gate(caller, board, verb, current, verb === 'interruptResolution', workspace)
    const next = mutate(current)
    if (escalated && current.blocked_on !== null && (verb !== 'setBlocked' || next.blocked_on === null)) {
      resolution = verb === 'assign' || verb === 'remove' ? 'reassigned' : verb === 'move' ? 'moved' : 'cleared'
      next.blocked_on = null
      next.last_activity_at = now(workspace)
    }
    return next
  }, card => {
    const base = typeof history === 'function' ? history(card) : history
    const rows = Array.isArray(base) ? base : [base]
    return resolution ? [...rows, event(caller, 'escalation-resolved', { card: id, by: caller.actor.id, outcome: resolution }),
      ...(rows.some(row => row.action === 'blocked-cleared') ? [] : [event(caller, 'blocked-cleared', { card: id })])] : rows
  })
}
function event(caller: BoardCaller, action: BoardHistoryAction, fields: Record<string, unknown> = {}): BoardEventInput { return { actor: caller.actor.id, action, ...fields } }
function actorId(store: WorkspaceBoardStore, reference: string): string {
  if (!store.resolveActor) return reference
  const actor = store.resolveActor(reference)
  if (!actor) throw new BoardError('no-such-actor', { key: 'boards:errors.notFound.actor', params: { reference } })
  return actor.id
}
function now(store: WorkspaceBoardStore) { return new Date(store.clock()).toISOString() }
function column(board: BoardConfig, name?: string): BoardColumn {
  const sorted = [...board.columns].sort((a, b) => a.order - b.order)
  let found: BoardColumn | undefined
  try { found = name === undefined ? sorted[0] : sorted.find(candidate => candidate.id === name) ?? resolveReference(name, sorted.map(candidate => ({ ...candidate, title: candidate.name, path: `${board.name}/${candidate.name}` })), 'column', /^col_[0-9a-f]{6}$/) }
  catch (error) { if (!(error instanceof BoardError) || error.code !== 'no-such-column') throw error }
  if (!found) throw new BoardError('no-such-column', { key: 'boards:errors.column.missing', params: { column: String(name), board: board.name } })
  return found
}
function positionKey(store: BoardStore, status: string, position: BoardPosition = 'bottom', exclude?: string, actor = 'system:cate') {
  const cards = store.read().cards.filter((card) => !card.archived_at && card.status === status && card.id !== exclude).sort((a, b) => a.order < b.order ? -1 : 1)
  const index = position === 'top' ? 0 : position === 'bottom' ? cards.length : position - 1
  if (!Number.isInteger(index) || index < 0 || index > cards.length) badArgs({ key: 'boards:errors.ordering.positionRange', params: { max: cards.length + 1 } })
  return keyBetween(cards[index - 1]?.order, cards[index]?.order, actor)
}
async function withLocks<T>(caller: BoardCaller, store: WorkspaceBoardStore, resources: string[], fn: () => Promise<T>): Promise<T> {
  const sorted = [...new Set(resources)].sort()
  const run = async (index: number): Promise<T> => {
    if (index === sorted.length) return fn()
    const resource = sorted[index]
    return store.operationMutex.run(resource, async () => {
      const holder = { actorId: caller.actor.id, sessionKey: caller.sessionKey, displayName: caller.actor.displayName, kind: caller.actor.kind }
      const existing = store.locks.list({ resource }).find((lock) => lock.holderActorId === holder.actorId && lock.sessionKey === holder.sessionKey)
      const lock = await store.locks.acquire(resource, holder, { waitSeconds: 60 })
      try { return await run(index + 1) } finally { if (!existing) store.locks.release(lock.id, holder) }
    })
  }
  return run(0)
}
async function structure<T>(caller: BoardCaller, store: WorkspaceBoardStore, board: BoardStore, fn: () => Promise<T>) { return withLocks(caller, store, [`board:${board.read().board.id}`], async () => {
  if (store.resolveBoard(board.read().board.id) !== board) badArgs({ key: 'boards:errors.board.moved' })
  return fn()
}) }
function startClock(card: CardRecord, board: BoardConfig, at: string) {
  const target = column(board, card.status)
  if (!card.work_started_at && (card.assignee !== null || (target.id !== column(board).id && !target.terminal))) card.work_started_at = at
}
/** Compact board context for results the chat renders without another lookup. */
function boardSummary(board: BoardStore): { id: string; name: string; columns: BoardColumn[] } { const config = board.read().board; return { id: config.id, name: config.name, columns: config.columns } }
/** Best display name for an actor id: the workspace actor resolver's name, else the id. */
function actorName(store: WorkspaceBoardStore, id: string): string { return store.resolveActor?.(id)?.displayName ?? id }
function success(store: WorkspaceBoardStore, board: BoardStore, card?: CardRecord | null) { return { ok: true as const, board: store.record(board), ...(card !== undefined ? { card } : {}) } }
export type ParticipantVia = 'invite' | 'assignment' | 'join-accepted' | 'inherited' | 'worker-created' | 'parent-list'
async function addParticipant(caller: BoardCaller, store: WorkspaceBoardStore, board: BoardStore, actor: string, via: ParticipantVia) {
  if (board.read().board.participants.includes(actor)) {
    if (via === 'invite') throw new BoardError('already-participant', { key: 'boards:errors.participant.already', params: { name: store.resolveActor?.(actor)?.displayName ?? actor } })
    return
  }
  await structure(caller, store, board, async () => {
    gate(caller, board, via === 'assignment' && actor === caller.actor.id ? 'next' : 'invite', undefined, false, store)
    if (board.read().board.participants.includes(actor)) return
    await board.writeBoard((current) => ({ ...current, participants: [...current.participants, actor] }), event(caller, 'participant-added', { actor, via }))
  })
}

async function moveCards(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['move'], verb = 'move'): Promise<{ ok: true; board: ReturnType<WorkspaceBoardStore['record']>; card?: CardRecord; cards?: CardRecord[]; moves: Array<{ card: string; from: string; to: string }> }> {
  const ids = args.cards ?? [args.card!]
  if (new Set(ids).size !== ids.length) badArgs('Move selectors must resolve to distinct cards')
  const found = cardFor(caller, store, ids[0], verb).found
  for (const id of ids) if (cardFor(caller, store, id, verb).found !== found) badArgs('Group moves must stay within one board')
  return store.operationMutex.run(`order:${found.read().board.id}`, async () => {
    let moves: Array<{ card: string; from: string; to: string }> = []
    const cards = await found.writeMany(ids, async (current, config, siblings) => {
      for (const card of current) {
        if (store.resolveCard(card.id) !== found) badArgs({ key: 'boards:errors.board.moved' })
        gate(caller, found, verb, card, false, store)
      }
      if (args.column === undefined && current.some(card => card.status !== current[0].status)) badArgs('Mixed columns require a destination column')
      const to = args.column === undefined ? current[0].status : column(config, args.column).id
      const orders = positionKeys(siblings.filter(card => card.status === to).map(card => ({ ...card, hidden: !!card.archived_at })), ids, args.position, caller.actor.id)
      const resolving = caller.actor.kind === 'human' || config.owner === caller.actor.id
      const history = resolving ? await readHistory(found) : []
      const events: BoardEventInput[] = []
      const at = now(store)
      moves = current.map(card => ({ card: card.id, from: card.status, to }))
      const next = current.map((card, index) => {
        const moved = card.status !== to
        const value = { ...card, status: to, order: orders[index], last_activity_at: at, entered_column_at: moved ? at : card.entered_column_at }
        if (moved) startClock(value, config, at)
        events.push(event(caller, moved ? 'card-moved' : 'card-reordered', { card: card.id, ...(moved ? { from: card.status, to } : {}), order: value.order }))
        const escalated = history.filter(row => row.card === card.id && ['escalation-raised', 'escalation-resolved'].includes(row.action)).at(-1)?.action === 'escalation-raised'
        if (moved && resolving && escalated && card.blocked_on !== null) {
          value.blocked_on = null
          events.push(event(caller, 'escalation-resolved', { card: card.id, by: caller.actor.id, outcome: 'moved' }), event(caller, 'blocked-cleared', { card: card.id }))
        }
        return value
      })
      return { cards: next, events }
    })
    return { ok: true as const, board: store.record(found), ...(args.cards ? { cards } : { card: cards[0] }), moves }
  })
}

const candidateChanged = Symbol('candidate changed')
const operations = {
  async create(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['create']) {
    if (args.columns && args.template) badArgs('columns and template are mutually exclusive')
    const template = args.template === undefined ? undefined : templates[args.template as keyof typeof templates]
    if (args.template && !template) throw new BoardError('template-unknown', englishT('boards:operations.unknownTemplate', { template: String(args.template), choices: String(Object.keys(templates).join(', ')) }))
    const slug = slugify(args.name)
    if (args.columns && new Set(args.columns.map(slugify)).size !== args.columns.length) badArgs('Column names must have distinct ids')
    const folder = store.resolvePath(args.at ?? (caller.actor.kind === 'human' ? slug : `${PROJECT_DIR}/boards/${slug}`))
    if (await store.checkFolder(folder, true)) return operations.open(caller, store, { path: folder })
    const definitions: Array<{ name: string; terminal?: boolean }> = args.columns?.map((name, index, all) => ({ name, ...(index === all.length - 1 ? { terminal: true } : {}) })) ?? namedColumns(template?.columns ?? DEFAULT_COLUMNS)
    const columns = definitions.map((definition, order) => ({ ...definition, id: slugify(definition.name), order }))
    if (new Set(columns.map((entry) => entry.id)).size !== columns.length) badArgs('Column names must have distinct ids')
    const description = cleanDescription(args.description)
    const at = now(store); const config: BoardConfig = {
      ...(args.temporary && caller.actor.kind === 'agent' && store.storageClass(folder) === 'scratch' ? { temporary: true } : {}),
      id: `brd_${randomBytes(3).toString('hex')}`, name: args.name, slug, owner: caller.actor.id, created_by: caller.actor.id, created_at: at, updated_at: at, archived_at: null, visibility: args.visibility ?? (store.storageClass(folder) === 'scratch' ? 'private' : 'workspace'), visibility_explicit: args.visibility !== undefined, participants: [], stalled_after_minutes: 5, long_running_after_minutes: 60, columns, ...(description ? { description } : {}) }
    await writeTextAtomic(path.join(folder, 'board.yaml'), stringify(config, { lineWidth: 0 }))
    await appendHistory(folder, event(caller, 'board-created'), store.clock)
    const board = await store.register(folder); return success(store, board)
  },
  async open(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['open']) {
    const folder = store.resolvePath(args.path)
    // Check visibility before registering an existing folder in the workspace index.
    const probe = await openBoard(folder, { clock: store.clock, logger: store.logger })
    try { gate(caller, probe, 'read') } finally { await probe.close() }
    const board = await store.register(folder); return success(store, board)
  },
  async list(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['list']) { const boards: BoardListEntry[] = store.list().map(found => { const board = store.record(found); if (!canRead(caller, board)) return { id: board.id, name: board.name, visibility: board.visibility, archived_at: board.archived_at, access: 'request-required' }; return { ...board, access: board.owner === caller.actor.id || board.participants.includes(caller.actor.id) ? 'participant' : 'readable' } }); return { boards: boards.filter(board => args.archived || !board.archived_at) } },
  async show(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['show']) {
    const board = boardFor(caller, store, args.board, 'read', false, args.column); const snapshot = store.snapshot(board.read().board.id)
    const selected = args.column === 'archived' ? [] : args.column ? snapshot.columns.filter((entry) => entry.column.id === column(snapshot.board, args.column).id) : snapshot.columns
    const columns = selected.map(entry => ({ column: entry.column, cards: entry.cards }))
    if (!args.column || args.column === 'archived') columns.push({ column: { id: 'archived', name: 'Archived', order: Number.MAX_SAFE_INTEGER }, cards: snapshot.archived })
    return { board: snapshot.board, columns }
  },
  async readCard(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['readCard']) { const { found } = cardFor(caller, store, args.card, 'read'); return { card: await found.readCard(args.card), board: boardSummary(found) } },
  async history(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['history']) { const board = boardFor(caller, store, args.board, 'read'); return { events: await readHistory(board, args), board: boardSummary(board) } },
  async changes(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['changes']) {
    const found = boardFor(caller, store, args.board, 'read')
    const delta = await actorChanges(found.folder, caller.actor.id, args)
    const ids = new Set(delta.events.map(event => event.card))
    return { ok: true as const, ...delta, cards: found.read().cards.filter(card => ids.has(card.id)), board: boardSummary(found) }
  },
  async release(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['release']) {
    const found = boardFor(caller, store, args.board, 'release')
    if (!store.handoff) throw new BoardError('owner-required', { key: 'boards:errors.owner.required' })
    const result = await releaseHandoff({ ...args, kind: 'board', folder: found.folder, config: found.read().board, actor: caller.actor.id, records: found.read().cards,
      clock: store.clock, append: event => found.appendEvent(event), replaceOwner: async (owner, role, model) => {
        await found.writeBoard(board => ({ ...board, owner, owner_role: role, owner_model: model, participants: [...new Set([...board.participants, owner])] }), null)
      } }, store.handoff)
    return { ...result, board: store.record(found) }
  },
  async seen(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['seen']) {
    const found = boardFor(caller, store, args.board, 'seen')
    await recordSeen(found.folder, caller.actor.id, args.id, event => found.appendEvent(event))
    return success(store, found)
  },
  async add(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['add']) {
    const board = boardFor(caller, store, args.board, 'add', false, args.column)
    positionKey(board, column(board.read().board, args.column).id, args.position)
    if (args.assign) { gate(caller, board, 'assign'); args = { ...args, assign: actorId(store, args.assign) }; await addParticipant(caller, store, board, args.assign!, 'assignment') }
    return store.operationMutex.run(`order:${board.read().board.id}`, async () => {
      gate(caller, board, 'add', undefined, false, store, args.column); if (args.assign) gate(caller, board, 'assign', undefined, false, store)
      const at = now(store); const config = board.read().board
      const selected = caller.selectedBoard?.(config.id, undefined, args.column)
      const assignee = args.assign ?? (caller.actor.kind === 'agent' && config.owner !== caller.actor.id && !selected ? caller.actor.id : null)
      const card: CardRecord = { id: `crd_${randomBytes(3).toString('hex')}`, title: args.title, status: column(config, args.column).id, order: '', assignee, blocks: [], waits_for: [], blocked_on: null, linked_interrupts: [], created_at: at, updated_at: at, work_started_at: null, entered_column_at: at, last_activity_at: at, archived_at: null, description: args.description ?? '', comments: [], filename: '' }
      card.order = positionKey(board, card.status, args.position, undefined, caller.actor.id); startClock(card, config, at)
      return success(store, board, await board.add(card, event(caller, 'card-created', { card: card.id, status: card.status, blocked_on: null })))
    })
  },
  async edit(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['edit']) {
    const { found } = cardFor(caller, store, args.card, 'edit'); const { card: id, ...fields } = args
    let previous: { title?: string; description?: string } = {}
    const card = await checkedWrite(caller, store, found, 'edit', id, (current) => {
      previous = {}
      if (fields.title !== undefined && fields.title !== current.title) previous.title = current.title
      if (fields.description !== undefined && fields.description !== current.description) previous.description = current.description
      return { ...current, ...fields }
    }, event(caller, 'card-edited', { card: id, fields: Object.keys(fields) }))
    const changed = Object.keys(previous).length > 0
    if (changed && card.assignee) {
      const captured = personEditEvent(store.workspaceId, 'card', caller.actor, store.resolveActor?.(card.assignee))
      if (captured) recordJournalEvent(captured)
    }
    return { ...success(store, found, card), ...(changed ? { previous } : {}) }
  },
  move: moveCards,
  async reorder(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['reorder']) {
    return moveCards(caller, store, { card: args.card, position: args.position }, 'reorder')
  },
  async assign(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['assign']) {
    const { found } = cardFor(caller, store, args.card, 'assign')
    args = { ...args, actor: args.actor === null ? null : actorId(store, args.actor) }
    if (args.actor) await addParticipant(caller, store, found, args.actor, 'assignment')
    return withLocks(caller, store, [`card:${args.card}`], async () => {
      let from: string | null = null; let columnFrom = ''
      const card = await checkedWrite(caller, store, found, 'assign', args.card, (current) => { from = current.assignee; columnFrom = current.status; const next = { ...current, assignee: args.actor, last_activity_at: now(store) }; startClock(next, found.read().board, now(store)); return next }, () => event(caller, 'card-assigned', { card: args.card, from, to: args.actor, columnFrom }))
      return { ...success(store, found, card), assignee: args.actor ? { id: args.actor, name: actorName(store, args.actor) } : null }
    })
  },
  async uncomment(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['uncomment']) {
    const { found } = cardFor(caller, store, args.card, 'uncomment')
    let index = args.index
    let timestamp: string | undefined
    const card = await checkedWrite(caller, store, found, 'uncomment', args.card, current => {
      index = commentRemovalIndex(current.comments, args.index, args.timestamp, args.author, args.text)
      const comments = [...current.comments]
      timestamp = comments.splice(index, 1)[0].timestamp
      return { ...current, comments, last_activity_at: now(store) }
    }, () => event(caller, 'comment-removed', { card: args.card, index, timestamp }))
    return success(store, found, card)
  },
  async comment(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['comment']) {
    const { found } = cardFor(caller, store, args.card, 'comment')
    return success(store, found, await checkedWrite(caller, store, found, 'comment', args.card, (current) => ({ ...current, last_activity_at: now(store), comments: [...current.comments, { text: args.text, author: caller.actor.id, timestamp: now(store) }] }), (card) => event(caller, 'comment-added', { card: args.card, index: card.comments.length - 1 })))
  },
  async link(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['link']) { return edge(caller, store, args, false) },
  async unlink(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['unlink']) { return edge(caller, store, args, true) },
  async setBlocked(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['setBlocked']) {
    const { found } = cardFor(caller, store, args.card, 'setBlocked')
    return success(store, found, await checkedWrite(caller, store, found, 'setBlocked', args.card, (current) => ({ ...current, blocked_on: args.blockedOn }), event(caller, args.blockedOn === null ? 'blocked-cleared' : 'blocked-set', { card: args.card, ...(args.blockedOn === null ? {} : { blocked_on: args.blockedOn }) })))
  },
  async archive(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['archive']) {
    const { found, record } = cardFor(caller, store, args.card, 'archive'); if (record.archived_at) badArgs({ key: 'boards:errors.card.alreadyArchived', params: { card: args.card } })
    return success(store, found, await checkedWrite(caller, store, found, 'archive', args.card, (current) => { if (current.archived_at) badArgs({ key: 'boards:errors.card.alreadyArchived', params: { card: args.card } }); return { ...current, archived_at: now(store) } }, event(caller, 'card-archived', { card: args.card })))
  },
  async restore(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['restore']) {
    const { found, record } = cardFor(caller, store, args.card, 'restore'); if (!record.archived_at) badArgs({ key: 'boards:errors.card.notArchived', params: { card: args.card } })
    return store.operationMutex.run(`order:${found.read().board.id}`, async () => {
      const { record } = cardFor(caller, store, args.card, 'restore'); if (!record.archived_at) badArgs({ key: 'boards:errors.card.notArchived', params: { card: args.card } })
      const config = found.read().board; const to = config.columns.some((entry) => entry.id === record.status) ? record.status : column(config).id
      const order = positionKey(found, to, 'bottom', args.card, caller.actor.id)
      return success(store, found, await checkedWrite(caller, store, found, 'restore', args.card, (current) => { if (!current.archived_at) badArgs({ key: 'boards:errors.card.notArchived', params: { card: args.card } }); return { ...current, archived_at: null, status: to, order, ...(to !== current.status ? { entered_column_at: now(store) } : {}) } }, event(caller, 'card-restored', { card: args.card, to })))
    })
  },
  async delete(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['delete']) {
    const { found, record } = cardFor(caller, store, args.card, 'delete'); if (!record.filename.startsWith('archived/')) badArgs({ key: 'boards:errors.card.archiveBeforeDelete', params: { card: args.card } })
    return store.operationMutex.run(`order:${found.read().board.id}`, async () => {
      const { record } = cardFor(caller, store, args.card, 'delete'); if (!record.archived_at) badArgs({ key: 'boards:errors.card.archiveBeforeDelete', params: { card: args.card } })
      await found.deleteCard(args.card, event(caller, 'card-deleted', { card: args.card })); return success(store, found)
    })
  },
  async next(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['next']) {
    const board = boardFor(caller, store, args.board, 'next'); const status = column(board.read().board, args.column).id
    while (true) {
      const candidate = board.read().cards.filter((card) => !card.archived_at && card.status === status && card.assignee === null).sort((a, b) => a.order < b.order ? -1 : 1)[0]
      if (!candidate) return { card: null, board: boardSummary(board) }
      const claimed = await withLocks(caller, store, [`card:${candidate.id}`], async () => {
        const current = await board.readCard(candidate.id)
        gate(caller, board, 'next', current, false, store)
        if (current.assignee !== null || current.archived_at || current.status !== status) return null
        await addParticipant(caller, store, board, caller.actor.id, 'assignment')
        return checkedWrite(caller, store, board, 'next', candidate.id, (fresh) => { if (fresh.assignee !== null || fresh.archived_at || fresh.status !== status) throw candidateChanged; const next = { ...fresh, assignee: caller.actor.id, last_activity_at: now(store) }; startClock(next, board.read().board, now(store)); return next }, event(caller, 'card-assigned', { card: candidate.id, from: null, to: caller.actor.id, columnFrom: status }))
      }).catch(error => { if (error === candidateChanged) return null; throw error })
      if (claimed) return { card: claimed, board: boardSummary(board) }
    }
  },
  async invite(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['invite']) { const board = boardFor(caller, store, args.board, 'invite'); args = { ...args, actor: actorId(store, args.actor) }; await addParticipant(caller, store, board, args.actor, 'invite'); return success(store, board) },
  async remove(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['remove']) {
    const board = boardFor(caller, store, args.board, 'remove')
    args = { ...args, actor: actorId(store, args.actor) }
    return structure(caller, store, board, async () => { gate(caller, board, 'remove', undefined, false, store);
      for (const card of board.read().cards.filter((card) => card.assignee === args.actor)) await checkedWrite(caller, store, board, 'remove', card.id, (current) => ({ ...current, assignee: null, last_activity_at: now(store) }), event(caller, 'card-assigned', { card: card.id, from: args.actor, to: null }))
      await board.writeBoard((current) => ({ ...current, participants: current.participants.filter((id) => id !== args.actor) }), event(caller, 'participant-removed', { actor: args.actor })); return success(store, board)
    })
  },
  async join(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['join']) {
    const board = store.resolveBoard(args.board); if (board.read().board.archived_at) badArgs({ key: 'boards:errors.board.archived', params: { name: board.read().board.name } })
    if (board.read().board.participants.includes(caller.actor.id) || board.read().board.owner === caller.actor.id) throw new BoardError('already-participant', { key: 'boards:errors.participant.already', params: { name: caller.actor.displayName } })
    if (!store.requestJoin) badArgs('Join requests are unavailable')
    return store.operationMutex.run(`join:${board.read().board.id}:${caller.actor.id}`, async () => { if (board.read().board.archived_at) badArgs('Board is archived'); if (board.read().board.participants.includes(caller.actor.id) || board.read().board.owner === caller.actor.id) throw new BoardError('already-participant', englishT('boards:operations.alreadyParticipant')); const result = await store.requestJoin!(caller, store.record(board), args.narrative); if (!result.existing) await board.appendEvent(event(caller, 'participant-requested', { actor: caller.actor.id, interrupt: result.interruptId })); return { interruptId: result.interruptId } })
  },
  async rename(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['rename']) {
    const board = boardFor(caller, store, args.board, 'rename'); return structure(caller, store, board, async () => { gate(caller, board, 'rename', undefined, false, store); const from = board.read().board.name; await board.writeBoard((current) => ({ ...current, name: args.name }), event(caller, 'board-renamed', { from, to: args.name })); return success(store, board) })
  },
  async columnAdd(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['columnAdd']) {
    const board = boardFor(caller, store, args.board, 'columnAdd'); return structure(caller, store, board, async () => { gate(caller, board, 'columnAdd', undefined, false, store);
      const config = board.read().board; const id = slugify(args.name); if (config.columns.some((entry) => entry.id === id)) badArgs({ key: 'boards:errors.column.exists', params: { name: args.name } })
      const columns = [...config.columns].sort((a, b) => a.order - b.order); const index = args.after ? columns.findIndex((entry) => entry.id === column(config, args.after).id) + 1 : columns.length
      columns.splice(index, 0, { id, name: args.name, order: index, ...(args.wip ? { wip_limit: args.wip } : {}), ...(args.terminal ? { terminal: true } : {}) })
      await board.writeBoard((current) => ({ ...current, columns: columns.map((entry, order) => ({ ...entry, order })) }), event(caller, 'column-added', { column: id })); return success(store, board)
    })
  },
  async columnReorder(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['columnReorder']) {
    const board = boardFor(caller, store, args.board, 'columnReorder')
    return structure(caller, store, board, () => store.operationMutex.run(`order:${board.read().board.id}`, async () => {
      gate(caller, board, 'columnReorder', undefined, false, store)
      const current = board.read().board.columns
      const from = [...current].sort((a, b) => a.order - b.order).map(column => column.id)
      if (args.columns.length !== from.length || new Set(args.columns).size !== from.length || args.columns.some(id => !from.includes(id))) badArgs({ key: 'boards:errors.column.orderStale' })
      const columns = args.columns.map((id, order) => ({ ...current.find(column => column.id === id)!, order }))
      await board.writeBoard(value => ({ ...value, columns }), event(caller, 'column-reordered', { from, to: args.columns }))
      return success(store, board)
    }))
  },
  async columnRename(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['columnRename']) {
    const board = boardFor(caller, store, args.board, 'columnRename', false, args.column); return structure(caller, store, board, async () => { gate(caller, board, 'columnRename', undefined, false, store, args.column); const target = column(board.read().board, args.column); await board.writeBoard((current) => ({ ...current, columns: current.columns.map((entry) => entry.id === target.id ? { ...entry, name: args.name } : entry) }), event(caller, 'column-renamed', { column: target.id, from: target.name, to: args.name })); return success(store, board) })
  },
  async columnRemove(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['columnRemove']) {
    const board = boardFor(caller, store, args.board, 'columnRemove', false, args.column); return structure(caller, store, board, () => store.operationMutex.run(`order:${board.read().board.id}`, async () => { gate(caller, board, 'columnRemove', undefined, false, store, args.column);
      const config = board.read().board; const target = column(config, args.column); const count = board.read().cards.filter((card) => !card.archived_at && card.status === target.id).length
      if (count) badArgs({ key: 'boards:errors.column.notEmpty', params: { name: target.name, count } }); if (config.columns.length === 1) badArgs({ key: 'boards:errors.column.lastOne' })
      await board.writeBoard((current) => ({ ...current, columns: current.columns.filter((entry) => entry.id !== target.id) }), event(caller, 'column-removed', { column: target.id })); return success(store, board)
    }))
  },
  async settings(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['settings']) {
    // Changing visibility still requires the board's ordinary authority.
    const access = args.visibility === undefined ? caller : { ...caller, selectedBoard: undefined }
    const board = boardFor(access, store, args.board, 'settings', args.unarchive === true)
    return structure(caller, store, board, async () => { gate(access, board, 'settings', undefined, args.unarchive === true, store);
      const fields: Partial<BoardConfig> = {}
      if (args.stalledAfter !== undefined) fields.stalled_after_minutes = args.stalledAfter
      if (args.longRunningAfter !== undefined) fields.long_running_after_minutes = args.longRunningAfter
      if (args.visibility !== undefined) { fields.visibility = args.visibility; fields.visibility_explicit = true }
      if (args.unarchive) fields.archived_at = null
      if (args.keep || args.unarchive) fields.temporary = false
      const description = args.description === undefined ? undefined : cleanDescription(args.description)
      if (args.description !== undefined) fields.description = description
      await board.writeBoard((current) => { const next = { ...current, ...fields }; if (args.description !== undefined && !description) delete next.description; return next }, event(caller, 'board-settings-changed', { fields: Object.keys(fields) })); return success(store, board)
    })
  },
  async relocate(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['relocate']) {
    const board = boardFor(caller, store, args.board, 'relocate'); const folder = store.resolvePath(args.path)
    if (folder === board.folder) return success(store, board)
    const relative = path.relative(board.folder, folder); if (!relative.startsWith('..') && !path.isAbsolute(relative)) badArgs({ key: 'boards:errors.board.relocateInside' })
    await store.checkFolder(folder, false)
    return structure(caller, store, board, async () => { gate(caller, board, 'relocate', undefined, false, store);
      const before = store.record(board); await store.detach(before.id)
      try { await fs.rename(board.folder, folder) } catch (error) { await store.register(board.folder); throw error }
      const moved = await store.register(folder)
      const visibility = args.visibility ?? (before.visibility_explicit ? before.visibility : store.storageClass(folder) === 'scratch' ? 'private' : 'workspace')
      await moved.writeBoard((current) => ({ ...current, visibility, visibility_explicit: args.visibility !== undefined || current.visibility_explicit }), event(caller, 'board-relocated', { from: before.path, to: path.relative(store.workspacePath, folder), visibility }))
      return success(store, moved)
    })
  },
  async archiveBoard(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['archiveBoard']) {
    const board = boardFor(caller, store, args.board, 'archiveBoard')
    return structure(caller, store, board, async () => { gate(caller, board, 'archiveBoard', undefined, false, store); await board.writeBoard((current) => { if (current.archived_at) badArgs({ key: 'boards:errors.board.alreadyArchived', params: { board: args.board } }); return { ...current, archived_at: now(store) } }, null); const record = store.record(board); await appendHistory(path.join(store.workspacePath, PROJECT_DIR, 'boards'), event(caller, 'board-archived', { board: record.id, name: record.name, path: record.path }), store.clock); store.lifecycle(record.id, 'archived'); return success(store, board) })
  },
  async deleteBoard(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['deleteBoard']) {
    const board = boardFor(caller, store, args.board, 'deleteBoard', true)
    return structure(caller, store, board, async () => {
      gate(caller, board, 'deleteBoard', undefined, true, store)
      const record = store.record(board)
      if (!record.archived_at) badArgs({ key: 'boards:errors.board.archiveBeforeDelete', params: { name: record.name } })
      await store.detach(record.id)
      try {
        await fs.rm(board.folder, { recursive: true })
      } catch (error) {
        // Keep an intact archived board available in Manage Boards after a failed delete.
        await store.register(board.folder).catch(() => undefined)
        throw error
      }
      await store.detach(record.id, true)
      await appendHistory(path.join(store.workspacePath, PROJECT_DIR, 'boards'), event(caller, 'board-deleted', { board: record.id, name: record.name, path: record.path }), store.clock); store.lifecycle(record.id, 'deleted'); return { ok: true as const }
    })
  },
}
async function edge(caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap['link'], remove: boolean) {
  const verb = remove ? 'unlink' : 'link'
  const { found } = cardFor(caller, store, args.card, verb)
  const otherId = args.blocks ?? args.waitsFor!
  const other = cardFor(caller, store, otherId, 'comment')
  if (other.found !== found || args.card === otherId) badArgs('Edges require two different cards on the same board')
  const sourceId = args.blocks ? args.card : otherId
  const targetId = args.blocks ? otherId : args.card
  return withLocks(caller, store, [`card:${sourceId}`, `card:${targetId}`], async () => {
    const cards = await found.writeMany([sourceId, targetId], async ([source, target]) => {
      // Recheck both targets together, after taking the locks and before either write.
      if (store.resolveCard(source.id) !== found || store.resolveCard(target.id) !== found) {
        badArgs({ key: 'boards:errors.board.moved' })
      }
      gate(caller, found, verb, source.id === args.card ? source : target, false, store)
      gate(caller, found, 'comment', source.id === otherId ? source : target, false, store)
      if (!remove && (target.blocks.includes(sourceId) || source.waits_for.includes(targetId))) badArgs('This edge creates a direct cycle')
      const update = (ids: string[], id: string) => remove ? ids.filter(value => value !== id) : [...new Set([...ids, id])]
      const action = remove ? 'card-unlinked' : 'card-linked'
      const at = now(store)
      return {
        cards: [
          { ...source, blocks: update(source.blocks, targetId), last_activity_at: at },
          { ...target, waits_for: update(target.waits_for, sourceId), last_activity_at: at },
        ],
        events: [
          event(caller, action, { card: sourceId, kind: 'blocks', other: targetId }),
          event(caller, action, { card: targetId, kind: 'waitsFor', other: sourceId }),
        ],
      }
    })
    const card = cards.find(value => value.id === args.card)!
    const linked = cards.find(value => value.id === otherId)!
    return { ...success(store, found, card), other: { id: linked.id, title: linked.title } }
  })
}

const required: Record<BoardOperation, string[]> = {
  create: ['name'], open: ['path'], list: [], show: ['board'], add: ['board', 'title'], edit: ['card'], move: [], reorder: ['card', 'position'], assign: ['card', 'actor'], comment: ['card', 'text'], uncomment: ['card', 'index'], link: ['card'], unlink: ['card'], setBlocked: ['card', 'blockedOn'], archive: ['card'], restore: ['card'], delete: ['card'], next: ['board'], relocate: ['board', 'path'], invite: ['board', 'actor'], remove: ['board', 'actor'], join: ['board', 'narrative'], rename: ['board', 'name'], columnAdd: ['board', 'name'], columnRename: ['board', 'column', 'name'], columnRemove: ['board', 'column'], columnReorder: ['board', 'columns'], settings: ['board'], archiveBoard: ['board'], deleteBoard: ['board'], readCard: ['card'], history: ['board'], changes: ['board'], release: ['board'], seen: ['board', 'id'],
}
const allowed: Record<BoardOperation, string[]> = {
  create: ['name', 'columns', 'template', 'at', 'visibility', 'description', 'temporary'], open: ['path'], list: ['archived'], show: ['board', 'column'], add: ['board', 'title', 'column', 'assign', 'position', 'description'], edit: ['card', 'title', 'description'], move: ['card', 'cards', 'column', 'position'], reorder: ['card', 'position'], assign: ['card', 'actor'], comment: ['card', 'text'], uncomment: ['card', 'index', 'timestamp', 'author', 'text'], link: ['card', 'blocks', 'waitsFor'], unlink: ['card', 'blocks', 'waitsFor'], setBlocked: ['card', 'blockedOn'], archive: ['card'], restore: ['card'], delete: ['card'], next: ['board', 'column'], relocate: ['board', 'path', 'visibility'], invite: ['board', 'actor'], remove: ['board', 'actor'], join: ['board', 'narrative'], rename: ['board', 'name'], columnAdd: ['board', 'name', 'after', 'wip', 'terminal'], columnRename: ['board', 'column', 'name'], columnRemove: ['board', 'column'], columnReorder: ['board', 'columns'], settings: ['board', 'stalledAfter', 'longRunningAfter', 'visibility', 'unarchive', 'description', 'keep'], archiveBoard: ['board'], deleteBoard: ['board'], readCard: ['card'], history: ['board', 'since', 'until'], changes: ['board', 'since', 'limit'], release: ['board', 'note', 'role', 'model'], seen: ['board', 'id'],
}
export function validateBoardOperation(operation: BoardOperation, input: unknown): asserts input is BoardOperationMap[BoardOperation] {
  if (!Object.hasOwn(operations, operation)) badArgs(`Unknown board operation ${String(operation)}`)
  if (!input || typeof input !== 'object' || Array.isArray(input)) badArgs(`${operation} requires an argument object`)
  const args = input as Record<string, unknown>
  for (const key of required[operation]) if (!(key in args) || args[key] === undefined) badArgs(`${operation} requires ${key}`)
  for (const [key, value] of Object.entries(args)) {
    if (!allowed[operation].includes(key)) badArgs(`Unknown ${operation} argument ${key}`)
    if (value === undefined) continue
    if (key === 'index') { if (!Number.isSafeInteger(value) || (value as number) < 0) badArgs('index must be a non-negative integer'); continue }
    if (['columns', 'cards'].includes(key)) { if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim()) || !value.length) badArgs(`${key} must be a string array`); continue }
    if (['stalledAfter', 'longRunningAfter', 'wip', 'limit'].includes(key)) { if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) badArgs({ key: 'boards:errors.args.positiveInteger', params: { name: key } }); continue }
    if (['archived', 'unarchive', 'terminal', 'temporary', 'keep'].includes(key)) { if (typeof value !== 'boolean') badArgs(`${key} must be boolean`); continue }
    if (key === 'position') { validatePosition(value); continue }
    if (key === 'blockedOn') { if (!validBlockedOn(value)) badArgs('blockedOn must be human, a full actor id, external, or null'); continue }
    if (key === 'actor' && operation === 'assign' && value === null) continue
    if (typeof value !== 'string' || (!['description', 'text', 'note'].includes(key) && !value.trim())) badArgs(`${key} must be a string`)
    if (key === 'description' && ['create', 'settings'].includes(operation) && value.trim().length > DESCRIPTION_MAX) badArgs({ key: 'boards:errors.args.descriptionTooLong', params: { max: DESCRIPTION_MAX } })
    if (key === 'visibility' && !['private', 'workspace'].includes(value)) badArgs('Invalid visibility')
    if (operation === 'history' && ['since', 'until'].includes(key) && !Number.isFinite(Date.parse(value))) badArgs(`Invalid ${key} timestamp`)
  }
  if (operation === 'move') validateMoveSelection(args, 'card', 'cards', 'column')
  if ((operation === 'link' || operation === 'unlink') && Boolean(args.blocks) === Boolean(args.waitsFor)) badArgs('Supply exactly one of blocks or waitsFor')
}
// A card write and the resulting decision to keep its board must finish together
// before the owner's automatic archive can check the same board.
const contribution = new Set(['add', 'edit', 'move', 'reorder', 'assign', 'comment', 'uncomment', 'link', 'unlink',
  'setBlocked', 'archive', 'restore', 'delete', 'next', 'rename', 'columnAdd', 'columnReorder', 'columnRename',
  'columnRemove', 'settings', 'invite', 'remove', 'relocate', 'release'])

async function keepBoard(board: BoardStore, caller: BoardCaller) {
  await board.writeBoard(current => ({ ...current, temporary: false }),
    event(caller, 'board-settings-changed', { fields: ['temporary'] }))
}

export function unfinishedBoard({ board, cards }: ReturnType<BoardStore['read']>) {
  const terminal = new Set(board.columns.filter(column => column.terminal).map(column => column.id))
  return cards.some(card => !card.archived_at && (!terminal.has(card.status) || !!card.blocked_on))
}

export async function finishTemporaryBoard(caller: BoardCaller, store: WorkspaceBoardStore, id: string,
  busy: () => boolean, delivered = false) {
  return store.operationMutex.run(`lifetime:${id}`, async () => {
    const found = store.resolveBoard(id)
    const state = found.read()
    const board = state.board
    if (board.id !== id || board.temporary !== true || board.archived_at) return
    if (delivered) {
      if (canRead(caller, board)) await keepBoard(found, caller)
      return
    }
    if (board.owner !== caller.actor.id || board.created_by !== caller.actor.id || store.storageClass(found.folder) !== 'scratch'
      || unfinishedBoard(state) || busy()) return
    await operations.archiveBoard(caller, store, { board: id })
  })
}

type Operations = typeof operations
export const boardOps = Object.fromEntries(Object.entries(operations).map(([operation, run]) => [operation, async (caller: BoardCaller, store: WorkspaceBoardStore, args: unknown) => {
  if (!caller?.actor?.id || !caller.sessionKey) throw new BoardError('no-actor', englishT('boards:operations.actorMissing'))
  validateBoardOperation(operation as BoardOperation, args)
  // Resolve all card references before any mutation, including both ends of an edge.
  const resolved = { ...(args as Record<string, unknown>) }
  for (const field of ['card', 'blocks', 'waitsFor']) if (typeof resolved[field] === 'string' && !/^crd_[0-9a-f]{6}$/.test(resolved[field] as string)) resolved[field] = store.resolveCardRecord(resolved[field] as string, board => canRead(caller, board)).id
  if (Array.isArray(resolved.cards)) resolved.cards = resolved.cards.map(reference => store.resolveCardRecord(reference as string, board => canRead(caller, board)).id)
  const perform = () => (run as (caller: BoardCaller, store: WorkspaceBoardStore, args: unknown) => Promise<unknown>)(caller, store, resolved)
  if (!contribution.has(operation)) return perform()
  const card = Array.isArray(resolved.cards) ? resolved.cards[0] : resolved.card
  const target = typeof card === 'string' ? store.resolveCard(card)
    : resolveBoardFor(caller, store, String(resolved.board), typeof resolved.column === 'string' ? resolved.column : undefined)
  const config = target.read().board
  if (config.temporary !== true) return perform()
  return store.operationMutex.run(`lifetime:${config.id}`, async () => {
    const result = await perform()
    if (operation === 'next' && !(result as { card?: unknown }).card) return result
    if (caller.actor.kind !== 'human' && operation !== 'relocate' && operation !== 'release') return result
    const found = store.resolveBoard(config.id)
    if (found.read().board.temporary) await keepBoard(found, caller)
    if (result && typeof result === 'object' && 'board' in result && 'ok' in result) result.board = store.record(found)
    return result
  })
}])) as Operations
export async function executeBoardOperation<K extends BoardOperation>(caller: BoardCaller, store: WorkspaceBoardStore, operation: K, args: BoardOperationMap[K], options: { forDisplay?: boolean } = {}) {
  try {
    validateBoardOperation(operation, args)
    const run = boardOps[operation] as (caller: BoardCaller, store: WorkspaceBoardStore, args: BoardOperationMap[K]) => Promise<unknown>
    return await run(caller, store, args)
  } catch (error) {
    if (error instanceof BoardError) return failureOf(error, options.forDisplay)
    return { ok: false as const, code: (error as { code?: string }).code ?? 'bad-args', message: error instanceof Error ? error.message : String(error) }
  }
}
export async function acceptJoin(caller: BoardCaller, store: WorkspaceBoardStore, args: { board: string; actor: string; interruptId: string }) {
  if (caller.actor.kind !== 'human') throw new BoardError('human-only', englishT('boards:operations.approveHumanOnly'))
  if (!isActorId(args.actor)) badArgs('A full requesting actor id is required')
  const board = boardFor(caller, store, args.board, 'invite'); await addParticipant(caller, store, board, args.actor, 'join-accepted'); return success(store, board)
}
/** Phase 12 D7/D8: a worker inherits its spawner's to-do board, and every voice
 *  conversation shares the workspace voice board, without a join request. The
 *  human grants it, so the history records who allowed it and why. */
export async function grantInheritedParticipant(human: BoardCaller, store: WorkspaceBoardStore, args: { board: string; actor: string; via?: 'inherited' | 'worker-created' | 'parent-list' }) {
  if (human.actor.kind !== 'human') throw new BoardError('human-only', englishT('boards:operations.grantHumanOnly'))
  if (!isActorId(args.actor)) badArgs('A full actor id is required')
  const board = boardFor(human, store, args.board, 'invite')
  const config = board.read().board
  if (config.owner === args.actor || config.participants.includes(args.actor)) return success(store, board)
  await addParticipant(human, store, board, args.actor, args.via ?? 'inherited'); return success(store, board)
}
export async function declineJoin(caller: BoardCaller, store: WorkspaceBoardStore, args: { board: string; actor: string; interruptId: string }) {
  if (caller.actor.kind !== 'human') throw new BoardError('human-only', englishT('boards:operations.declineHumanOnly'))
  const board = boardFor(caller, store, args.board, 'invite'); await board.appendEvent(event(caller, 'participant-request-declined', { actor: args.actor, interrupt: args.interruptId })); return success(store, board)
}
export async function recordInterruptRaised(caller: BoardCaller, store: WorkspaceBoardStore, args: { cardId: string; interruptId: string; text: string; observation?: boolean }) {
  const { found } = cardFor(caller, store, args.cardId, 'comment')
  const card = await checkedWrite(caller, store, found, 'comment', args.cardId, (current) => ({ ...current, linked_interrupts: [...new Set([...current.linked_interrupts, args.interruptId])], last_activity_at: args.observation ? current.last_activity_at : now(store), comments: [...current.comments, { text: args.observation ? t('boards:card.interruptComment.observed', { text: args.text }) : t('boards:card.interruptComment.asked', { text: args.text }), author: args.observation ? 'system:cate' : caller.actor.id, timestamp: now(store) }] }), (current) => [event(caller, 'interrupt-raised', { card: args.cardId, interrupt: args.interruptId }), event(caller, 'comment-added', { card: args.cardId, index: current.comments.length - 1 })])
  return success(store, found, card)
}
export async function recordInterruptResolved(caller: BoardCaller, store: WorkspaceBoardStore, args: { cardId: string; interruptId: string; resolution: string; observation?: boolean; clearsEscalation?: boolean }) {
  const found = store.resolveCard(args.cardId)
  gate(caller, found, 'interruptResolution', undefined, true, store)
  return success(store, found, await checkedWrite(caller, store, found, 'interruptResolution', args.cardId, (current) => ({ ...current, last_activity_at: args.observation ? current.last_activity_at : now(store) }), event(caller, 'interrupt-resolved', { card: args.cardId, interrupt: args.interruptId, resolution: args.resolution }), args.clearsEscalation))
}
