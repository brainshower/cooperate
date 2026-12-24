// One hosted page per panel. The controlling server window borrows its native
// view. Watching windows receive pictures and agent commands still reach the page.
import { BrowserWindow, type WebContents } from 'electron'
import { SERVED_BROWSER_EVENT } from '../../shared/ipc-channels'
import { getWorkspaceInfo } from '../workspaceManager'
import { localFolderOf } from '../workspaceFolder'
import { hostedBrowsers, isHostedPanel } from '../browser/hostedBrowsers'
import type { ScreenBrowsers } from '../browser/serverBrowser'
import { registerBrowserViewOwner } from '../browser/browserViewOwnership'
import { workspaceControl } from '../workspaceModel/appControl'
import { SERVER_SCREEN } from '../workspaceModel/control'

/** The folder of a workspace on this computer, whose hosted pages this app's windows draw; null for any other. */
export function hostedFolderOf(workspaceId: string): string | null {
  return localFolderOf(getWorkspaceInfo(workspaceId)?.rootPath) || null
}

/** Whether a panel of a workspace on this computer uses a hosted page. */
export function hostedHere(workspaceId: string, panelId: string): boolean {
  const folder = hostedFolderOf(workspaceId)
  return folder !== null && typeof panelId === 'string' && isHostedPanel(folder, panelId)
}

/** Each window's screen, per folder. */
const screens = new Map<number, Map<string, ScreenBrowsers>>()

function screenFor(window: WebContents, folder: string): ScreenBrowsers {
  let byFolder = screens.get(window.id)
  if (!byFolder) {
    byFolder = new Map()
    screens.set(window.id, byFolder)
    const id = window.id
    window.once('destroyed', () => {
      for (const screen of screens.get(id)?.values() ?? []) screen.release()
      screens.delete(id)
    })
  }
  let screen = byFolder.get(folder)
  if (!screen) {
    screen = hostedBrowsers.forScreen(
      { screenId: `window:${window.id}`, folder, local: true },
      event => { if (!window.isDestroyed()) window.send(SERVED_BROWSER_EVENT, event.args[0], event.bin) },
      () => workspaceControl.allows(folder, SERVER_SCREEN),
    )
    byFolder.set(folder, screen)
  }
  return screen
}

/** A server window's call on a hosted panel's page, answered as a joined screen's is. */
export async function callHostedBrowser(window: WebContents, workspaceId: string, panelId: string, method: string, args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; code?: string; message?: string }> {
  const folder = hostedFolderOf(workspaceId)
  if (!folder) return { ok: false, code: 'not-joined' }
  try {
    const value = await screenFor(window, folder).call(method, [panelId, ...args])
    // The agent's browser commands from this window reach the page (browserControl.ts's owner check).
    const contentsId = (value as { contentsId?: unknown } | null)?.contentsId
    const owner = BrowserWindow.fromWebContents(window)
    if (method === 'open' && typeof contentsId === 'number' && owner) registerBrowserViewOwner(contentsId, owner)
    return { ok: true, value }
  } catch (error) {
    const failure = error as { code?: unknown; message?: unknown }
    return { ok: false, ...(typeof failure.code === 'string' ? { code: failure.code } : {}), message: String(failure.message ?? '') }
  }
}
