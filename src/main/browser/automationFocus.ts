import { BrowserWindow, webContents, type WebContents } from 'electron'
import { browserViewOwner } from './browserViewOwnership'

interface AutomationFocus {
  owner: BrowserWindow
  intended: WebContents | null
  pending: WebContents | null
}

let active: AutomationFocus | undefined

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
  active = scope
  try {
    return await operation()
  } finally {
    if (active === scope) {
      restore(scope)
      active = undefined
    }
  }
}

export function rememberBrowserFocus(owner: BrowserWindow, contents: WebContents): void {
  if (active?.owner !== owner) return
  active.intended = contents
  active.pending = null
}

export function forgetBrowserFocus(owner: BrowserWindow, contents?: WebContents): void {
  if (active?.owner !== owner) return
  if (!contents) active = undefined
  else if (active.intended === contents) {
    active.intended = null
    active.pending = null
  }
}

export function recoverBrowserAutomationFocus(owner: BrowserWindow, contents: WebContents): void {
  const scope = active
  if (scope?.owner !== owner || !scope.intended || scope.intended === contents || scope.pending === contents) return
  scope.pending = contents
  // A human click focuses the view before the mouse hook records the click.
  // Wait for that hook and for Chromium to finish dispatching the input.
  setImmediate(() => { if (active === scope) restore(scope) })
}
