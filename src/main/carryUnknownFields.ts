// =============================================================================
// carryUnknownFields — workspace files written by another release in the
// contract range keep what this release doesn't know (Remote Connection INV-12,
// §7.2 item 6). The renderer rebuilds workspace.json / session.json from its
// own state, so fields it has no name for are lost on save; this puts them back
// from the file as last written, at every level of the file.
//
// Rules, at every level:
// - Only fields unknown at that level are carried. A known field the save left
//   out stays out (a deletion). Where the save already holds an unknown field,
//   the save's value stays, unless the caller asks for the file's (chats: the
//   renderer holds a copy from an earlier load, which can be older).
// - An item the save no longer has (a panel, canvas, node, tab, section,
//   worktree, dock window, layout node…) is not brought back: items are matched
//   by id (maps by key, arrays by their `id`), and an incoming item with no
//   match carries nothing.
// - Arrays whose items have no id are matched by their identifying known
//   fields (see each shape); an item with no match carries nothing.
// - A sub-object that now names something else (another coding-agent run,
//   agent session, server, chat model) carries nothing from the one it replaced.
// - Shapes that don't match (an object where an array was, a scalar…) carry
//   nothing.
//
// Each shape lists every field of its type, and gives a nested shape for every
// field that holds an object or an array of objects: adding a field to a type
// fails the build until it is listed here.
// =============================================================================

import type {
  BrowserTab,
  CanvasLayoutSnapshot,
  CanvasNodeState,
  CanvasSection,
  CanvasSnapshot,
  DetachedDockWindowSnapshot,
  DockLayoutNode,
  DockStateSnapshot,
  DockZoneState,
  PanelSearchState,
  PanelState,
  PdfPagesWindowState,
  Point,
  ProjectPanelRef,
  ProjectSessionFile,
  ProjectSessionPanel,
  ProjectWorkspaceFile,
  RuntimeConnection,
  ServerAddress,
  Size,
  TerminalAgentSession,
  WindowDockState,
  WorkerIdentity,
  WorktreeMeta,
} from '../shared/types'
import type { CodingAgentLaunch, CodingAgentRun } from '../shared/codingAgentRuns'
import { isPlainObject } from './jsonUtils'

type Obj = Record<string, unknown>

// --- Shapes ------------------------------------------------------------------

/** An object with named fields. `same` says whether the saved object is still the same thing as the one on disk. */
export interface StructShape { kind: 'struct'; keys: Record<string, true>; fields: Record<string, Shape>; same?: (incoming: Obj, existing: Obj) => boolean }
/** One of several structs, told apart by the `tag` field; carried only when both sides are the same variant. */
export interface UnionShape { kind: 'union'; tag: string; variants: Record<string, StructShape> }
/** Items keyed by id (a missing key is a deletion; keys are never carried). */
export interface MapShape { kind: 'map'; item: Shape }
/** An array of items; `match` finds an incoming item's counterpart among the unmatched items on disk. */
export interface ListShape { kind: 'list'; item: Shape; match: (incoming: Obj, candidates: Obj[]) => Obj | undefined }
/** A dock layout tree: nodes matched by id anywhere in the tree, since a stack can move under a new split. */
export interface TreeShape { kind: 'tree'; node: UnionShape; children: string }
/** A value replaced whole: data, not fields (a map of strings, a cached search result). */
export interface ValueShape { kind: 'value' }
export type Shape = StructShape | UnionShape | MapShape | ListShape | TreeShape | ValueShape

type Prim = string | number | boolean | null | undefined
type KeysOf<T> = T extends unknown ? keyof T & string : never
type ValueAt<T, K extends PropertyKey> = T extends unknown ? (K extends keyof T ? T[K] : never) : never
/** The fields of T that hold an object or an array of objects: each needs a nested shape. */
type NestedKeys<T> = { [K in KeysOf<T>]-?: [NonNullable<ValueAt<T, K>>] extends [Prim | readonly Prim[]] ? never : K }[KeysOf<T>]

/** A struct shape for T: `keys` must list every field of T (plus `Extra`: retired fields, or fields written without a name in T, kept known on purpose), `fields` a shape for every nested one. */
export function struct<T, Extra extends string = never>(
  keys: Record<KeysOf<T> | Extra, true>,
  fields: { [K in NestedKeys<T>]: Shape },
  same?: (incoming: Obj, existing: Obj) => boolean,
): StructShape {
  return { kind: 'struct', keys, fields: fields as Record<string, Shape>, ...(same ? { same } : {}) }
}
export const VALUE: ValueShape = { kind: 'value' }
export const mapOf = (item: Shape): MapShape => ({ kind: 'map', item })
const byId = (incoming: Obj, candidates: Obj[]): Obj | undefined =>
  typeof incoming.id === 'string' ? candidates.find(candidate => candidate.id === incoming.id) : undefined
/** An array of items with an `id`. */
export const listById = (item: Shape): ListShape => ({ kind: 'list', item, match: byId })
/** An id-less array, matched by equality of the named known fields. */
export const listByFields = (item: Shape, identity: string[]): ListShape => ({
  kind: 'list', item,
  match: (incoming, candidates) => candidates.find(candidate => identity.every(key => candidate[key] === incoming[key])),
})
export const sameField = (key: string) => (incoming: Obj, existing: Obj): boolean => incoming[key] === existing[key]

// --- Carry -------------------------------------------------------------------

/** Copy onto `target` the fields of `existing` that `known` doesn't name. Where
 *  `target` has one too, it keeps its own unless `fileWins`. */
function carryUnknown(target: Obj, existing: Obj, known: Record<string, true>, fileWins: boolean): void {
  for (const [key, value] of Object.entries(existing)) {
    if (!Object.hasOwn(known, key) && (fileWins || !Object.hasOwn(target, key))) target[key] = value
  }
}

function indexTree(node: unknown, children: string, into: Map<string, Obj>): Map<string, Obj> {
  if (!isPlainObject(node)) return into
  if (typeof node.id === 'string' && !into.has(node.id)) into.set(node.id, node)
  const kids = node[children]
  if (Array.isArray(kids)) for (const kid of kids) indexTree(kid, children, into)
  return into
}

function carryTree(node: unknown, existing: Map<string, Obj>, shape: TreeShape, fileWins: boolean): void {
  if (!isPlainObject(node)) return
  if (typeof node.id === 'string') carryInto(node, existing.get(node.id), shape.node, fileWins)
  const kids = node[shape.children]
  if (Array.isArray(kids)) for (const kid of kids) carryTree(kid, existing, shape, fileWins)
}

/** Put the unknown fields of `existing` (as last written) into `incoming` (as being saved), at every level `shape` describes. Mutates `incoming`. */
export function carryInto(incoming: unknown, existing: unknown, shape: Shape, fileWins = false): void {
  switch (shape.kind) {
    case 'value':
      return
    case 'struct': {
      if (!isPlainObject(incoming) || !isPlainObject(existing)) return
      if (shape.same && !shape.same(incoming, existing)) return
      carryUnknown(incoming, existing, shape.keys, fileWins)
      for (const [key, sub] of Object.entries(shape.fields)) {
        if (Object.hasOwn(incoming, key) && Object.hasOwn(existing, key)) carryInto(incoming[key], existing[key], sub, fileWins)
      }
      return
    }
    case 'union': {
      if (!isPlainObject(incoming) || !isPlainObject(existing)) return
      const tag = incoming[shape.tag]
      if (typeof tag !== 'string' || tag !== existing[shape.tag] || !Object.hasOwn(shape.variants, tag)) return
      carryInto(incoming, existing, shape.variants[tag], fileWins)
      return
    }
    case 'map': {
      if (!isPlainObject(incoming) || !isPlainObject(existing)) return
      for (const [key, item] of Object.entries(incoming)) {
        if (Object.hasOwn(existing, key)) carryInto(item, existing[key], shape.item, fileWins)
      }
      return
    }
    case 'list': {
      if (!Array.isArray(incoming) || !Array.isArray(existing)) return
      // Each item on disk lends its fields to one saved item at most.
      const candidates = existing.filter(isPlainObject)
      for (const item of incoming) {
        if (!isPlainObject(item)) continue
        const match = shape.match(item, candidates)
        if (!match) continue
        candidates.splice(candidates.indexOf(match), 1)
        carryInto(item, match, shape.item, fileWins)
      }
      return
    }
    case 'tree':
      carryTree(incoming, indexTree(existing, shape.children, new Map()), shape, fileWins)
      return
  }
}

// --- Workspace file shapes -------------------------------------------------------

const POINT = struct<Point>({ x: true, y: true }, {})
const SIZE = struct<Size>({ width: true, height: true }, {})

type SplitNode = Extract<DockLayoutNode, { type: 'split' }>
type TabsNode = Extract<DockLayoutNode, { type: 'tabs' }>
export const DOCK_LAYOUT_SHAPE: TreeShape = {
  kind: 'tree',
  children: 'children',
  node: {
    kind: 'union', tag: 'type',
    variants: {
      // Children are walked by the tree, matched by id wherever they sit.
      split: struct<SplitNode>({ type: true, id: true, direction: true, children: true, ratios: true }, { children: VALUE }),
      tabs: struct<TabsNode>({ type: true, id: true, panelIds: true, activeIndex: true }, {}),
    } satisfies Record<DockLayoutNode['type'], StructShape>,
  },
}
const DOCK_ZONE = struct<DockZoneState>({ position: true, visible: true, size: true, layout: true }, { layout: DOCK_LAYOUT_SHAPE })
const WINDOW_DOCK = struct<WindowDockState>(
  { left: true, right: true, bottom: true, center: true },
  { left: DOCK_ZONE, right: DOCK_ZONE, bottom: DOCK_ZONE, center: DOCK_ZONE },
)
const DOCK_STATE = struct<DockStateSnapshot>({ zones: true }, { zones: WINDOW_DOCK })

const BROWSER_TAB = struct<BrowserTab>({ id: true, url: true, title: true, favicon: true, pinned: true }, {})
const PDF_PAGES_WINDOW = struct<PdfPagesWindowState>(
  { layout: true, size: true, auto: true, bounds: true, displayId: true },
  { bounds: struct<NonNullable<PdfPagesWindowState['bounds']>>({ x: true, y: true, width: true, height: true }, {}) },
)
const PANEL_SEARCH = struct<PanelSearchState>(
  {
    workspaceId: true, query: true, mode: true, includes: true, excludes: true, isRegex: true, matchCase: true,
    wholeWord: true, respectIgnore: true, kinds: true, extensions: true, includeArchived: true, limit: true,
    cursor: true, results: true,
  },
  // A result snapshot is replaced whole by each search: mixing two searches' results is wrong.
  { results: VALUE },
)

const PANEL_REF = struct<ProjectPanelRef>(
  {
    workingDirectory: true,
    titleIsDefault: true, questionSlideoutWidth: true, reviewSlideoutWidth: true, boardId: true,
    mapId: true, artifactId: true, type: true, title: true, name: true, owner: true,
    creatorActorId: true, requestedActorName: true, filePath: true, tabs: true, activeTabId: true,
    proxyUrl: true, browserJar: true, runsOn: true, onlyOn: true, documentType: true, initialPage: true, mediaTime: true,
    captionsOn: true, pdfThumbnails: true, pdfThumbnailsWidth: true, pdfPagesWindow: true,
    search: true, extensionId: true, extensionPanelId: true, extensionItemId: true,
    extensionRecordId: true, sourceEditorPanelId: true, outlineOpen: true, outlineWidth: true,
  },
  { tabs: listById(BROWSER_TAB), pdfPagesWindow: PDF_PAGES_WINDOW, search: PANEL_SEARCH },
)

const SECTION = struct<CanvasSection>(
  { id: true, name: true, bounds: true, colorKey: true, appearance: true, memberNodeIds: true },
  { bounds: struct<CanvasSection['bounds']>({ x: true, y: true, w: true, h: true }, {}) },
)
// Keep the retired marker known so a save cannot reintroduce it after migration.
const NODE = struct<CanvasNodeState, 'fittedToContents'>(
  {
    smartGroup: true, smartNeighbors: true, questionSlideoutWidth: true, reviewSlideoutWidth: true,
    id: true, origin: true, size: true, zOrder: true, creationIndex: true, preMaximizeOrigin: true,
    preMaximizeSize: true, fittedToContents: true, isPinned: true, dockLayout: true, animationState: true,
  },
  { origin: POINT, size: SIZE, preMaximizeOrigin: POINT, preMaximizeSize: SIZE, dockLayout: DOCK_LAYOUT_SHAPE },
)
const CANVAS = struct<CanvasSnapshot>(
  { id: true, sections: true, canvasNodes: true, zoomLevel: true, viewportOffset: true },
  { sections: listById(SECTION), canvasNodes: mapOf(NODE), viewportOffset: POINT },
)

export const WORKSPACE_SHAPE = struct<ProjectWorkspaceFile>(
  {
    version: true, name: true, nameIsDefault: true, color: true, dockState: true,
    panels: true, canvases: true, canvasesEmptied: true, mediaTranscripts: true,
  },
  { dockState: DOCK_STATE, panels: mapOf(PANEL_REF), canvases: mapOf(CANVAS), mediaTranscripts: VALUE },
)

// --- Session file shapes -----------------------------------------------------------

const AGENT_SESSION = struct<TerminalAgentSession>({ agentId: true, sessionId: true, cwd: true }, {}, sameField('sessionId'))
const CODING_AGENT_RUN = struct<CodingAgentRun>(
  {
    id: true, agentId: true, panelId: true, title: true, ownerPanelId: true, prompt: true, createdAt: true,
    worktreeId: true, ownsWorktree: true, background: true, followUps: true, endedAt: true, exitCode: true,
    stoppedAt: true, appliedAt: true, appliedToBranch: true, keptAt: true,
  },
  // Follow-ups have no id: one is the same follow-up when its prompt and time are.
  { followUps: listByFields(struct<NonNullable<CodingAgentRun['followUps']>[number]>({ prompt: true, sentAt: true }, {}), ['prompt', 'sentAt']) },
  sameField('id'),
)
const CODING_AGENT_LAUNCH = struct<CodingAgentLaunch>(
  { runId: true, agentId: true, title: true, prompt: true, ownerPanelId: true, ownsWorktree: true, background: true, worktreeId: true },
  {},
  sameField('runId'),
)
const WORKTREE = struct<WorktreeMeta>({ id: true, path: true, color: true, label: true, prNumber: true }, {})
// Addresses have no id: one is the same address when its host, user and port are.
const SERVER_ADDRESS = struct<ServerAddress>({ host: true, user: true, port: true }, {})
type ServerConnection = Extract<RuntimeConnection, { kind: 'server' }>
type WslConnection = Extract<RuntimeConnection, { kind: 'wsl' }>
const CONNECTION: UnionShape = {
  kind: 'union', tag: 'kind',
  variants: {
    local: struct<Extract<RuntimeConnection, { kind: 'local' }>>({ kind: true }, {}),
    // Another server (or distro) carries nothing from the one it replaced.
    server: struct<ServerConnection>(
      {
        kind: true, runtimeId: true, host: true, user: true, port: true, remotePath: true, serverId: true,
        serverFolder: true, serverPlatform: true, serverName: true, addresses: true,
      },
      { addresses: listByFields(SERVER_ADDRESS, ['host', 'user', 'port']) },
      sameField('runtimeId'),
    ),
    wsl: struct<WslConnection>({ kind: true, runtimeId: true, distro: true, distroPath: true }, {}, sameField('runtimeId')),
  } satisfies Record<RuntimeConnection['kind'], StructShape>,
}

const QUICK_CHATS = listByFields(struct<import('../shared/types').QuickChatState>(
  { chatId: true, offset: true, size: true, manual: true },
  { offset: POINT, size: struct<{ w:number; h:number }>({ w:true, h:true }, {}) },
), ['chatId'])

const SESSION_PANEL = struct<ProjectSessionPanel>(
  {
    zoom: true, panelId: true, attachedChat: true, quickChats: true, attachedChatRatio: true, ptyId: true,
    workingDirectory: true, unsavedContent: true, worktreeId: true, agentSession: true, codingAgentRun: true,
  },
  { quickChats: QUICK_CHATS, agentSession: AGENT_SESSION, codingAgentRun: CODING_AGENT_RUN },
)

const PANEL_STATE = struct<PanelState>(
  {
    attachedChat: true, quickChats: true, attachedChatRatio: true, zoom: true, questionSlideoutWidth: true, reviewSlideoutWidth: true,
    boardId: true, mapId: true, artifactId: true, id: true, type: true, title: true, isDirty: true, name: true,
    owner: true, creatorActorId: true, placementGroupId: true, filePath: true, outlineOpen: true, outlineWidth: true,
    sourceEditorPanelId: true, tabs: true, activeTabId: true, proxyUrl: true, browserJar: true, diffMode: true,
    markdownPreview: true, unsavedContent: true, cwd: true, requestedActorName: true, spawnedAgent: true,
    workerIdentity: true, documentType: true, initialPage: true, mediaTime: true, captionsOn: true,
    pdfThumbnails: true, pdfThumbnailsWidth: true, pdfPagesWindow: true, search: true, worktreeId: true,
    titleUserOverridden: true, titleIsDefault: true, ptyEpoch: true, agentSession: true, codingAgentRun: true,
    codingAgentLaunch: true, extensionId: true, extensionPanelId: true, extensionItemId: true,
    extensionRecordId: true, initialChatId: true, reopenedReadOnly: true,
  },
  {
    quickChats: QUICK_CHATS, tabs: listById(BROWSER_TAB),
    workerIdentity: struct<WorkerIdentity>({ actorId: true, displayName: true, parentActorId: true }, {}, sameField('actorId')),
    pdfPagesWindow: PDF_PAGES_WINDOW, search: PANEL_SEARCH, agentSession: AGENT_SESSION,
    codingAgentRun: CODING_AGENT_RUN, codingAgentLaunch: CODING_AGENT_LAUNCH,
  },
)
const CANVAS_LAYOUT = struct<CanvasLayoutSnapshot>(
  { sections: true, nodes: true, viewportOffset: true, zoomLevel: true },
  { sections: listById(SECTION), nodes: mapOf(NODE), viewportOffset: POINT },
)
// Main's dock-window list adds the live window's id (`listDockWindows`), which
// the type doesn't name; it is this release's own, so it is known, never carried.
const DOCK_WINDOW = struct<DetachedDockWindowSnapshot, 'windowId'>(
  { dockState: true, panels: true, bounds: true, workspaceId: true, terminalCwds: true, canvasStates: true, windowId: true },
  {
    dockState: DOCK_STATE, panels: mapOf(PANEL_STATE),
    bounds: struct<DetachedDockWindowSnapshot['bounds']>({ x: true, y: true, width: true, height: true }, {}),
    terminalCwds: VALUE, canvasStates: mapOf(CANVAS_LAYOUT),
  },
)
/** Dock windows have no id: a saved window is the one on disk that shares the most of its panels (panel ids are unique across windows); none shared, no match. */
const DOCK_WINDOWS: ListShape = {
  kind: 'list', item: DOCK_WINDOW,
  match: (incoming, candidates) => {
    const panels = isPlainObject(incoming.panels) ? Object.keys(incoming.panels) : []
    let best: Obj | undefined
    let most = 0
    for (const candidate of candidates) {
      const theirs = candidate.panels
      const shared = isPlainObject(theirs) ? panels.filter(id => Object.hasOwn(theirs, id)).length : 0
      if (shared > most) { best = candidate; most = shared }
    }
    return best
  },
}

export const SESSION_SHAPE = struct<ProjectSessionFile>(
  { version: true, workspaceId: true, closedCanvasIds: true, panels: true, dockWindows: true, worktrees: true, connection: true },
  { panels: mapOf(SESSION_PANEL), dockWindows: DOCK_WINDOWS, worktrees: listById(WORKTREE), connection: CONNECTION },
)

// --- Entry points ----------------------------------------------------------------

/** A copy of `incoming` with what `existing` (the file as last written) holds that this release doesn't know put back. The caller's object is not changed. `fileWins`: an unknown field the save holds too takes the file's value. */
export function carryUnknownFields<T>(incoming: T, existing: unknown, shape: Shape, opts: { fileWins?: boolean } = {}): T {
  if (!isPlainObject(existing) || !isPlainObject(incoming)) return incoming
  const copy = structuredClone(incoming)
  carryInto(copy, existing, shape, opts.fileWins ?? false)
  return copy
}

/** `incoming` (the renderer's workspace.json) with the unknown fields of `existing` (the file as last written) put back. */
export function carryUnknownWorkspaceFields<T extends ProjectWorkspaceFile>(incoming: T, existing: unknown): T {
  return carryUnknownFields(incoming, existing, WORKSPACE_SHAPE)
}

/** Same for session.json. */
export function carryUnknownSessionFields<T extends ProjectSessionFile>(incoming: T, existing: unknown): T {
  return carryUnknownFields(incoming, existing, SESSION_SHAPE)
}

/** Parse the file as last written; anything unreadable carries nothing. */
export function parseExisting(raw: string | null | undefined): unknown {
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}
