// =============================================================================
// A joined workspace's browser panels, shown here as pictures (Always-On Server
// REQ-023, REQ-024; Spec §7.5). The page runs on the server; this app never
// makes a page for it (INV-05), and sub-phase 1's route (browserRoute.ts) is
// not used for it (REQ-023 AC6).
//
// A window's panel calls the server's `browser` service through here (answers
// as `{ ok, value }` or `{ ok: false, code }`, so a refusal keeps its code over
// IPC), and the server's `serve:browser` events go to the windows that opened
// that panel: the picture's bytes as they came off the channel, beside the event.
// =============================================================================

import { ipcMain, type WebContents } from 'electron'
import { SERVED_BROWSER_CALL, SERVED_BROWSER_EVENT, SERVED_BROWSER_HOSTED } from '../../shared/ipc-channels'

/** The server window's side (loaded when first used: it brings the page code with it). */
const serverWindow = () => import('./serverWindowBrowsers')
import type { ServeEvent } from '../runtime/types'
import { callServer, joinedServeFor } from './joinedServer'

const METHODS = new Set(['open', 'layout', 'ack', 'refresh', 'input', 'command', 'copy', 'close'])

/** The windows showing each panel. */
const shownIn = new Map<string, Set<WebContents>>()

function show(panelId: string, window: WebContents): void {
  const windows = shownIn.get(panelId) ?? new Set<WebContents>()
  if (!windows.has(window)) {
    windows.add(window)
    window.once('destroyed', () => {
      windows.delete(window)
      if (windows.size === 0 && shownIn.get(panelId) === windows) shownIn.delete(panelId)
    })
  }
  shownIn.set(panelId, windows)
}

function hide(panelId: string, window: WebContents): void {
  const windows = shownIn.get(panelId)
  windows?.delete(window)
  if (windows && windows.size === 0) shownIn.delete(panelId)
}

/** A `serve:browser` event from a joined server: to the windows showing its panel. */
export function deliverServedBrowser(event: ServeEvent): void {
  const payload = event.args[0] as { panelId?: unknown } | undefined
  if (typeof payload?.panelId !== 'string') return
  for (const window of shownIn.get(payload.panelId) ?? []) {
    if (!window.isDestroyed()) window.send(SERVED_BROWSER_EVENT, payload, event.bin)
  }
}

export function registerJoinedBrowserHandlers(): void {
  // Whether this window shows a browser panel of a workspace here as the hosted page's pictures.
  ipcMain.handle(SERVED_BROWSER_HOSTED, async (_event, workspaceId: string, panelId: string) => (await serverWindow()).hostedHere(workspaceId, panelId))
  ipcMain.handle(SERVED_BROWSER_CALL, async (event, workspaceId: string, panelId: string, method: string, args: unknown[]) => {
    if (typeof panelId !== 'string' || !METHODS.has(method)) return { ok: false, code: 'bad-args' }
    const joined = joinedServeFor(workspaceId)
    // A workspace on this computer whose page is hosted here: the server's own window (step 18b).
    if (!joined) return (await serverWindow()).callHostedBrowser(event.sender, workspaceId, panelId, method, Array.isArray(args) ? args : [])
    if (method === 'open') show(panelId, event.sender)
    if (method === 'close') hide(panelId, event.sender)
    try {
      return { ok: true, value: await callServer(joined, 'browser', method, [panelId, ...(Array.isArray(args) ? args : [])]) }
    } catch (error) {
      const failure = error as { code?: unknown; message?: unknown }
      return { ok: false, ...(typeof failure.code === 'string' ? { code: failure.code } : {}), message: String(failure.message ?? '') }
    }
  })
}
