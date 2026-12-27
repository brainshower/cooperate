import { isTextSurfaceFocused } from '../../shared/PanelKeys'

/** Chrome focus cancels pending editor autofocus for the current activation.
 *  A subsequent explicit panel activation increments focusEpoch and can focus again. */
type FocusStore = { getState(): { focusEpoch: number } }
const suspended = new WeakMap<FocusStore, number>()

export function suspendPanelAutofocus(stores: readonly FocusStore[]): void {
  for (const store of stores) suspended.set(store, store.getState().focusEpoch)
}

/** While this window's workspace is watched from another screen, no panel takes
 *  keyboard focus by itself (Always-On Server Fixes REQ-011 AC2, Matt's ruling,
 *  2026-12-11): the focus and navigate keys move the ring only. Set by the gate
 *  (workspaceControl.ts), kept here so this module imports nothing. */
let autofocusBlocked: () => boolean = () => false

export function setPanelAutofocusBlock(blocked: () => boolean): void {
  autofocusBlocked = blocked
}

export function mayAutofocusPanel(store: FocusStore | null): boolean {
  // Recheck on every retry, even for docked panels without a canvas store.
  if (autofocusBlocked() || isTextSurfaceFocused()) return false
  return !store || suspended.get(store) !== store.getState().focusEpoch
}

/** A person moved to another window or tab by keyboard: let go of the text field they
 *  left, or it keeps the keyboard and what they type goes on into it. */
export function releaseTextFocus(): void {
  if (isTextSurfaceFocused()) (document.activeElement as HTMLElement).blur()
}

/** Monaco is asynchronous; each retry must still honor the person's latest focus. */
export function scheduleEditorFocus(
  store: FocusStore | null,
  editor: () => { focus(): void } | null,
  ownsFocus: () => boolean = () => true,
): () => void {
  let frame = 0
  let tries = 0
  const attempt = (): void => {
    if (!mayAutofocusPanel(store) || !ownsFocus()) return
    const ready = editor()
    if (ready) { ready.focus(); return }
    if (tries++ < 10) frame = requestAnimationFrame(attempt)
  }
  frame = requestAnimationFrame(attempt)
  return () => cancelAnimationFrame(frame)
}
