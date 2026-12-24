import type { PortalInputEvent, PortalWebview } from '../portalRegistry'
import { emitAgentCursor, type AgentCursorEvent } from './agentCursor'

// A joined workspace's browser panel (Always-On Server REQ-023, REQ-024): the
// page runs on the server, so this window holds no page at all. This facade
// gives the panel the same narrow contract a native view does (its toolbar,
// address field and events work unchanged); commands and input go to the
// server's `browser` service, and the server's pictures go to the panel's
// picture (BrowserPicture.tsx). The agent's cursor on the server's page comes
// with them (`cursor` events) and is drawn over the picture (Build Spec C-17).

type Listener = (event: any) => void

export interface ServedPictureEvent {
  seq: number
  width: number
  height: number
  bytes: Uint8Array
}

export interface ServedPageState {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
}

export type ServedAnswer = { ok: true; value: unknown } | { ok: false; code?: string; message?: string }

const views = new Map<string, Set<ServedBrowserView>>()
let listening = false

function ensureEventBridge(): void {
  if (listening) return
  listening = true
  window.electronAPI.onServedBrowserEvent((event, bin) => {
    for (const view of views.get(event.panelId) ?? []) view.accept(event, bin)
  })
}

/** Tests: forget the event bridge and every view. */
export function resetServedBrowserViewsForTests(): void {
  listening = false
  views.clear()
}

export class ServedBrowserView implements PortalWebview {
  private state: ServedPageState = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false }
  private readonly listeners = new Map<string, Set<Listener>>()
  private pictureListener: ((picture: ServedPictureEvent) => void) | null = null
  private stoppedListener: (() => void) | null = null
  private disposed = false
  /** The page's web contents, told only to the server's own window (step 18b): the agent's commands drive it. */
  private contentsId = -1

  constructor(readonly panelId: string, readonly workspaceId: string) {
    ensureEventBridge()
    const set = views.get(panelId) ?? new Set<ServedBrowserView>()
    set.add(this)
    views.set(panelId, set)
  }

  /** Calls the server's `browser` service for this panel. */
  call(method: string, ...args: unknown[]): Promise<ServedAnswer> {
    if (this.disposed && method !== 'close') return Promise.resolve({ ok: false, code: 'closed' })
    return window.electronAPI.servedBrowserCall(this.workspaceId, this.panelId, method, args)
      .catch((error: unknown) => ({ ok: false as const, message: String((error as Error)?.message ?? error) }))
  }

  /** Opens (or joins) the page on the server; the answer says if it can't run there. */
  async open(options: { restoring?: boolean; url: string; jar: string; width: number; height: number; scale: number; visible: boolean }): Promise<ServedAnswer> {
    const answer = await this.call('open', options)
    if (answer.ok) {
      const value = answer.value as { state?: ServedPageState; contentsId?: unknown } | null
      if (value?.state) this.state = { ...value.state }
      if (typeof value?.contentsId === 'number' && !this.disposed) {
        this.contentsId = value.contentsId
        // The page may have loaded before this window showed it: the panel
        // registers it for the agent now, as at a page's dom-ready.
        if (!this.state.loading) for (const listener of this.listeners.get('dom-ready') ?? []) listener({ type: 'dom-ready' })
      }
    }
    return answer
  }

  onPicture(listener: ((picture: ServedPictureEvent) => void) | null): void { this.pictureListener = listener }
  onStopped(listener: (() => void) | null): void { this.stoppedListener = listener }

  accept(event: { kind: string; seq?: number; width?: number; height?: number; event?: unknown; cursor?: unknown }, bin?: Uint8Array): void {
    if (this.disposed) return
    if (event.kind === 'cursor') {
      const cursor = event.cursor as Omit<AgentCursorEvent, 'label'> | undefined
      if (cursor && typeof cursor.kind === 'string') emitAgentCursor(this.panelId, { ...cursor, label: '' })
      return
    }
    if (event.kind === 'picture' && bin && typeof event.seq === 'number') {
      this.pictureListener?.({ seq: event.seq, width: event.width ?? 0, height: event.height ?? 0, bytes: bin })
      return
    }
    if (event.kind === 'stopped') { this.stoppedListener?.(); return }
    if (event.kind !== 'event' || !event.event) return
    const page = event.event as { type: string; url?: string; title?: string; state?: ServedPageState }
    if (page.state) this.state = { ...page.state }
    switch (page.type) {
      case 'did-navigate':
      case 'did-navigate-in-page':
        if (page.url) this.state.url = page.url
        break
      case 'page-title-updated':
        if (page.title) this.state.title = page.title
        break
      case 'did-start-loading':
        this.state.loading = true
        break
      case 'did-stop-loading':
      case 'did-fail-load':
        this.state.loading = false
        break
    }
    // A password field on the server's page took focus: read as a <webview>'s `ipc-message`, as a
    // native view's is, so the panel offers the server's saved sign-ins (Remote Works Like Local REQ-038).
    if (page.type === 'password-focus') {
      const message = { channel: 'cate-browser-password-focus', args: [(page as { payload?: unknown }).payload] }
      for (const listener of this.listeners.get('ipc-message') ?? []) listener(message)
      return
    }
    for (const listener of this.listeners.get(page.type) ?? []) listener(page)
  }

  dispose(): void {
    if (this.disposed) return
    void this.call('close')
    this.disposed = true
    views.get(this.panelId)?.delete(this)
    this.listeners.clear()
    this.pictureListener = null
    this.stoppedListener = null
  }

  private command(command: Record<string, unknown>): Promise<ServedAnswer> { return this.call('command', command) }

  getWebContentsId(): number { return this.contentsId }
  getURL(): string { return this.state.url }
  getTitle(): string { return this.state.title }
  isLoading(): boolean { return this.state.loading }
  canGoBack(): boolean { return this.state.canGoBack }
  canGoForward(): boolean { return this.state.canGoForward }
  loadInitialURL(url: string): void { if (!this.state.url || this.state.url === 'about:blank') this.loadURL(url) }
  loadURL(url: string): void { void this.command({ op: 'loadURL', url }) }
  reload(): void { void this.command({ op: 'reload' }) }
  reloadIgnoringCache(): void { void this.command({ op: 'reload' }) }
  goBack(): void { void this.command({ op: 'goBack' }) }
  goForward(): void { void this.command({ op: 'goForward' }) }
  focus(): void { /* the picture takes the keys; nothing to focus on the server */ }
  executeJavaScript(): Promise<unknown> {
    // The page's scripts stay on the server (INV-05): nothing is run from here.
    return Promise.resolve(null)
  }
  async readSelection(): Promise<string | null> {
    const answer = await this.call('copy')
    return answer.ok && typeof answer.value === 'string' && answer.value ? answer.value : null
  }
  sendInputEvent(_event: PortalInputEvent): Promise<void> { return Promise.resolve() }
  capturePage(): Promise<string | null> { return Promise.resolve(null) }
  setLayout(): void { /* the picture sends its own layout */ }
  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(type, set)
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }
}
