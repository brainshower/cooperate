import type { KeyboardEvent } from 'react'
export function isTextSurfaceFocused(target: EventTarget | null = typeof document === 'undefined' ? null : document.activeElement): boolean {
  // A server browser's picture sends every key to the page on the server (GAP-053).
  // A guest's inner field is opaque to the host. Keep its keyboard ownership.
  return !!target && target instanceof HTMLElement && (target.isContentEditable
    || !!target.closest('input,textarea,select,webview,iframe,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[data-browser-picture-box]'))
}
/** Attach only to a focusable panel container. Text surfaces own their keys. */
export function panelKeyHandler(event: KeyboardEvent, handlers: { search: () => void; escape: () => void; home: () => void; open: () => void; move: (key: string) => void
  /** A pane covers the content: only Find, Escape and (with 'home') 0 act; other keys are the pane's. */
  covered?: false | 'all' | 'home' }) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); event.stopPropagation(); handlers.search(); return }
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); handlers.escape(); return }
  if (handlers.covered && !(handlers.covered === 'home' && event.key === '0')) return
  if (isTextSurfaceFocused(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
  if (!['0', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault(); event.stopPropagation()
  if (event.key === '0') handlers.home()
  else if (event.key === 'Enter') handlers.open()
  else handlers.move(event.key)
}
