// =============================================================================
// pinDocumentCursor — force a single cursor across the document for the
// duration of a drag gesture (panel-edge resize, dock-zone resize, ...).
//
// The `canvas-interacting` class force-pins xterm to `grabbing`, which would
// otherwise win over body.cursor when the focused/affected panel is a terminal,
// so a high-specificity `!important` override carries the actual gesture cursor.
//
// REQ-023 (Research §7.8): the override used to be a `*, *::before, *::after`
// stylesheet appended to <head> on every resize start and removed on mouseup —
// two document-wide style recalculations (~1,000 elements, 6–9 ms each on the
// M2, T-M-002) at exactly the moments the user is most latency-sensitive. The
// rules are now installed ONCE at module load, scoped to the elements that
// actually fight back (`.xterm`, `.xterm-screen`, `.monaco-editor`, `iframe`,
// `webview`) plus the body, and a gesture only toggles a body class. One class
// per known cursor: writing the cursor as an inline style or a custom property
// on <body> is an inherited-value change that Chromium propagates to every
// descendant (the T-M-012 re-trace still read ~990 elements at the resize
// boundary with a `--cate-pinned-cursor` variable), whereas a class toggle
// against descendant selectors invalidates only the enumerated elements.
//
// GAP-002: the enumerated targets alone left the cursor to whatever element the
// pointer drifted over (canvas background, an unfocused node, a button, another
// resize edge) — 21% of the window showed the gesture cursor against the
// baseline's 100%. A single full-window SHIELD element, installed once and
// shown only while a pin class is on <body>, carries the cursor wherever the
// pointer travels. It is one element, so showing it invalidates one element;
// the gestures listen on window/document, so events still reach them.
//
// GAP-013 (INV-03): being the top element, the shield also became the target of
// the gesture's release — `mouseup` on the shield, `click` on <body> — where the
// baseline delivered `mouseup` to the element under the pointer and `click` to
// the common ancestor of the press and release targets (the world layer, whose
// click handler unfocuses the node). The shield hands both on to those targets,
// so everything downstream of the release behaves as it did before the shield.
//
// GAP-016 (INV-03): the same for every other input that lands on the shield —
// `pointerup` (to the element beneath, like `mouseup`), `dblclick` (to the
// target its click was handed to), and a press of another button mid-gesture:
// its `mousedown`, `mouseup` and `contextmenu` go to the element beneath, and its
// `auxclick` to the common ancestor of that press and release. An original the
// shield hands on stops at the shield, so a listener on document or window
// sees the release once, as before.
//
// GAP-018 (INV-03): as in Chromium, a click or auxclick goes to the common
// ancestor of the release and the most recent press of ANY button, not the
// press of the same button. A press on the shield has its own default (which
// would act on the shield) cancelled and the default it has beneath done in its
// place: a middle press leaves focus alone; any other press focuses the nearest
// focusable ancestor of the element beneath, or blurs the focused element.
//
// GAP-014: the shield is shown only while `canvas-interacting` is ALSO on
// <body>, so every path that clears the lock (the gesture's release, an abort,
// the watchdog) hides it; the watchdog additionally drops the pin classes.
// Returns a cleanup fn; callers invoke it on mouseup (and on unmount if the
// gesture leaks).
// =============================================================================

import { acquireBodyClass, forceResetBodyClass, releaseBodyClass } from './bodyClassRefcount'

export const PINNED_CURSOR_CLASS = 'cate-cursor-pinned'
/** The cursors the two resize gestures use; each gets its own body class. */
export const PINNED_CURSORS = ['ns-resize', 'ew-resize', 'nwse-resize', 'nesw-resize', 'col-resize', 'row-resize', 'grabbing', 'grab', 'move'] as const
const CURSOR_VAR = '--cate-pinned-cursor'
export const CURSOR_SHIELD_ATTR = 'data-cate-cursor-shield'
const SHIELD = ` [${CURSOR_SHIELD_ATTR}]`
const TARGETS = ['', ' .xterm', ' .xterm-screen', ' .monaco-editor', ' iframe', ' webview', SHIELD]

export function cursorClass(cursor: string): string { return `cate-cursor-${cursor}` }

// `body.<class> <target>` is (0,2,1), which beats the canvas stylesheet's
// `.canvas-interacting .xterm-screen` (0,2,0) regardless of stylesheet order.
const RULES = [
  `[${CURSOR_SHIELD_ATTR}] {\n  display: none;\n  position: fixed;\n  inset: 0;\n  z-index: 2147483647;\n}`,
  `${[...PINNED_CURSORS.map(cursorClass), PINNED_CURSOR_CLASS].map((c) => `body.canvas-interacting.${c}${SHIELD}`).join(',\n')} {\n  display: block;\n}`,
  ...PINNED_CURSORS.map((c) => `${TARGETS.map((t) => `body.${cursorClass(c)}${t}`).join(',\n')} {\n  cursor: ${c} !important;\n}`),
  // Unknown cursors fall back to the variable (a full-subtree recalc, but never on the two resize paths).
  `${TARGETS.map((t) => `body.${PINNED_CURSOR_CLASS}${t}`).join(',\n')} {\n  cursor: var(${CURSOR_VAR}, auto) !important;\n}`,
].join('\n')

let installed = false
function installOnce(): void {
  if (installed || typeof document === 'undefined') return
  installed = true
  const style = document.createElement('style')
  style.setAttribute('data-cate-pinned-cursor', '')
  style.textContent = RULES
  document.head.appendChild(style)
  installShield()
}
function installShield(): void {
  if (!document.body || document.body.querySelector(`[${CURSOR_SHIELD_ATTR}]`)) return
  const shield = document.createElement('div')
  shield.setAttribute(CURSOR_SHIELD_ATTR, '')
  shield.setAttribute('aria-hidden', 'true')
  shield.addEventListener('pointerup', onShieldPointerUp)
  shield.addEventListener('mousedown', onShieldMouseDown)
  shield.addEventListener('mouseup', onShieldMouseUp)
  shield.addEventListener('contextmenu', onShieldContextMenu)
  document.body.appendChild(shield)
  if (windowListenersInstalled) return
  windowListenersInstalled = true
  window.addEventListener('mousedown', onWindowMouseDown, true)
  window.addEventListener('click', onWindowClick, true)
  window.addEventListener('auxclick', onWindowClick, true)
  window.addEventListener('dblclick', onWindowDblClick, true)
}

// --- GAP-013 / GAP-016: hand input on to the targets it had before the shield --
let windowListenersInstalled = false
/** The target of the most recent press of any button (the element beneath, when the press landed on the shield). */
let lastPressTarget: Element | null = null
/** Per button: where the click (button 0) or auxclick (other buttons) the browser is about to synthesise belongs. */
const pendingClickTargets = new Map<number, Element>()
/** The target the last click was handed to: its dblclick, which names the same node, follows it there. */
let lastHandedClickTarget: Element | null = null
const HANDED_ON = new WeakSet<Event>()

function isShield(el: EventTarget | null): boolean {
  return el instanceof Element && el.hasAttribute(CURSOR_SHIELD_ATTR)
}
function elementBeneathShield(x: number, y: number): Element | null {
  return document.elementsFromPoint(x, y).find((el) => !isShield(el)) ?? null
}
function commonAncestor(a: Element, b: Element): Element | null {
  for (let el: Element | null = a; el; el = el.parentElement) if (el.contains(b)) return el
  return null
}
function mouseInit(e: MouseEvent): MouseEventInit {
  return {
    bubbles: e.bubbles, cancelable: e.cancelable, composed: true, view: e.view, detail: e.detail,
    screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY,
    ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    button: e.button, buttons: e.buttons, relatedTarget: e.relatedTarget,
  }
}
function copyOf(e: MouseEvent, type: string): MouseEvent {
  if (typeof PointerEvent !== 'undefined' && e instanceof PointerEvent) {
    return new PointerEvent(type, {
      ...mouseInit(e), pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary,
      width: e.width, height: e.height, pressure: e.pressure, tangentialPressure: e.tangentialPressure,
      tiltX: e.tiltX, tiltY: e.tiltY, twist: e.twist,
    })
  }
  return new MouseEvent(type, mouseInit(e))
}
/** Deliver a copy of `e` to `target` in its place; the original stops at the shield. False if the copy was cancelled. */
function handOn(e: MouseEvent, target: Element): boolean {
  e.stopPropagation()
  const copy = copyOf(e, e.type)
  HANDED_ON.add(copy)
  if (target.dispatchEvent(copy)) return true
  e.preventDefault()
  return false
}
/** The focus change a press's default makes: the nearest focusable ancestor gets focus; with none, focus leaves. */
function focusAsPressWould(target: Element): void {
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue
    if ((el.tabIndex >= 0 || el.hasAttribute('tabindex') || el.getAttribute('contenteditable') === 'true') && !el.hasAttribute('disabled')) {
      if (document.activeElement !== el) el.focus({ preventScroll: true })
      return
    }
  }
  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur()
}
function onShieldPointerUp(e: PointerEvent): void {
  if (HANDED_ON.has(e)) return
  const beneath = elementBeneathShield(e.clientX, e.clientY)
  if (beneath) handOn(e, beneath)
}
function onShieldMouseDown(e: MouseEvent): void {
  if (HANDED_ON.has(e)) return
  const beneath = elementBeneathShield(e.clientX, e.clientY)
  if (!beneath) return
  // the press's default would act on the shield: cancel it, and make the focus change it makes beneath (GAP-018)
  e.preventDefault()
  if (handOn(e, beneath) && e.button !== 1) focusAsPressWould(beneath)
}
function onShieldMouseUp(e: MouseEvent): void {
  if (HANDED_ON.has(e)) return
  const beneath = elementBeneathShield(e.clientX, e.clientY)
  pendingClickTargets.delete(e.button)
  if (!beneath) return
  const press = lastPressTarget
  if (press?.isConnected) {
    const target = commonAncestor(press, beneath)
    if (target) pendingClickTargets.set(e.button, target)
  }
  handOn(e, beneath)
}
function onShieldContextMenu(e: MouseEvent): void {
  if (HANDED_ON.has(e)) return
  const beneath = elementBeneathShield(e.clientX, e.clientY)
  if (beneath) handOn(e, beneath)
}
function onWindowMouseDown(e: MouseEvent): void {
  if (e.target instanceof Element && !isShield(e.target)) lastPressTarget = e.target
  if (HANDED_ON.has(e)) return
  // a new press: any click the last release was going to synthesise has been, or never will be
  pendingClickTargets.delete(e.button)
  lastHandedClickTarget = null
}
/** click (button 0) and auxclick (other buttons) the browser synthesised from a release on the shield: they name <body> or the shield. */
function onWindowClick(e: MouseEvent): void {
  if (HANDED_ON.has(e)) return
  const target = pendingClickTargets.get(e.button)
  pendingClickTargets.delete(e.button)
  if (!target) return
  if (e.target !== document.body && !isShield(e.target)) return
  e.stopImmediatePropagation()
  if (!target.isConnected) return
  const click = copyOf(e, e.type)
  HANDED_ON.add(click)
  if (e.type === 'click') lastHandedClickTarget = target
  if (!target.dispatchEvent(click)) e.preventDefault()
}
/** The dblclick that follows a handed-on click names what that click named before the shield. */
function onWindowDblClick(e: MouseEvent): void {
  const target = lastHandedClickTarget
  lastHandedClickTarget = null
  if (!target || HANDED_ON.has(e)) return
  if (e.target !== document.body && !isShield(e.target)) return
  e.stopImmediatePropagation()
  if (!target.isConnected) return
  const dbl = copyOf(e, 'dblclick')
  HANDED_ON.add(dbl)
  if (!target.dispatchEvent(dbl)) e.preventDefault()
}

/** Drop every pinned-cursor class whatever holds it. For the gesture-lock watchdog: a pin outlives its gesture only if the release was lost. */
export function forceReleasePinnedCursors(): void {
  if (typeof document === 'undefined') return
  for (const cls of [...PINNED_CURSORS.map(cursorClass), PINNED_CURSOR_CLASS]) forceResetBodyClass(cls)
  document.body.style.removeProperty(CURSOR_VAR)
  pendingClickTargets.clear()
  lastHandedClickTarget = null
}
installOnce()

export function __pinnedCursorRulesForTest(): string { return RULES }

export function pinDocumentCursor(cursor: string, owner = 'pin-document-cursor'): () => void {
  installOnce()
  installShield() // no-op once present; covers a module loaded before <body> existed
  const known = (PINNED_CURSORS as readonly string[]).includes(cursor)
  const cls = known ? cursorClass(cursor) : PINNED_CURSOR_CLASS
  acquireBodyClass('canvas-interacting', owner)
  acquireBodyClass(cls, owner)
  if (!known) document.body.style.setProperty(CURSOR_VAR, cursor)
  let pinned = true

  return () => {
    if (!pinned) return
    pinned = false
    releaseBodyClass('canvas-interacting')
    releaseBodyClass(cls)
    if (!known && !document.body.classList.contains(PINNED_CURSOR_CLASS)) document.body.style.removeProperty(CURSOR_VAR)
  }
}
