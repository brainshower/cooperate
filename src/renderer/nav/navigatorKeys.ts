// Shortcuts pressed in the Navigator act on the main window that draws it.
// Editing keys stay with a text field in the Navigator.
const EDITING_KEYS = new Set(['z', 'y', 'a', 'c', 'v', 'x', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'backspace', 'delete', 'home', 'end'])

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

/** Whether a key pressed in the Navigator should go to its main window. */
export function shouldForwardKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'target' | 'defaultPrevented'>): boolean {
  if (event.defaultPrevented) return false
  if (!event.metaKey && !event.ctrlKey) return false
  return !(isEditable(event.target) && EDITING_KEYS.has(event.key.toLowerCase()))
}

/** Pass the Navigator's shortcut keys to `target` (the main window's document).
 *  Returns the function that stops. */
export function forwardShortcutKeys(from: Window, target: Document): () => void {
  const onKey = (event: KeyboardEvent) => {
    if (!shouldForwardKey(event)) return
    const copy = new KeyboardEvent('keydown', {
      key: event.key, code: event.code, metaKey: event.metaKey, ctrlKey: event.ctrlKey,
      altKey: event.altKey, shiftKey: event.shiftKey, repeat: event.repeat, bubbles: true, cancelable: true,
    })
    target.dispatchEvent(copy)
    if (copy.defaultPrevented) event.preventDefault()
  }
  // Bubble phase: the Navigator's own handlers (search, rows) go first.
  from.addEventListener('keydown', onKey)
  return () => from.removeEventListener('keydown', onKey)
}
