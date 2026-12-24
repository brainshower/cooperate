// A press that begins in a guest page (an artifact's frame, an extension's
// panel) and is released outside it. The guest is a <webview>: once the pointer
// has left it, the release goes to the page that embeds it, and the guest never
// hears it. Whatever the guest was doing with the press (a drag, a slider, a
// selection) would then carry on with no button down. So the guest remembers
// the press it has not seen released, and ends it when its host says the
// pointer was released on its side, or when the pointer comes back with no
// button down, whichever is first.
//
// The release is given to the page as the events it would have had: a
// `pointerup` and a `mouseup` at the last place the pointer was seen. Nothing
// here knows what the page does with them.
//
// Used by the artifact frame (src/artifact-frame/main.tsx) and by the panel
// preload (src/preload/extensionHost.ts). No imports: a preload must stay one file.

interface Held { pointerId: number; pointerType: string; isPrimary: boolean; target: EventTarget | null; x: number; y: number }

export interface HeldPointer {
  /** End the press the page has not seen released. False when there is none. */
  release(): boolean
  /** Whether a press is waiting for its release. */
  held(): boolean
  /** Stop listening. */
  stop(): void
}

export function trackHeldPointer(doc: Document, onPressEnd?: () => void): HeldPointer {
  let current: Held | null = null
  const view = doc.defaultView
  // Every end of a press, seen or given, goes through here.
  const state = {
    get held(): Held | null { return current },
    set held(next: Held | null) { const ended = current !== null && next === null; current = next; if (ended) onPressEnd?.() },
  }

  const release = (): boolean => {
    if (!state.held || !view) return false
    const { pointerId, pointerType, isPrimary, target, x, y } = state.held
    state.held = null
    const on = target && (target as Node).isConnected ? target : doc
    const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: 0 }
    // jsdom has no PointerEvent in some versions; a browser always has.
    const Pointer = (view as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent
    if (Pointer) on.dispatchEvent(new Pointer('pointerup', { ...init, pointerId, pointerType, isPrimary }))
    on.dispatchEvent(new view.MouseEvent('mouseup', init))
    return true
  }

  const onDown = (event: PointerEvent): void => {
    // The main button only: a right-button press opens a menu, and its release may never be seen.
    if (state.held || event.button !== 0) return
    state.held = { pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary, target: event.target, x: event.clientX, y: event.clientY }
  }
  const onMove = (event: PointerEvent): void => {
    if (!state.held || event.pointerId !== state.held.pointerId) return
    // Back over the page with no button down: the release happened elsewhere.
    if (event.buttons === 0) { release(); return }
    state.held.x = event.clientX
    state.held.y = event.clientY
  }
  const onEnd = (event: PointerEvent): void => {
    if (state.held && event.pointerId === state.held.pointerId) state.held = null
  }

  const listeners: Array<[string, (event: PointerEvent) => void]> = [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onEnd], ['pointercancel', onEnd]]
  for (const [type, listener] of listeners) doc.addEventListener(type, listener as EventListener, true)
  return {
    release,
    held: () => state.held !== null,
    stop: () => { for (const [type, listener] of listeners) doc.removeEventListener(type, listener as EventListener, true) },
  }
}

/**
 * While a press is held, a resize of the page's window is kept from the page,
 * and given to it once the press has ended. The viewer makes an artifact's
 * frame shorter on the user's behalf (its unsent-changes strip appears a moment
 * after the first change); drag libraries end a drag when the window is
 * resized, and the user would lose a drag they had just begun.
 *
 * Returns what to call when a press ends (pass it to trackHeldPointer).
 */
export function holdResizeWhilePressed(view: Window, pressed: () => boolean): () => void {
  let heldBack = false
  view.addEventListener('resize', event => {
    if (!pressed()) return
    event.stopImmediatePropagation()
    heldBack = true
  }, true)
  return () => {
    if (!heldBack) return
    heldBack = false
    // After the release itself has been handled by the page.
    setTimeout(() => view.dispatchEvent(new Event('resize')), 0)
  }
}
