import type { WorkspaceSearchOptions, WorkspaceSearchResult, WorkspaceReadResult, WorkspaceSearchStatus, WorkspaceOutlineResult } from './workspaceSearch'
// =============================================================================
// Ambient typings for the host API global (`window.<extensionGlobal>`)
// injected into extension webview guests by src/preload/extensionHost.ts. Mirrors the reverse-API surface implemented by the
// main-process extension handlers. Methods not yet supported in Phase 1 still
// exist and resolve/reject with a clear "unsupported" result so feature
// detection via `cate.version` works.
// =============================================================================

/** Theme tokens handed to a guest by `cate.theme.get()`. */
export interface CateHostTheme {
  id: string
  type: 'dark' | 'light'
  /** Merged app CSS-var palette (key without leading `--`). */
  app: Record<string, string>
  /** Terminal ANSI palette. */
  terminal: Record<string, string>
  /** The shadcn variables the host sets on the panel's page (`--background`,
   *  `--primary`, `--chart-1` …), as an artifact gets them. */
  vars?: Record<string, string>
}

/** Result of one agent turn (`cate.agent.send`): the flattened
 *  `text` for convenience plus the raw final assistant `message` from pi (its role
 *  and content blocks — text, tool calls, etc.), or null if the turn produced none. */
export interface CodingTurnResult {
  text: string
  message: Record<string, unknown> | null
}

/** Workspace context handed to a guest by `cate.workspace.get()`. */
export interface CateHostWorkspace {
  rootPath: string | null
  branch: string | null
  worktree: string | null
}

export interface CateHostStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
  panel: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
  }
  /** Subscribe to storage changes (external edits or writes from other panels).
   *  Returns an unsubscribe function. */
  onChange(cb: (key?: string) => void): () => void
}

export interface CatePanel {
  /** This panel instance's id. */
  readonly id: string
  setTitle(title: string): Promise<void>
  /** List panels across this workspace's windows (requires the `panel` scope).
   *  THE single enumeration surface: the
   *  focused entry answers "what is the user looking at", and browser panels
   *  carry their `url` (there is no separate browser list). */
  list(): Promise<CatePanelInfo[]>
  /** Reveal/focus a panel by id (requires the `panel` scope). */
  focus(panelId: string): Promise<unknown>
  /** Close a panel through its normal dirty/running confirmation path. Does not
   *  reveal or focus the panel first (requires the `panel` scope). */
  close(panelId: string): Promise<unknown>
  /** What this panel shows: its item, the record it was asked to land on, and
   *  whether the item can be changed right now. */
  context(): Promise<CatePanelContext>
  /** The panel was asked to land on a record (also when it is already open).
   *  Returns an unsubscribe function. */
  onOpenRecord(cb: (record: string) => void): () => void
  /** Center and highlight a record. Optionally report its bounds in guest viewport CSS pixels. */
  onRevealRecord(cb: (record: string) => CateRecordReveal | Promise<CateRecordReveal>): () => void
  /** The context changed: the item was renamed, archived or restored, or
   *  became read-only. Returns an unsubscribe function. */
  onContextChange(cb: (context: CatePanelContext) => void): () => void
  /** Offer Fit to Contents using the guest viewport size in CSS pixels. Pass null to withdraw it. */
  setContentSize(size: { width: number; height: number } | null): void
  /** Offer View update in the panel footer for a change that would interrupt the current edit.
   *  A new offer replaces the old one. The returned function withdraws this offer. */
  deferUpdate(apply: () => void | Promise<void>): () => void
  /** Flush an in-progress edit before the user applies a deferred reload or reveal.
   *  Rejecting leaves the offered action pending. Returns an unsubscribe function. */
  onBeforeUpdate(prepare: () => void | Promise<void>): () => void
  /** Tell the host the panel's first render is on screen. Without it within
   *  15 s, the frame shows "This extension didn't load". */
  ready(): void
}

export type CateRecordReveal = boolean | { shown: true; bounds: { x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number } }

/** Why an item can't be changed right now. */
export type CateReadOnlyReason = 'archived' | 'upgrade-failed' | 'newer-version'

export interface CatePanelContext {
  item: { id: string; name: string; kind: string } | null
  record: string | null
  readOnly: null | CateReadOnlyReason
}

/** Who made a change to an item. */
export type CateChangeBy =
  | { kind: 'user'; through?: string }
  | { kind: 'agent'; id: string; name: string }
  | { kind: 'cate'; reason: 'upgrade' | 'revert' }
  | { kind: 'file' }

/** One applied set of changes to the panel's open item. */
export interface CateDataChange {
  /** Source rows supplied by a completed refresh. Preserve selection when the row remains. */
  sources?: Record<string, {rows: Array<{id: string | number | null; fields: Record<string, unknown>}>; problems: unknown[]}>
  action?: string
  item: string
  changes: Array<{ action: string; record?: string; kind?: string; fields?: string[] }>
  by: CateChangeBy
}

/** A refused data call. Refusals are returned, not thrown. */
export interface CateDataRefusal { ok: false; code: string; message: string; [detail: string]: unknown }

type CateDataCommandName = import('./dataCommands').DataCommand

/** The data commands, as the user: `cate.data.<command>(args)` takes the same
 *  arguments and returns the same results as the `data_<command>` agent tools.
 *  A panel changes its own extension's items freely, and another extension's
 *  data only as its manifest declares (`reads`, `changes`). */
export type CateData = {
  [Command in CateDataCommandName]: (args?: Record<string, unknown>) => Promise<unknown | CateDataRefusal>
} & {
  /** Every change to this panel's open item, from any source, with who made
   *  it. Returns an unsubscribe function. */
  onChange(cb: (change: CateDataChange) => void): () => void
  /** A URL this panel can show an attached file from. */
  attachmentUrl(args: { item: string; record: string; name: string }): Promise<string>
}

/** One open panel, as reported by `cate.panel.list()`. `filePath` is the bare
 *  runtime path (same form as `workspace.get().rootPath`), present for panels
 *  backed by a file (editors, documents). `url` is present for browser panels
 *  (empty while on the start page). */
export interface CatePanelInfo {
  panelId: string
  type: string
  title: string
  focused: boolean
  filePath?: string
  url?: string
  /** Extension panels only: the extension the panel belongs to. */
  extensionId?: string | null
  /** Extension panels only: the item the panel shows, or null when it shows
   *  none (or its item was deleted). */
  item?: { id: string; name: string; kind: string } | null
}

/** A file the user dragged onto this extension's panel, delivered to
 *  `cate.files.onDrop`. The host reads the file (the user gesture authorises it),
 *  so the guest never touches the filesystem. `text` is the UTF-8 content, capped
 *  by the host; `truncated` flags when the file was larger than the cap. */
export interface CateDroppedFile {
  /** Base name, e.g. `019f0072-….jsonl`. */
  name: string
  /** Absolute path on disk, or null for an OS drop with no resolvable path. */
  path: string | null
  /** UTF-8 file content (possibly truncated). */
  text: string
  /** Byte size on disk when known. */
  size?: number
  /** True when `text` was cut to the host's size cap. */
  truncated?: boolean
}

/** One interactable element in an accessibility `snapshot()`. `ref` is an opaque,
 *  generation-scoped handle to pass back to browser actions. */
export interface CateBrowserRef {
  ref: string
  role: string
  name: string
  value?: string
  disabled?: boolean
  checked?: boolean
  expanded?: boolean
  selected?: boolean
  focused?: boolean
}

/** Accessibility snapshot of a browser panel, from `cate.browser.snapshot()`. */
export interface CateBrowserSnapshot {
  /** Generation id embedded into every ref; a ref from an older generation is stale. */
  snapshotId: string
  url: string
  title: string
  refs: CateBrowserRef[]
}

export type CateActionResult = {ok: true; action: string; result?: unknown; changed: string[]; change?: string} |
  {ok: false; code: string; message: string; details: unknown}

export interface CateHost {
  /** API version int, for feature detection. */
  version(): Promise<number>
  panel: CatePanel
  workspace: {
    get(): Promise<CateHostWorkspace>
    search(options: WorkspaceSearchOptions): Promise<WorkspaceSearchResult>
    read(path: string, opts?: { section?: string }): Promise<WorkspaceReadResult>
    status(): Promise<WorkspaceSearchStatus>
    outline(path: string): Promise<WorkspaceOutlineResult>
  }
  theme: {
    get(): Promise<CateHostTheme>
    /** The user switched theme. The panel's CSS variables are already updated
     *  when this fires. Returns an unsubscribe function. */
    onChange(cb: (theme: CateHostTheme) => void): () => void
  }
  /** Extension data: items and their records. */
  data: CateData
  actions: {
    /** Runs on the panel's own item; `item` may only name that item (by id or name). */
    call(action: string, input?: Record<string, unknown>, options?: {item?: string; dryRun?: boolean}): Promise<CateActionResult>
    /** From a user-activated row control. The host checks the row before sending the request. */
    askToFix(source: string, row: string | number, problem: string): Promise<{ok: true} | CateDataRefusal>
    undo(change: string): Promise<CateActionResult>
    refresh(): Promise<CateActionResult>
    describe(): Promise<CateActionResult>
  }
  extension: {
    /** Open another item (of any installed extension) beside this panel,
     *  without taking focus; `record` lands on a record. */
    open(args: { item: string; record?: string }): Promise<unknown | CateDataRefusal>
  }
  editor: {
    /** Opens in the background: no focus, selection, tab, or camera change. */
    openFile(path: string, opts?: { page?: number; line?: number; column?: number }): Promise<unknown>
  }
  links: {
    /** Open a link the user just clicked in the panel; refused (`no-user-action`)
     *  outside a click or key press. `https://…` opens in a new browser panel;
     *  `cooperate:board/<board>[/<card>]`, `cooperate:map/<map>[/<node>]`,
     *  `cooperate:item/<item>[/<record>]` and `cooperate:artifact/<id>` show that
     *  thing; anything else is a file or folder path, opened the way the Markdown
     *  preview opens one: from the workspace root, then as written, `~/` from the
     *  home folder of the workspace's computer, `#L12` or `#heading` to land
     *  inside it. A file outside the workspace opens too: the click lets the
     *  user's window read that one file (never the panel). Refusal codes: `no-user-action`, `panel-only`, `bad-link`,
     *  `not-found`, `no-workspace`, and `not-opened` (with a message) for
     *  anything else that went wrong. */
    open(href: string): Promise<{ ok: true; panelId?: string | null } | { ok: false; code: string; message?: string }>
  }
  canvas: {
    /** Open a new panel in the background without changing focus/selection,
     *  switching tabs, or moving the camera. Only the fields declared here are
     *  honored by the host; `position` pins the panel to that canvas point.
     *  `filePath` is confined to the
     *  workspace root. For `type: 'extension'`, `extensionPanelId` is required and
     *  `extensionId` defaults to the calling extension. */
    createPanel(
      type: string,
      opts?: {
        position?: { x: number; y: number }
        url?: string
        filePath?: string
        extensionId?: string
        extensionPanelId?: string
      },
    ): Promise<unknown>
  }
  ui: {
    notify(message: string, level?: 'info' | 'warn' | 'error'): Promise<unknown>
  }
  /** Files dropped onto this panel (from the OS or Cate's file explorer). Requires
   *  the `files.drop` scope; the host reads each file and hands the guest its
   *  content, so the extension never gets raw filesystem access. */
  files: {
    /** Subscribe to drops on this panel. Returns an unsubscribe function. */
    onDrop(cb: (files: CateDroppedFile[]) => void): () => void
  }
  /** Drive Cate's bundled agent (requires the `agent` scope + first-use user
   *  consent). pi owns all conversation state on its session file; the handle
   *  returned by `open` is that file's path, so a conversation can be resumed
   *  later with nothing persisted on Cate's side. Turn-based: each `send`
   *  resolves on the agent's terminal `agent_settled` (a turn can take minutes). One
   *  live session per extension; one turn in flight per session. */
  agent: {
    /** Open (or `resume` a previous) session; returns its handle. */
    open(opts?: { resume?: string }): Promise<{ sessionId: string } | { error: string }>
    /** Run one turn on an open session; returns the final assistant message. */
    send(sessionId: string, prompt: string): Promise<CodingTurnResult | { error: string }>
    /** Tear down the live session (pi's jsonl stays; reopen via `resume`). */
    dispose(sessionId: string): Promise<unknown>
    /** Abort the in-flight turn of this extension's session. */
    cancel(): Promise<unknown>
  }
  /** Drive Cate's browser panels (requires the `browser` scope). These panels
   *  hold the user's real, logged-in browser session — cookies, auth, and all —
   *  so anything the user can reach while signed in, the extension can too. Treat
   *  it accordingly. Every method targets a single panel; `panelId` picks it, and
   *  when omitted the host uses the focused (or only) browser panel. `open` can
   *  point an existing panel at a URL or spawn one. `snapshot` returns opaque
   *  element `ref`s to feed back to `click`/`type`; re-snapshot after any
   *  navigation because refs don't survive it. `screenshot` returns a host
   *  filesystem `path`; a webview guest can't read it directly, but a
   *  server-backed extension can. */
  browser: {
    /** Point a panel at `url` (or auto-place a new background panel); resolves
     *  after the webview is mounted and returns the target panel + url.
     *  To enumerate open browser panels, use `cate.panel.list()`. */
    open(opts: { url: string; panelId?: string }): Promise<{ panelId: string; url: string }>
    /** Reload a panel. */
    reload(opts?: { panelId?: string }): Promise<{ ok: true }>
    /** Capture a screenshot; returns a host filesystem path. */
    screenshot(opts?: { panelId?: string }): Promise<{ path: string }>
    /** Accessibility snapshot with interactable element refs. */
    snapshot(opts?: { panelId?: string }): Promise<CateBrowserSnapshot>
    /** Auto-wait for actionability, then click with trusted pointer input. */
    click(opts: { ref: string; panelId?: string; includeSnapshot?: boolean }): Promise<{ ok: true; snapshot?: CateBrowserSnapshot }>
    /** Fill with trusted keyboard input. `type` is retained as an alias. */
    fill(opts: { ref: string; text: string; panelId?: string; includeSnapshot?: boolean }): Promise<{ ok: true; snapshot?: CateBrowserSnapshot }>
    type(opts: { ref: string; text: string; panelId?: string; includeSnapshot?: boolean }): Promise<{ ok: true; snapshot?: CateBrowserSnapshot }>
    /** Wait for load, text, text disappearance, URL glob, or ref state. */
    wait(opts?: {
      panelId?: string
      timeoutMs?: number
      includeSnapshot?: boolean
      condition?:
        | { kind: 'load' }
        | { kind: 'text' | 'textGone' | 'url'; value: string }
        | { kind: 'ref'; ref: string; state: 'visible' | 'hidden' | 'attached' | 'detached' }
    }): Promise<{ url: string; title: string; loading: boolean; snapshot?: CateBrowserSnapshot }>
    /** Press a named key (Enter, Tab, Escape, Backspace, Delete, Space, arrows,
     *  PageUp/PageDown, Home, End) as trusted input. With `ref` the element is
     *  focused first; without it the key goes to the guest's current focus. */
    press(opts: { key: string; ref?: string; panelId?: string; includeSnapshot?: boolean }): Promise<{ ok: true; snapshot?: CateBrowserSnapshot }>
  }
  storage: CateHostStorage
}

// The property is the registry's `pinned.extensionGlobal` (resources/brand/brand.json). A
// .d.ts can't read the registry, so it is written out here; extensionHost.test.ts
// fails when the two differ.
declare global {
  interface Window {
    cooperate: CateHost
  }
}
