// Board and map activity in the Pi chat, in plain words. Each tool call becomes
// one row (a map update with several changes becomes a row per change): a verb,
// the card or board it touched, the one fact worth scanning for, and, when
// there is something to show, a short body with the card and what happened.
//
// Everything here is pure. The chat's own earlier results fill gaps that a
// single result leaves (a card's board, a column's name, a node's title).

import { activityResult } from '../../shared/agentActivity'
import { t } from '../../shared/i18n'
import type { CodingMessage, ToolMessage } from './codingStore'
import { PROJECT_DIR, regexpLiteral } from '../../shared/brandFolders'

const IN_PROJECT_DIR = new RegExp(String.raw`(^|[\\/])${regexpLiteral(PROJECT_DIR)}[\\/]`)

export const BOARD_TOOLS = new Set(['board_create', 'board_list', 'board_show', 'board_read', 'board_changes', 'board_history', 'board_add', 'board_edit',
  'board_move', 'board_reorder', 'board_assign', 'board_comment', 'board_link', 'board_unlink', 'board_set_blocked', 'board_archive', 'board_restore',
  'board_next', 'board_join', 'todo_board'])
export const MAP_TOOLS = new Set(['map_create', 'map_list', 'map_join', 'map_relocate', 'map_read', 'map_search', 'map_apply', 'map_changes'])
export const isCanvasTool = (name: string) => BOARD_TOOLS.has(name) || MAP_TOOLS.has(name)

type Rec = Record<string, unknown>
const obj = (value: unknown): Rec => value && typeof value === 'object' && !Array.isArray(value) ? value as Rec : {}
const arr = (value: unknown): Rec[] => Array.isArray(value) ? value.map(obj) : []
const str = (value: unknown): string => typeof value === 'string' ? value : ''
const quoted = (title: string) => t('chat:activity.subject.quoted', { query: title })

// -----------------------------------------------------------------------------
// What the chat already knows: boards, cards, maps and map cards seen so far.
// -----------------------------------------------------------------------------

export interface ColumnInfo { id: string; name: string; tone: 'todo' | 'flight' | 'done' }
export interface BoardInfo { id: string; name: string; columns: ColumnInfo[] }
interface CardState { title: string; description?: string; status?: string; board?: string }
interface NodeState { title: string; description?: string; parent?: string | null; map?: string }
export interface CanvasIndex {
  boards: Map<string, BoardInfo>
  maps: Map<string, { id: string; name: string }>
  /** Each map's folder in chat order, so a move can say where it came from. */
  mapPaths: Map<string, Array<{ at: number; path: string }>>
  /** Each card's states in chat order, keyed by the message they came from. */
  cards: Map<string, Array<{ at: number; state: CardState }>>
  nodes: Map<string, NodeState>
  /** Message id → its place in the chat. */
  order: Map<string, number>
  /** Lock id → when it was taken, so a release can say how long it was held. */
  locks: Map<string, number>
  /** Browser panel id → the pages it showed, in chat order. A page's title
   *  comes from Pi's read of it, since opening a page returns only its URL. */
  pages: Map<string, Array<{ at: number; title: string; url: string }>>
  /** Browser message id → the page it was on (shared, so a later read's title shows on the open). */
  pageOf: Map<string, { title: string; url: string }>
  /** Page section handle → its heading, from page searches. */
  sections: Map<string, string>
  /** Extension, artifact and item names the chat reported, keyed "extension:<id>", "artifact:<id or folder>", "item:<id>". */
  names: Map<string, { id: string; name: string }>
}

export function columnsOf(value: unknown): ColumnInfo[] {
  const list = arr(value).filter(col => str(col.id)).sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
  return list.map((col, i) => ({ id: str(col.id), name: str(col.name) || str(col.id),
    tone: col.terminal === true || (i === list.length - 1 && list.length > 1 && !list.some(c => c.terminal === true)) ? 'done' : i === 0 ? 'todo' : 'flight' }))
}

export const emptyCanvasIndex = (): CanvasIndex => ({ boards: new Map(), maps: new Map(), mapPaths: new Map(), cards: new Map(), nodes: new Map(), order: new Map(), locks: new Map(), pages: new Map(), pageOf: new Map(), sections: new Map(), names: new Map() })

export function buildCanvasIndex(messages: readonly CodingMessage[]): CanvasIndex {
  const index = emptyCanvasIndex()
  const noteBoard = (value: unknown) => {
    const board = obj(value)
    const id = str(board.id)
    if (!id) return undefined
    const known = index.boards.get(id)
    const columns = columnsOf(board.columns)
    index.boards.set(id, { id, name: str(board.name) || known?.name || id, columns: columns.length ? columns : known?.columns ?? [] })
    return id
  }
  const noteCard = (value: unknown, at: number, board?: string) => {
    const card = obj(value)
    const id = str(card.id)
    if (!id || !str(card.title)) return
    const list = index.cards.get(id) ?? []
    const before = list.at(-1)?.state
    list.push({ at, state: { title: str(card.title), description: typeof card.description === 'string' ? card.description : before?.description, status: str(card.status) || before?.status, board: board ?? before?.board } })
    index.cards.set(id, list)
  }
  const noteMap = (value: unknown, at: number) => {
    const map = obj(value)
    const id = str(map.id)
    if (id) index.maps.set(id, { id, name: str(map.name) || index.maps.get(id)?.name || id })
    if (id && str(map.path)) index.mapPaths.set(id, [...index.mapPaths.get(id) ?? [], { at, path: str(map.path) }])
    return id || undefined
  }
  const noteNode = (value: unknown, map?: string) => {
    const node = obj(value)
    const id = str(node.id)
    if (!id || !str(node.title)) return
    const known = index.nodes.get(id)
    index.nodes.set(id, { title: str(node.title), description: typeof node.description === 'string' ? node.description : known?.description,
      parent: node.parent === null ? null : str(node.parent) || known?.parent, map: map ?? known?.map })
  }
  let lastPanel = ''
  const notePage = (message: ToolMessage, at: number) => {
    const result = activityResult(message.result), args = obj(message.args)
    const panel = str(args.panelId ?? result.panelId) || lastPanel
    lastPanel = panel
    const list = index.pages.get(panel) ?? []
    index.pages.set(panel, list)
    const url = str(result.url)
    const current = list.at(-1)
    if (message.name === 'browser_open' || message.name === 'browser_navigate' || (url && current?.url !== url)) {
      if (url || str(args.url)) list.push({ at, url: url || str(args.url), title: '' })
    }
    for (const hit of Array.isArray(result.hits) ? result.hits.map(obj) : []) if (str(hit.section) && str(hit.sectionLabel)) index.sections.set(str(hit.section), sectionHeading(str(hit.sectionLabel)))
    // A full read starts with the page's own title as a heading.
    const heading = message.name === 'browser_read' && !args.section && !args.selector ? sectionHeading(str(result.markdown).match(/^#\s+(.+)$/m)?.[1] ?? '') || undefined : undefined
    const latest = list.at(-1)
    if (heading && latest && !latest.title) latest.title = heading
    else if (heading && !latest) list.push({ at, url: '', title: heading })
    if (list.at(-1)) index.pageOf.set(message.id, list.at(-1)!)
  }
  const noteName = (kind: 'extension' | 'artifact' | 'item', value: unknown, nameKey = 'name') => {
    const thing = obj(value), id = str(thing.id), name = str(thing[nameKey])
    if (!id || !name) return
    index.names.set(`${kind}:${id}`, { id, name })
    // An artifact is also asked for by its folder name.
    const folder = str(thing.folder).split('/').filter(Boolean).at(-1)
    if (folder) index.names.set(`${kind}:${folder}`, { id, name })
  }
  messages.forEach((message, at) => {
    index.order.set(message.id, at)
    if (message.type === 'tool' && message.status === 'success' && /^(extension|artifact)_/.test(message.name)) {
      const result = activityResult(message.result)
      if (message.name.startsWith('artifact_')) {
        noteName('artifact', result, 'label')
        for (const artifact of arr(result.artifacts)) noteName('artifact', artifact, 'label')
      } else {
        noteName('extension', result.extension)
        noteName('item', result.item)
        if (message.name === 'extension_describe') noteName('extension', result)
        for (const extension of arr(result.extensions)) noteName('extension', extension)
      }
    }
    if (message.type === 'tool' && message.name === 'lock_acquire' && message.status === 'success') {
      const lock = obj(activityResult(message.result).lock)
      const taken = Date.parse(str(lock.acquiredAt)) || (typeof lock.acquiredAt === 'number' ? lock.acquiredAt : message.createdAt)
      if (str(lock.id) && taken) index.locks.set(str(lock.id), taken)
    }
    if (message.type === 'tool' && message.name.startsWith('browser_')) {
      if (message.status === 'success') notePage(message, at)
      else if (message.name !== 'browser_open' && message.name !== 'browser_navigate') {
        // A failed call was still made on the page the panel showed.
        const current = index.pages.get(str(obj(message.args).panelId) || lastPanel)?.at(-1)
        if (current) index.pageOf.set(message.id, current)
      }
    }
    if (message.type !== 'tool' || message.status !== 'success' || !isCanvasTool(message.name)) return
    const result = activityResult(message.result)
    if (BOARD_TOOLS.has(message.name)) {
      const board = noteBoard(result.board)
      noteCard(result.card, at, board)
      for (const card of arr(result.cards)) noteCard(card, at, board)
      for (const column of arr(result.columns)) for (const card of arr(column.cards)) noteCard(card, at, board)
      for (const entry of arr(result.boards)) noteBoard(entry)
      if (obj(result.other).id) noteCard({ ...obj(result.other), status: '' }, at, board)
    } else {
      const map = noteMap(result.map, at)
      for (const entry of arr(result.maps)) noteMap(entry, at)
      for (const node of arr(result.nodes)) noteNode(node, map)
      noteNode(result.node, map)
      for (const change of arr(result.changes)) for (const ref of [change.node, change.parent, change.from, change.to, change.other]) noteNode(ref, map)
    }
  })
  return index
}

/** The card as the chat last saw it before message `at`. */
function cardBefore(index: CanvasIndex, id: string, at: number): CardState | undefined {
  const list = index.cards.get(id) ?? []
  for (let i = list.length - 1; i >= 0; i--) if (list[i].at < at) return list[i].state
  return undefined
}
function cardLatest(index: CanvasIndex, id: string): CardState | undefined { return index.cards.get(id)?.at(-1)?.state }

// -----------------------------------------------------------------------------
// The view: one or more rows, each with an optional body.
// -----------------------------------------------------------------------------

export type CanvasKind = 'board' | 'map'
export interface CanvasResource { kind: CanvasKind; id?: string; name: string }
/** A map card's parent. `null` is the top of the map. */
export interface ParentRef { id?: string; title: string; path: string[] }
export type Place = { kind: 'column'; column: ColumnInfo } | { kind: 'parent'; parent: ParentRef | null }
export interface CardView { id?: string; title: string; description?: string; place?: Place; assignee?: string; comments?: number; kind: CanvasKind }
export interface ChangeItem { op: 'add' | 'edit' | 'move' | 'comment' | 'link' | 'archive' | 'restore' | 'other'; text: string; at?: string }

export type CanvasBody =
  | { kind: 'card'; card: CardView }
  | { kind: 'move'; card?: CardView; from?: Place; to: Place }
  | { kind: 'edit'; card?: CardView; fields: Array<{ field: 'title' | 'description'; was?: string; now: string }> }
  | { kind: 'comment'; text: string; author?: string; at?: string }
  | { kind: 'cardRead'; card: CardView; comment?: { text: string; author?: string; at?: string; total: number } }
  | { kind: 'changes'; groups: Array<{ actor: string; items: ChangeItem[] }> }
  | { kind: 'list'; items: Array<{ name: string; access: 'member' | 'readable' | 'request' }> }
  | { kind: 'join'; narrative: string }
  | { kind: 'mapSearch'; query: string; archived: boolean; hits: Array<{ id?: string; title: string; path: string[]; archived: boolean }> }
  | { kind: 'relocate'; from?: string; to: string; leftCate: boolean }

export type CanvasMeta =
  | { kind: 'place'; place: Place }
  | { kind: 'text'; text: string }
  | { kind: 'pill'; tone: 'warn' | 'ok' | 'muted' | 'bad'; text: string }
  | { kind: 'restore' }

export type CanvasTarget = { kind: 'board'; id: string; cardId?: string } | { kind: 'map'; id: string; nodeId?: string }

export interface CanvasRow {
  verb: string
  /** The thing the row is about. Card titles are shown in quotes. */
  subject: string
  /** A second part of the subject, after a connecting word (links, assignment). */
  subjectRest?: string
  target?: CanvasTarget
  meta?: CanvasMeta
  body?: CanvasBody
  /** Changes a card or map card, so it needs to say which board or map. */
  cardLevel: boolean
  /** The change category, for burst counts. */
  change?: ChangeItem['op']
  /** Writes start open while Pi works; reads start folded. */
  write: boolean
}
export interface CanvasFailure { verb: string; reason?: string; sentence: string; code?: string; cardId?: string }
export interface CanvasView {
  resource?: CanvasResource
  rows: CanvasRow[]
  /** Several changes in one call fold into one parent row. */
  fold?: { verb: string; subject: string; meta: string }
  failure?: CanvasFailure
  join?: { interruptId?: string }
}

const placeOfColumn = (board: BoardInfo | undefined, columnId: string | undefined): Place | undefined => {
  if (!columnId) return undefined
  const column = board?.columns.find(col => col.id === columnId || col.name === columnId)
  return { kind: 'column', column: column ?? { id: columnId, name: columnId, tone: 'flight' } }
}

function boardFromResult(index: CanvasIndex, result: Rec, args: Rec, cardId?: string): BoardInfo | undefined {
  const board = obj(result.board)
  const id = str(board.id)
  if (id) return index.boards.get(id) ?? { id, name: str(board.name) || id, columns: columnsOf(board.columns) }
  const ref = str(args.board)
  if (ref) return index.boards.get(ref) ?? [...index.boards.values()].find(item => item.name === ref) ?? { id: '', name: ref, columns: [] }
  const card = cardId ? cardLatest(index, cardId) : undefined
  return card?.board ? index.boards.get(card.board) : undefined
}

function cardView(kind: CanvasKind, card: Rec, board?: BoardInfo, fallback?: CardState): CardView {
  const comments = Array.isArray(card.comments) ? card.comments.length : typeof card.comment_count === 'number' ? card.comment_count : undefined
  return { kind, id: str(card.id) || undefined, title: str(card.title) || fallback?.title || '', description: str(card.description) || fallback?.description || undefined,
    place: placeOfColumn(board, str(card.status) || fallback?.status), assignee: str(card.assignee) || undefined, comments }
}

export function actorLabel(id: string): string {
  if (!id) return ''
  if (/^human[:_]/.test(id) || id === 'human') return t('chat:activity.canvas.you')
  const bare = id.replace(/^(?:agent|actor)[:_]/, '')
  return bare.length > 24 ? `${bare.slice(0, 23)}…` : bare
}

const clock = (value: unknown): string | undefined => {
  const date = new Date(str(value))
  return Number.isNaN(date.getTime()) ? undefined : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** The failure a host refusal carries: `{ ok:false, code, message }`, as JSON
 *  somewhere in the error text. */
export function parseFailure(text: string | undefined): { code?: string; message: string } {
  const raw = text ?? ''
  const start = raw.indexOf('{')
  if (start >= 0) {
    try {
      const parsed = obj(JSON.parse(raw.slice(start)))
      if (parsed.code || parsed.message) return { code: str(parsed.code) || undefined, message: str(parsed.message) }
    } catch { /* plain text */ }
  }
  return { message: raw.split('\n').map(line => line.trim()).find(Boolean) ?? '' }
}

/** A page section's label as plain words. The page index labels a heading
 *  "§ " + its Markdown, so links, escapes and emphasis come along with it. */
export function sectionHeading(label: string): string {
  return label
    .replace(/^§\s*/, '')
    // Headings' anchor links often wrap a zero-width space.
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    // The index cuts labels at 120 characters, which can leave a link unclosed.
    .replace(/!?\[([^\]]*)\]\([^)]*$/, '$1')
    .replace(/!?\[([^\]]*)$/, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim()
}

export type PanelFailureKind = 'disabled' | 'declined' | 'invalid' | 'other'
/** A browser, terminal or lock failure in plain words. Host refusals come as
 *  `{ error: "code: message" }` or `{ ok: false, code, message }`; Pi's own
 *  argument checks as "Validation failed for tool …". */
export function panelFailure(text: string | undefined): { kind: PanelFailureKind; code?: string; message: string } {
  const raw = (text ?? '').trim()
  if (/^Validation failed for tool/i.test(raw)) return { kind: 'invalid', message: raw }
  let code: string | undefined, message = raw
  const start = raw.indexOf('{')
  if (start >= 0) {
    try {
      const parsed = obj(JSON.parse(raw.slice(start)))
      const error = str(parsed.error)
      const prefixed = error.match(/^([a-z][a-z0-9-]+)(?::\s*(.*))?$/s)
      code = str(parsed.code) || prefixed?.[1]
      message = str(parsed.message) || prefixed?.[2] || (prefixed ? '' : error)
    } catch { /* plain text */ }
  }
  if (!code) code = raw.match(/^([a-z]+(?:-[a-z0-9]+)+)(?::|$)/)?.[1]
  if (code && /-disabled$/.test(code)) return { kind: 'disabled', code, message }
  if (code === 'consent-denied') return { kind: 'declined', code, message }
  return { kind: 'other', code, message: firstSentence(message.split('\n').map(line => line.trim()).find(Boolean) ?? '') }
}

const FAILURE_CODES: Record<string, { sentence: string; reason?: string }> = {
  'not-participant': { sentence: 'chat:activity.canvas.error.notParticipant', reason: 'chat:activity.canvas.reason.private' },
  'not-card-holder': { sentence: 'chat:activity.canvas.error.notCardHolder', reason: 'chat:activity.canvas.reason.notHolder' },
  'owner-only': { sentence: 'chat:activity.canvas.error.ownerOnly', reason: 'chat:activity.canvas.reason.ownerOnly' },
  'no-such-board': { sentence: 'chat:activity.canvas.error.missing', reason: 'chat:activity.canvas.reason.missing' },
  'no-such-card': { sentence: 'chat:activity.canvas.error.missing', reason: 'chat:activity.canvas.reason.missing' },
  'no-such-column': { sentence: 'chat:activity.canvas.error.missing', reason: 'chat:activity.canvas.reason.missing' },
  'no-such-map': { sentence: 'chat:activity.canvas.error.missing', reason: 'chat:activity.canvas.reason.missing' },
  'no-such-node': { sentence: 'chat:activity.canvas.error.missing', reason: 'chat:activity.canvas.reason.missing' },
  'ambiguous-board': { sentence: 'chat:activity.canvas.error.ambiguous', reason: 'chat:activity.canvas.reason.ambiguous' },
  'ambiguous-card': { sentence: 'chat:activity.canvas.error.ambiguous', reason: 'chat:activity.canvas.reason.ambiguous' },
  'ambiguous-map': { sentence: 'chat:activity.canvas.error.ambiguous', reason: 'chat:activity.canvas.reason.ambiguous' },
  'ambiguous-node': { sentence: 'chat:activity.canvas.error.ambiguous', reason: 'chat:activity.canvas.reason.ambiguous' },
  'version-conflict': { sentence: 'chat:activity.canvas.error.versionConflict', reason: 'chat:activity.canvas.reason.versionConflict' },
  'would-cycle': { sentence: 'chat:activity.canvas.error.cycle', reason: 'chat:activity.canvas.reason.cycle' },
  'link-self': { sentence: 'chat:activity.canvas.error.cycle', reason: 'chat:activity.canvas.reason.cycle' },
  'host-unavailable': { sentence: 'chat:activity.canvas.error.hostUnavailable', reason: 'chat:activity.canvas.reason.hostUnavailable' },
  'no-actor': { sentence: 'chat:activity.canvas.error.hostUnavailable', reason: 'chat:activity.canvas.reason.hostUnavailable' },
  'already-participant': { sentence: 'chat:activity.canvas.error.alreadyParticipant', reason: 'chat:activity.canvas.reason.alreadyParticipant' },
}
const firstSentence = (text: string) => (text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text).trim()

/** Base-form action for "Couldn't …" lines. */
const ACTIONS: Record<string, string> = {
  todo_board: 'openTodo', board_create: 'createBoard', board_list: 'listBoards', board_show: 'readBoard', board_read: 'readCard', board_changes: 'checkChanges',
  board_history: 'readHistory', board_add: 'addCard', board_edit: 'editCard', board_move: 'moveCard', board_reorder: 'reorderCard', board_assign: 'assignCard',
  board_comment: 'comment', board_link: 'link', board_unlink: 'unlink', board_set_blocked: 'blockCard', board_archive: 'archiveCard', board_restore: 'restoreCard',
  board_next: 'pickUp', board_join: 'join', map_create: 'createMap', map_list: 'listMaps', map_join: 'join', map_relocate: 'moveMap', map_read: 'readMap',
  map_search: 'searchMap', map_apply: 'updateMap', map_changes: 'checkChanges',
}

type Verb = Parameters<typeof canvasVerb>[0]
export function canvasVerb(key: 'createdTodo' | 'openedTodo' | 'openedSharedTodo' | 'checkedTodo' | 'createdBoard' | 'listedBoards' | 'readBoard' | 'readCard'
  | 'checkedChanges' | 'readHistory' | 'addedCard' | 'editedCard' | 'movedCard' | 'movedCards' | 'reorderedCard' | 'assigned' | 'unassigned' | 'commentedOn'
  | 'linked' | 'unlinked' | 'blockedCard' | 'unblockedCard' | 'archivedCard' | 'restoredCard' | 'pickedUp' | 'checkedForWork' | 'askedToJoin'
  | 'removedComment' | 'createdMap' | 'listedMaps' | 'savedMapToWorkspace' | 'movedMapFolder' | 'readMap' | 'searchedMap' | 'updatedMap' | 'updatedBoard', count = 1): string {
  return t(`chat:activity.canvas.verb.${key}`, { count })
}

/** Which board or map a call belongs to, from its result, its arguments, or earlier results. */
export function canvasResource(msg: ToolMessage, index: CanvasIndex): CanvasResource | undefined {
  const args = obj(msg.args), result = activityResult(msg.result)
  if (BOARD_TOOLS.has(msg.name)) {
    if (msg.name === 'board_list') return undefined
    const cardId = str(obj(result.card).id ?? args.card) || (Array.isArray(args.cards) ? str(args.cards[0]) : '')
    const board = boardFromResult(index, result, args, cardId)
    if (board) return { kind: 'board', id: board.id || undefined, name: board.name }
    return undefined
  }
  if (msg.name === 'map_list') return undefined
  const map = obj(result.map)
  if (str(map.id)) return { kind: 'map', id: str(map.id), name: index.maps.get(str(map.id))?.name ?? (str(map.name) || str(map.id)) }
  const ref = str(args.map ?? args.name)
  if (ref) {
    const known = index.maps.get(ref) ?? [...index.maps.values()].find(item => item.name === ref)
    return { kind: 'map', id: known?.id, name: known?.name ?? ref }
  }
  // map_apply without a map name works on the map its cards belong to.
  for (const op of arr(args.ops)) {
    const node = index.nodes.get(str(op.id ?? op.a ?? op.parent ?? (Array.isArray(op.ids) ? op.ids[0] : '')))
    if (node?.map) return { kind: 'map', id: node.map, name: index.maps.get(node.map)?.name ?? node.map }
  }
  return undefined
}

/** A grouping key: the same board or map, by id when known, else by name. */
export const resourceKey = (resource: CanvasResource | undefined) => resource ? `${resource.kind}:${resource.id || resource.name}` : undefined

function parentRef(value: unknown, index: CanvasIndex): ParentRef | null | undefined {
  if (value === null) return null
  if (typeof value === 'string') {
    if (!value) return undefined
    const node = index.nodes.get(value)
    return node ? { id: value, title: node.title, path: ancestry(node.parent, index) } : { id: value, title: value, path: [] }
  }
  const ref = obj(value)
  if (!str(ref.title)) return undefined
  return { id: str(ref.id) || undefined, title: str(ref.title), path: Array.isArray(ref.path) ? ref.path.map(str).filter(Boolean) : [] }
}
function ancestry(parent: string | null | undefined, index: CanvasIndex): string[] {
  const path: string[] = []
  const seen = new Set<string>()
  let current = parent
  while (current && !seen.has(current)) {
    seen.add(current)
    const node = index.nodes.get(current)
    if (!node) break
    path.unshift(node.title)
    current = node.parent
  }
  return path
}
const nodeTitle = (value: unknown, index: CanvasIndex, fallbackId?: string): string => {
  const ref = obj(value)
  if (str(ref.title)) return str(ref.title)
  const id = typeof value === 'string' ? value : fallbackId ?? ''
  return index.nodes.get(id)?.title ?? id
}

/** Counts for a burst: up to three kinds, then "N more". */
export function changeSummary(changes: Array<ChangeItem['op'] | undefined>): string {
  const counts = new Map<string, number>()
  for (const change of changes) if (change) counts.set(change, (counts.get(change) ?? 0) + 1)
  const parts = [...counts.entries()]
  const shown = parts.slice(0, 3).map(([op, count]) => t(`chat:activity.canvas.count.${op as ChangeItem['op']}`, { count }))
  const rest = parts.slice(3).reduce((sum, [, count]) => sum + count, 0)
  if (rest) shown.push(t('chat:activity.canvas.count.more', { count: rest }))
  return shown.join(' · ')
}

// -----------------------------------------------------------------------------
// Board rows
// -----------------------------------------------------------------------------

function boardView(msg: ToolMessage, index: CanvasIndex, at: number): CanvasView {
  const args = obj(msg.args), result = activityResult(msg.result)
  const cardRec = obj(result.card)
  const cardId = str(cardRec.id ?? args.card)
  const board = boardFromResult(index, result, args, cardId)
  const before = cardId ? cardBefore(index, cardId, at) : undefined
  const card = cardView('board', cardRec, board, before)
  const resource: CanvasResource | undefined = board ? { kind: 'board', id: board.id || undefined, name: board.name } : undefined
  const boardTarget: CanvasTarget | undefined = board?.id ? { kind: 'board', id: board.id } : undefined
  const cardTarget = (id: string | undefined): CanvasTarget | undefined => board?.id && id ? { kind: 'board', id: board.id, cardId: id } : boardTarget
  const row = (verb: Verb, extra: Partial<CanvasRow> = {}): CanvasRow => ({ verb: canvasVerb(verb), subject: card.title ? quoted(card.title) : '', target: cardTarget(card.id), cardLevel: true, write: true, ...extra })
  const boardRow = (verb: Verb, extra: Partial<CanvasRow> = {}): CanvasRow => ({ verb: canvasVerb(verb), subject: board?.name ?? '', target: boardTarget, cardLevel: false, write: false, ...extra })
  const view = (rows: CanvasRow[], extra: Partial<CanvasView> = {}): CanvasView => ({ resource, rows, ...extra })
  const columnMeta = (): CanvasMeta | undefined => card.place ? { kind: 'place', place: card.place } : undefined

  switch (msg.name) {
    case 'todo_board': {
      const todo = obj(result.board)
      if (result.board === null) return { rows: [{ verb: canvasVerb('checkedTodo'), subject: t('chat:activity.canvas.noSharedTodo'), cardLevel: false, write: false }] }
      const target: CanvasTarget | undefined = str(todo.id) ? { kind: 'board', id: str(todo.id) } : undefined
      const verb: Verb = result.created === true ? 'createdTodo' : result.scope === 'inherited' ? 'openedSharedTodo' : 'openedTodo'
      const meta: CanvasMeta | undefined = result.heldByHuman ? { kind: 'pill', tone: 'muted', text: t('chat:activity.canvas.youHaveItOpen') }
        : result.scope === 'inherited' ? { kind: 'text', text: t('chat:activity.canvas.fromSpawner') }
        : result.scope === 'voice' ? { kind: 'text', text: t('chat:activity.canvas.voiceChats') }
        : { kind: 'text', text: t('chat:activity.canvas.thisChat') }
      return { resource: str(todo.id) ? { kind: 'board', id: str(todo.id), name: str(todo.name) } : undefined,
        rows: [{ verb: canvasVerb(verb), subject: str(todo.name), target, meta, cardLevel: false, write: false }] }
    }
    case 'board_create': return view([boardRow('createdBoard', { meta: visibilityMeta(obj(result.board).visibility ?? args.visibility) })])
    case 'board_list': {
      const items = arr(result.boards).map(entry => ({ name: str(entry.name), access: accessOf(entry.access) }))
      return { rows: [{ verb: canvasVerb('listedBoards'), subject: t('chat:activity.canvas.boardCount', { count: items.length }), cardLevel: false, write: false, body: items.length ? { kind: 'list', items } : undefined }] }
    }
    case 'board_show': {
      const count = arr(result.columns).filter(col => str(obj(col.column).id) !== 'archived').reduce((sum, col) => sum + arr(col.cards).length, 0)
      return view([boardRow('readBoard', { meta: result.columns ? { kind: 'text', text: t('chat:activity.canvas.cardCount', { count }) } : undefined })])
    }
    case 'board_read': {
      const comments = arr(cardRec.comments)
      const last = comments.at(-1)
      return view([row('readCard', { write: false, meta: { kind: 'text', text: t('chat:activity.canvas.commentCount', { count: comments.length }) },
        body: card.title ? { kind: 'cardRead', card, comment: last ? { text: str(last.text), author: actorLabel(str(last.author)), at: clock(last.timestamp), total: comments.length } : undefined } : undefined })])
    }
    case 'board_changes': case 'board_history': {
      const events = arr(result.events)
      const titles = new Map<string, string>([...arr(result.cards).map(c => [str(c.id), str(c.title)] as [string, string])])
      const groups = changeGroups(events.map(event => ({ actor: str(event.actor), item: boardChange(event, titles, board, index) })))
      const human = events.filter(event => /^human/.test(str(event.actor))).length
      const metaText = [t('chat:activity.canvas.changeCount', { count: events.length }), human ? t('chat:activity.canvas.byYou', { count: human }) : ''].filter(Boolean).join(' · ')
      return view([boardRow(msg.name === 'board_changes' ? 'checkedChanges' : 'readHistory', { meta: result.events ? { kind: 'text', text: metaText } : undefined,
        body: groups.length ? { kind: 'changes', groups } : undefined })])
    }
    case 'board_add': return view([row('addedCard', { meta: columnMeta(), body: card.title ? { kind: 'card', card } : undefined, change: 'add' })])
    case 'board_edit': {
      const previous = obj(result.previous)
      const fields: Array<{ field: 'title' | 'description'; was?: string; now: string }> = []
      for (const field of ['title', 'description'] as const) {
        if (typeof args[field] !== 'string') continue
        const was = typeof previous[field] === 'string' ? str(previous[field]) : before?.[field]
        if (was === args[field]) continue
        fields.push({ field, was: was || undefined, now: str(args[field]) })
      }
      const names = fields.map(field => t(`chat:activity.canvas.field.${field.field}`))
      return view([row('editedCard', { meta: names.length ? { kind: 'text', text: names.join(', ') } : undefined, body: fields.length ? { kind: 'edit', card, fields } : undefined, change: 'edit' })])
    }
    case 'board_move': case 'board_reorder': {
      const moves = arr(result.moves)
      const ids = Array.isArray(args.cards) ? args.cards.map(str) : [cardId]
      const many = arr(result.cards)
      if (ids.length > 1 || many.length > 1) {
        const list = many.length ? many : ids.map(id => ({ id, title: cardLatest(index, id)?.title ?? id }))
        const toColumn = placeOfColumn(board, str(obj(list[0]).status) || str(args.column))
        return view([{ verb: canvasVerb('movedCards', list.length), subject: toColumn?.kind === 'column' ? t('chat:activity.canvas.toColumn', { column: toColumn.column.name }) : '',
          target: boardTarget, meta: toColumn ? { kind: 'place', place: toColumn } : undefined, cardLevel: true, write: true, change: 'move',
          body: { kind: 'changes', groups: [{ actor: '', items: list.map(item => ({ op: 'move' as const, text: str(item.title) })) }] } }])
      }
      const move = moves.find(entry => str(entry.card) === card.id) ?? moves[0]
      const fromId = str(obj(move).from) || before?.status
      const toId = str(obj(move).to) || str(cardRec.status) || str(args.column)
      const from = placeOfColumn(board, fromId), to = placeOfColumn(board, toId)
      if (msg.name === 'board_reorder' || (fromId && fromId === toId)) return view([row('reorderedCard', { meta: to ? { kind: 'place', place: to } : undefined, change: 'move' })])
      return view([row('movedCard', { meta: to ? { kind: 'place', place: to } : undefined, change: 'move',
        body: to ? { kind: 'move', card: { ...card, place: undefined }, from, to } : undefined })])
    }
    case 'board_assign': {
      const assignee = obj(result.assignee)
      const name = str(assignee.name) || actorLabel(str(args.actor))
      return view([row(args.actor === null ? 'unassigned' : 'assigned', { subjectRest: args.actor === null ? undefined : name, change: 'other' })])
    }
    case 'board_comment': {
      const comments = arr(cardRec.comments)
      const last = comments.at(-1)
      const text = str(last?.text) || str(args.text)
      return view([row('commentedOn', { meta: comments.length ? { kind: 'text', text: t('chat:activity.canvas.nthComment', { count: comments.length, ordinal: true }) } : undefined,
        body: text ? { kind: 'comment', text, author: last ? actorLabel(str(last.author)) : undefined, at: clock(last?.timestamp) } : undefined, change: 'comment' })])
    }
    case 'board_link': case 'board_unlink': {
      const otherId = str(args.blocks ?? args.waitsFor)
      const other = str(obj(result.other).title) || cardLatest(index, otherId)?.title || otherId
      // "A must finish before B": the blocking card first.
      const blocks = !!args.blocks
      const first = blocks ? card.title : other, second = blocks ? other : card.title
      const link = msg.name === 'board_link'
      return view([{ ...row(link ? 'linked' : 'unlinked'), subject: quoted(link ? first : second),
        subjectRest: t(link ? 'chat:activity.canvas.mustFinishBefore' : 'chat:activity.canvas.noLongerWaitsOn', { other: quoted(link ? second : first) }), change: 'link' }])
    }
    case 'board_set_blocked': {
      const on = args.blockedOn
      if (on === null) return view([row('unblockedCard', { change: 'other' })])
      const who = str(on) === 'human' ? t('chat:activity.canvas.waitingOnYou') : str(on) === 'external' ? t('chat:activity.canvas.waitingOnOutside') : t('chat:activity.canvas.waitingOn', { name: actorLabel(str(on)) })
      return view([row('blockedCard', { meta: { kind: 'pill', tone: 'warn', text: who }, change: 'other' })])
    }
    case 'board_archive': return view([row('archivedCard', { meta: { kind: 'restore' }, change: 'archive' })])
    case 'board_restore': return view([row('restoredCard', { meta: columnMeta(), change: 'restore' })])
    case 'board_next': {
      if (result.card === null) return view([{ ...boardRow('checkedForWork'), subject: t('chat:activity.canvas.nothingToPickUp'), cardLevel: true }])
      return view([row('pickedUp', { meta: columnMeta() })])
    }
    case 'board_join': return { resource, join: { interruptId: str(result.interruptId) || undefined },
      rows: [boardRow('askedToJoin', { subject: board?.name ?? str(args.board), write: true, body: str(args.narrative) ? { kind: 'join', narrative: str(args.narrative) } : undefined })] }
  }
  return view([boardRow('readBoard')])
}

function accessOf(value: unknown): 'member' | 'readable' | 'request' {
  return value === 'participant' ? 'member' : value === 'readable' ? 'readable' : 'request'
}
function visibilityMeta(value: unknown): CanvasMeta | undefined {
  return value === 'private' ? { kind: 'text', text: t('chat:activity.canvas.private') } : value === 'workspace' ? { kind: 'text', text: t('chat:activity.canvas.workspaceVisible') } : undefined
}
function changeGroups(entries: Array<{ actor: string; item?: ChangeItem }>): Array<{ actor: string; items: ChangeItem[] }> {
  const groups: Array<{ actor: string; items: ChangeItem[] }> = []
  for (const { actor, item } of entries) {
    if (!item) continue
    const label = actorLabel(actor)
    const group = groups.find(entry => entry.actor === label)
    if (group) group.items.push(item)
    else groups.push({ actor: label, items: [item] })
  }
  return groups
}
function boardChange(event: Rec, titles: Map<string, string>, board: BoardInfo | undefined, index: CanvasIndex): ChangeItem | undefined {
  const id = str(event.card)
  const title = quoted(titles.get(id) || cardLatest(index, id)?.title || id)
  const column = (value: unknown) => board?.columns.find(col => col.id === str(value))?.name ?? str(value)
  const at = clock(event.ts)
  switch (event.action) {
    case 'card-created': return { op: 'add', text: t('chat:activity.canvas.event.added', { title, place: column(event.status) }), at }
    case 'card-moved': return { op: 'move', text: t('chat:activity.canvas.event.moved', { title, place: column(event.to) }), at }
    case 'card-reordered': return { op: 'move', text: t('chat:activity.canvas.event.reordered', { title }), at }
    case 'card-edited': return { op: 'edit', text: t('chat:activity.canvas.event.edited', { title }), at }
    case 'comment-added': return { op: 'comment', text: t('chat:activity.canvas.event.commented', { title }), at }
    case 'card-assigned': return { op: 'other', text: t('chat:activity.canvas.event.assigned', { title }), at }
    case 'card-linked': return { op: 'link', text: t('chat:activity.canvas.event.linked', { title }), at }
    case 'card-unlinked': return { op: 'link', text: t('chat:activity.canvas.event.unlinked', { title }), at }
    case 'blocked-set': return { op: 'other', text: t('chat:activity.canvas.event.blocked', { title }), at }
    case 'blocked-cleared': return { op: 'other', text: t('chat:activity.canvas.event.unblocked', { title }), at }
    case 'card-archived': return { op: 'archive', text: t('chat:activity.canvas.event.archived', { title }), at }
    case 'card-restored': return { op: 'restore', text: t('chat:activity.canvas.event.restored', { title }), at }
  }
  return undefined
}

// -----------------------------------------------------------------------------
// Map rows. Map nodes are cards to the user; their parent stands in for a column.
// -----------------------------------------------------------------------------

function mapView(msg: ToolMessage, index: CanvasIndex, at: number): CanvasView {
  const args = obj(msg.args), result = activityResult(msg.result)
  const resource = canvasResource(msg, index)
  const mapTarget: CanvasTarget | undefined = resource?.id ? { kind: 'map', id: resource.id } : undefined
  const nodeTarget = (id: string | undefined): CanvasTarget | undefined => resource?.id && id ? { kind: 'map', id: resource.id, nodeId: id } : mapTarget
  const mapRow = (verb: Verb, extra: Partial<CanvasRow> = {}): CanvasRow => ({ verb: canvasVerb(verb), subject: resource?.name ?? '', target: mapTarget, cardLevel: false, write: false, ...extra })
  const view = (rows: CanvasRow[], extra: Partial<CanvasView> = {}): CanvasView => ({ resource, rows, ...extra })

  switch (msg.name) {
    case 'map_create': return view([mapRow('createdMap', { meta: visibilityMeta(obj(result.map).visibility ?? args.visibility) })])
    case 'map_list': {
      const items = arr(result.maps).map(entry => ({ name: str(entry.name), access: accessOf(entry.access) }))
      return { rows: [{ verb: canvasVerb('listedMaps'), subject: t('chat:activity.canvas.mapCount', { count: items.length }), cardLevel: false, write: false, body: items.length ? { kind: 'list', items } : undefined }] }
    }
    case 'map_join': return { resource, join: { interruptId: str(result.interruptId) || undefined },
      rows: [mapRow('askedToJoin', { write: true, body: str(args.narrative) ? { kind: 'join', narrative: str(args.narrative) } : undefined })] }
    case 'map_relocate': {
      const map = obj(result.map)
      const to = str(map.path) || str(args.path)
      const fromPath = [...index.mapPaths.get(str(map.id) || resource?.id || '') ?? []].reverse().find(entry => entry.at < at && entry.path !== to)?.path
      const inCate = (path: string) => IN_PROJECT_DIR.test(path)
      const leftCate = !!to && !inCate(to) && (fromPath ? inCate(fromPath) : true)
      const folder = to.replace(/[\\/][^\\/]+$/, '') || to
      return view([mapRow(leftCate ? 'savedMapToWorkspace' : 'movedMapFolder', { write: true, meta: folder ? { kind: 'text', text: folder } : undefined,
        body: leftCate && to ? { kind: 'relocate', from: fromPath, to, leftCate } : undefined })])
    }
    case 'map_read': {
      const node = obj(result.node)
      const nodes = arr(result.nodes)
      const subject = str(node.title) ? t('chat:activity.canvas.mapPath', { map: resource?.name ?? '', card: str(node.title) }) : resource?.name ?? ''
      return view([mapRow('readMap', { subject, target: str(node.id) ? nodeTarget(str(node.id)) : mapTarget, meta: result.nodes ? { kind: 'text', text: t('chat:activity.canvas.cardCount', { count: nodes.length }) } : undefined })])
    }
    case 'map_search': {
      const nodes = arr(result.nodes)
      const hits = nodes.map(node => ({ id: str(node.id) || undefined, title: str(node.title), path: [resource?.name ?? '', ...ancestry(node.parent === null ? null : str(node.parent), index)].filter(Boolean), archived: node.hidden === true || !!node.archived_at }))
      return view([{ verb: canvasVerb('searchedMap'), subject: t('chat:activity.subject.quoted', { query: str(args.query) }), target: mapTarget, cardLevel: true, write: false,
        meta: result.nodes ? { kind: 'text', text: t('chat:activity.canvas.cardCount', { count: nodes.length }) } : undefined,
        body: msg.status === 'success' ? { kind: 'mapSearch', query: str(args.query), archived: args.archived === true, hits } : undefined }])
    }
    case 'map_changes': {
      const events = arr(result.events)
      const groups = changeGroups(events.map(event => ({ actor: str(event.actor), item: mapChange(event, index) })))
      const human = events.filter(event => /^human/.test(str(event.actor))).length
      const metaText = [t('chat:activity.canvas.changeCount', { count: events.length }), human ? t('chat:activity.canvas.byYou', { count: human }) : ''].filter(Boolean).join(' · ')
      return view([mapRow('checkedChanges', { meta: result.events ? { kind: 'text', text: metaText } : undefined, body: groups.length ? { kind: 'changes', groups } : undefined })])
    }
    case 'map_apply': {
      const rows = applyRows(args, result, index, nodeTarget)
      if (rows.length <= 1) return view(rows.length ? rows : [mapRow('updatedMap', { write: true })])
      return view(rows, { fold: { verb: canvasVerb('updatedMap'), subject: t('chat:activity.canvas.changesInOneStep', { count: rows.length }), meta: changeSummary(rows.map(row => row.change)) } })
    }
  }
  return view([mapRow('readMap')])
}

function mapChange(event: Rec, index: CanvasIndex): ChangeItem | undefined {
  const id = str(event.node)
  const title = quoted(index.nodes.get(id)?.title ?? (str(event.title) || id))
  const parentName = (value: unknown) => value === null ? t('chat:activity.canvas.topOfMap') : index.nodes.get(str(value))?.title ?? str(value)
  const at = clock(event.ts)
  switch (event.action) {
    case 'node-created': return { op: 'add', text: event.parent === undefined ? t('chat:activity.canvas.event.addedPlain', { title }) : t('chat:activity.canvas.event.addedUnder', { title, parent: parentName(event.parent) }), at }
    case 'node-edited': return typeof event.from === 'string' && typeof event.to === 'string'
      ? { op: 'edit', text: t('chat:activity.canvas.event.renamed', { from: quoted(event.from), to: quoted(event.to) }), at }
      : { op: 'edit', text: t('chat:activity.canvas.event.edited', { title }), at }
    case 'node-moved': return { op: 'move', text: event.to === undefined ? t('chat:activity.canvas.event.reordered', { title }) : t('chat:activity.canvas.event.movedUnder', { title, parent: parentName(event.to) }), at }
    case 'node-reordered': return { op: 'move', text: t('chat:activity.canvas.event.reordered', { title }), at }
    case 'comment-added': return { op: 'comment', text: t('chat:activity.canvas.event.commented', { title }), at }
    case 'node-linked': return { op: 'link', text: t('chat:activity.canvas.event.linked', { title }), at }
    case 'node-unlinked': return { op: 'link', text: t('chat:activity.canvas.event.unlinked', { title }), at }
    case 'node-archived': return { op: 'archive', text: t('chat:activity.canvas.event.archived', { title }), at }
    case 'node-restored': return { op: 'restore', text: t('chat:activity.canvas.event.restored', { title }), at }
  }
  return undefined
}

/** One row per change. Uses the host's `changes` when present, else the request. */
function applyRows(args: Rec, result: Rec, index: CanvasIndex, nodeTarget: (id: string | undefined) => CanvasTarget | undefined): CanvasRow[] {
  const changes = arr(result.changes)
  const cardRow = (verb: Verb, title: string, id: string | undefined, extra: Partial<CanvasRow>): CanvasRow =>
    ({ verb: canvasVerb(verb), subject: quoted(title), target: nodeTarget(id), cardLevel: true, write: true, ...extra })
  const card = (title: string, id: string | undefined, parent?: ParentRef | null, description?: string): CardView =>
    ({ kind: 'map', id, title, description: description || index.nodes.get(id ?? '')?.description || undefined, ...(parent !== undefined ? { place: { kind: 'parent', parent } } : {}) })
  const place = (parent: ParentRef | null | undefined): CanvasMeta | undefined => parent === undefined ? undefined : { kind: 'place', place: { kind: 'parent', parent } }
  if (changes.length) {
    return changes.flatMap((change): CanvasRow[] => {
      const node = obj(change.node)
      const id = str(node.id) || undefined
      const title = nodeTitle(change.node, index)
      switch (change.op) {
        case 'add': { const parent = parentRef(change.parent, index); return [cardRow('addedCard', title, id, { meta: place(parent), change: 'add', body: { kind: 'card', card: card(title, id, parent, str(obj(change).body)) } })] }
        case 'edit': return [editRow(title, id, obj(change.previous), change, index, nodeTarget)]
        case 'move': {
          const from = parentRef(change.from, index), to = parentRef(change.to, index)
          if (change.sameParent === true) return [cardRow('reorderedCard', title, id, { meta: place(to), change: 'move' })]
          return [cardRow('movedCard', title, id, { meta: place(to), change: 'move', body: to !== undefined ? { kind: 'move', card: card(title, id), from: from === undefined ? undefined : { kind: 'parent', parent: from }, to: { kind: 'parent', parent: to } } : undefined })]
        }
        case 'comment': return [cardRow('commentedOn', title, id, { change: 'comment', body: str(change.text) ? { kind: 'comment', text: str(change.text) } : undefined })]
        case 'uncomment': return [cardRow('removedComment', title, id, { change: 'comment' })]
        case 'link': case 'unlink': {
          const other = nodeTitle(change.other, index)
          return [cardRow(change.op === 'link' ? 'linked' : 'unlinked', title, id, { subjectRest: t(change.op === 'link' ? 'chat:activity.canvas.toCard' : 'chat:activity.canvas.fromCard', { other: quoted(other) }), change: 'link' })]
        }
        case 'archive': return [cardRow('archivedCard', title, id, { meta: { kind: 'restore' }, change: 'archive' })]
        case 'restore': return [cardRow('restoredCard', title, id, { meta: place(parentRef(change.parent, index)), change: 'restore' })]
      }
      return []
    })
  }
  return arr(args.ops).flatMap((op): CanvasRow[] => {
    switch (op.op) {
      case 'add': { const parent = parentRef(op.parent, index); return [cardRow('addedCard', str(op.title), undefined, { meta: place(parent), change: 'add', body: { kind: 'card', card: card(str(op.title), undefined, parent, str(op.body)) } })] }
      case 'edit': return [editRow(nodeTitle(op.id, index), str(op.id), {}, op, index, nodeTarget)]
      case 'move': {
        const ids = str(op.id) ? [str(op.id)] : Array.isArray(op.ids) ? op.ids.map(str) : []
        return ids.map(id => {
          const title = nodeTitle(id, index)
          const fromParent = index.nodes.get(id)?.parent
          const from = fromParent === undefined ? undefined : parentRef(fromParent, index)
          const to = op.parent === undefined ? undefined : parentRef(op.parent, index)
          if (to === undefined) return cardRow('reorderedCard', title, id, { meta: from === undefined ? undefined : place(from), change: 'move' })
          return cardRow('movedCard', title, id, { meta: place(to), change: 'move', body: { kind: 'move', card: card(title, id), from: from === undefined ? undefined : { kind: 'parent', parent: from }, to: { kind: 'parent', parent: to } } })
        })
      }
      case 'comment': return [cardRow('commentedOn', nodeTitle(op.id, index), str(op.id), { change: 'comment', body: { kind: 'comment', text: str(op.text) } })]
      case 'uncomment': return [cardRow('removedComment', nodeTitle(op.id, index), str(op.id), { change: 'comment' })]
      case 'link': case 'unlink': return [cardRow(op.op === 'link' ? 'linked' : 'unlinked', nodeTitle(op.a, index), str(op.a), { subjectRest: t(op.op === 'link' ? 'chat:activity.canvas.toCard' : 'chat:activity.canvas.fromCard', { other: quoted(nodeTitle(op.b, index)) }), change: 'link' })]
      case 'archive': return [cardRow('archivedCard', nodeTitle(op.id, index), str(op.id), { meta: { kind: 'restore' }, change: 'archive' })]
      case 'restore': return [cardRow('restoredCard', nodeTitle(op.id, index), str(op.id), { change: 'restore' })]
    }
    return []
  })
}

function editRow(title: string, id: string | undefined, previous: Rec, change: Rec, index: CanvasIndex, nodeTarget: (id: string | undefined) => CanvasTarget | undefined): CanvasRow {
  const known = index.nodes.get(id ?? '')
  const fields: Array<{ field: 'title' | 'description'; was?: string; now: string }> = []
  if (typeof change.title === 'string') fields.push({ field: 'title', was: str(previous.title) || (known && known.title !== change.title ? known.title : undefined), now: change.title })
  if (typeof change.body === 'string') fields.push({ field: 'description', was: str(previous.body) || undefined, now: change.body })
  const shown = typeof change.title === 'string' ? change.title : title
  return { verb: canvasVerb('editedCard'), subject: quoted(shown), target: nodeTarget(id), cardLevel: true, write: true, change: 'edit',
    meta: fields.length ? { kind: 'text', text: fields.map(field => t(`chat:activity.canvas.field.${field.field}`)).join(', ') } : undefined,
    body: fields.length ? { kind: 'edit', fields } : undefined }
}

// -----------------------------------------------------------------------------

/** The rows for one board or map call, including the failed and running states. */
export function canvasView(msg: ToolMessage, index: CanvasIndex): CanvasView {
  const at = index.order.get(msg.id) ?? Number.MAX_SAFE_INTEGER
  if (msg.status === 'error' || msg.status === 'denied') {
    // Pi may keep the refusal's JSON in the result and put a generic line in the error.
    const fromResult = parseFailure(msg.result)
    const { code, message } = fromResult.code ? fromResult : parseFailure(msg.error ?? msg.result)
    const known = code ? FAILURE_CODES[code] : undefined
    const resource = canvasResource(msg, index)
    const args = obj(msg.args)
    const subject = str(args.card) ? quoted(cardLatest(index, str(args.card))?.title ?? str(args.card)) : resource?.name ?? ''
    return { resource, rows: [{ verb: t('chat:activity.canvas.couldnt', { action: t(`chat:activity.canvas.action.${(ACTIONS[msg.name] ?? 'updateMap') as 'updateMap'}`) }),
      subject, cardLevel: !!str(args.card), write: true }],
      failure: { verb: '', code, reason: known?.reason ? t(known.reason as 'chat:activity.canvas.reason.private') : firstSentence(message) || undefined,
        sentence: known ? t(known.sentence as 'chat:activity.canvas.error.notParticipant') : firstSentence(message) || t('chat:activity.canvas.error.unknown'), cardId: str(args.card) || undefined } }
  }
  return BOARD_TOOLS.has(msg.name) ? boardView(msg, index, at) : mapView(msg, index, at)
}

/** Whether a call changes or reads a card (so it needs its board or map named above it). */
export function isCardLevel(msg: ToolMessage, index: CanvasIndex): boolean {
  return canvasView(msg, index).rows.some(row => row.cardLevel)
}
