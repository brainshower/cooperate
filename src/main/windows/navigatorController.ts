// Main chooses the workspace to display. The window and views are owned by
// navigatorWindow.ts, so following another workspace never moves the window.
import {
  restorableBounds, type DisplayArea, type NavigatorBounds, type NavigatorHostMessage, type NavigatorState, type NavigatorStatus,
} from '../../shared/navigator'

export type { NavigatorHostMessage, NavigatorStatus }

export interface NavigatorViewRequest {
  windowId: number
  generation: number
}

export interface NavigatorDeps {
  load: () => NavigatorState
  save: (state: NavigatorState, now: boolean) => void
  displays: () => DisplayArea[]
  activeMainWindow: () => number | undefined
  mainWindows: () => number[]
  sendHost: (windowId: number, message: NavigatorHostMessage) => void
  broadcastStatus: (status: NavigatorStatus) => void
  presentView: (view: NavigatorViewRequest) => boolean
  discardView: (view: NavigatorViewRequest) => void
  closeWindow: () => void
}

export class NavigatorController {
  private state: NavigatorState
  private displayed: NavigatorViewRequest | null = null
  private pending: NavigatorViewRequest | null = null
  private generation = 0
  private quitting = false

  constructor(private deps: NavigatorDeps) {
    const saved = deps.load()
    this.state = saved.poppedOut && saved.bounds && !restorableBounds(saved, deps.displays())
      ? { ...saved, poppedOut: false }
      : saved
    if (this.state !== saved) deps.save(this.state, true)
  }

  getState(): NavigatorState { return this.state }
  getHost(): number | null { return this.pending?.windowId ?? this.displayed?.windowId ?? null }

  status(): NavigatorStatus {
    return { poppedOut: this.state.poppedOut, follow: this.state.follow, mainWindows: this.deps.mainWindows().length }
  }

  hostMessageFor(windowId: number): NavigatorHostMessage {
    this.reconcile()
    const view = this.pending?.windowId === windowId ? this.pending : this.displayed
    return view?.windowId === windowId ? { generation: view.generation } : null
  }

  isPending(windowId: number, generation: number): boolean {
    return this.pending?.windowId === windowId && this.pending.generation === generation
  }

  setPoppedOut(poppedOut: boolean): void {
    if (this.state.poppedOut === poppedOut) return
    this.update({ ...this.state, poppedOut })
    this.reconcile()
  }

  setFollow(follow: boolean): void {
    if (this.state.follow === follow) return
    this.update({ ...this.state, follow })
    this.reconcile()
  }

  mainWindowFocused(): void {
    if (this.state.follow) this.reconcile()
  }

  mainWindowsChanged(): void {
    this.deps.broadcastStatus(this.status())
  }

  mainWindowClosed(windowId: number): void {
    if (this.pending?.windowId === windowId) {
      const old = this.pending
      this.pending = null
      this.discard(old, false)
    }
    if (this.displayed?.windowId === windowId) {
      const old = this.displayed
      this.displayed = null
      this.discard(old, false)
    }
    this.reconcile({ excluded: windowId })
    this.deps.broadcastStatus({ ...this.status(), mainWindows: this.deps.mainWindows().filter(id => id !== windowId).length })
  }

  viewReady(windowId: number, generation: number, ready: boolean): void {
    const view = this.pending
    if (!view || !this.isPending(windowId, generation) || this.quitting) return
    if (!ready || !this.deps.presentView(view)) {
      this.pending = null
      this.discard(view)
      if (!this.displayed) this.setPoppedOut(false)
      return
    }
    const old = this.displayed
    this.pending = null
    this.displayed = view
    this.discard(old)
  }

  /** A renderer reload closes its child document. Keep the native window and
   * let the replacement renderer request its new document once it is ready. */
  viewClosed(view: NavigatorViewRequest): void {
    if (this.quitting) return
    if (this.displayed?.generation === view.generation) this.displayed = null
    else if (this.pending?.generation === view.generation) this.pending = null
    else return
    this.reconcile({ preferred: view.windowId })
  }

  windowClosed(): void {
    if (!this.quitting) this.setPoppedOut(false)
  }

  boundsChanged(bounds: NavigatorBounds, displayId?: number): void {
    this.update({ ...this.state, bounds, ...(displayId !== undefined ? { displayId } : {}) }, false)
  }

  displayRemoved(displayId: number): void {
    if (this.state.poppedOut && this.state.displayId === displayId) this.setPoppedOut(false)
  }

  quit(): void { this.quitting = true }

  private reconcile({ excluded, preferred }: { excluded?: number; preferred?: number } = {}): void {
    if (this.quitting) return
    const live = this.deps.mainWindows().filter(id => id !== excluded)
    const current = this.displayed?.windowId ?? this.pending?.windowId
    const pinned = this.state.follow ? undefined : current ?? preferred
    const active = this.deps.activeMainWindow()
    const next = !this.state.poppedOut ? undefined
      : pinned !== undefined && live.includes(pinned) ? pinned
        : active !== undefined && live.includes(active) ? active : live[0]

    if (next === undefined) {
      const { pending, displayed } = this
      this.pending = this.displayed = null
      this.discard(pending)
      this.discard(displayed)
      this.deps.closeWindow()
      return
    }
    if (this.pending?.windowId === next) return
    const oldPending = this.pending
    this.pending = null
    this.discard(oldPending)
    if (this.displayed?.windowId === next) return
    const generation = ++this.generation
    this.pending = { windowId: next, generation }
    this.deps.sendHost(next, { generation })
  }

  private discard(view: NavigatorViewRequest | null, notify = true): void {
    if (!view) return
    if (notify) this.deps.sendHost(view.windowId, null)
    this.deps.discardView(view)
  }

  private update(next: NavigatorState, announce = true): void {
    this.state = next
    this.deps.save(next, announce)
    if (announce) this.deps.broadcastStatus(this.status())
  }
}
