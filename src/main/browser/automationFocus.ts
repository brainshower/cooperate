import { BrowserWindow, webContents, type WebContents } from 'electron'
import { browserViewOwner } from './browserViewOwnership'

interface AutomationFocus {
  owner: BrowserWindow
  intended: WebContents | null
  pending: WebContents | null
}

// A page can take native focus on load, even after the command that opened
// it has finished. Keep the user's intended recipient per window until blur.
const owners = new WeakMap<BrowserWindow, AutomationFocus>()

export function trackBrowserFocus(owner: BrowserWindow): void {
  if (webContents.getFocusedWebContents() === owner.webContents) rememberBrowserFocus(owner, owner.webContents)
}

function restore(scope: AutomationFocus): void {
  const { owner, intended, pending } = scope
  scope.pending = null
  if (!pending || !intended || owner.isDestroyed() || !owner.isFocused() || intended.isDestroyed()
    || pending.isDestroyed() || !pending.isFocused()) return
  intended.focus()
}

/** The agent browser serializes these operations, including target binding.
 * Chromium can focus a guest both when selecting it and when dispatching input. */
export async function preserveBrowserAutomationFocus<T>(operation: () => Promise<T>): Promise<T> {
  const owner = BrowserWindow.getFocusedWindow()
  const intended = webContents.getFocusedWebContents()
  if (!owner || !intended || (intended !== owner.webContents && browserViewOwner(intended.id) !== owner)) return operation()
  const scope: AutomationFocus = { owner, intended, pending: null }
  owners.set(owner, scope)
  try {
    return await operation()
  } finally {
    if (owners.get(owner) === scope) restore(scope)
  }
}

export function rememberBrowserFocus(owner: BrowserWindow, contents: WebContents): void {
  owners.set(owner, { owner, intended: contents, pending: null })
}

export function forgetBrowserFocus(owner: BrowserWindow, contents?: WebContents): void {
  const scope = owners.get(owner)
  if (!contents || scope?.intended === contents) owners.delete(owner)
  else if (scope?.pending === contents) scope.pending = null
}

export function recoverBrowserAutomationFocus(owner: BrowserWindow, contents: WebContents): void {
  const scope = owners.get(owner)
  if (!scope?.intended || scope.intended === contents || scope.pending === contents) return
  scope.pending = contents
  // A human click focuses the view before the mouse hook records the click.
  // Wait for that hook and for Chromium to finish dispatching the input.
  setImmediate(() => { if (owners.get(owner) === scope) restore(scope) })
}
