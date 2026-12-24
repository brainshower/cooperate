// =============================================================================
// browserControl — main-process half of the `cate.browser.*` agent surface.
//
// Browser automation is main-process-owned and implemented by agent-browser.
// The renderer resolves the visible Cate panel and forwards the method here;
// this module enforces guest ownership before the service can reach CDP.
//
// Every op re-uses the WEBVIEW_SCREENSHOT ownership rule: the target
// webContents must be a webview guest hosted by the CALLING window, so one
// window can never reach into another's pages.
// =============================================================================

import { BrowserWindow, ipcMain, webContents, type WebContents } from 'electron'
import log from '../logger'
import { wrapHandler } from './handlerError'
import { grantFileAccess } from './pathValidation'
import { BROWSER_CONTROL } from '../../shared/ipc-channels'
import { agentBrowserCommandAccess } from '../../shared/agentBrowserCommand'
import { agentBrowserService } from '../browser/agentBrowser'
import { browserViewOwner } from '../browser/browserViewOwnership'
import { beginAgentBrowserAutomation, endAgentBrowserAutomation, isAgentBrowserAutomationActive } from '../browser/automationRegistry'
import { browserChallengeHint } from '../browser/challengeSignals'

// Serialises the guest's live DOM. A fixed expression, never composed from
// caller input: `extract` hands back a string for the renderer to parse, and is
// not a general evaluate channel. Reading `outerHTML` cannot modify the page,
// which is what keeps `read` a Read-tier verb (REQ-007).
// A failure inside the page comes back as its own name and message, not Electron's "Script failed
// to execute" (24c REQ-071 AC2).
const SERIALISE_GUEST_DOM = '(() => { try { return { html: document.documentElement.outerHTML } } catch (error) { return { failed: String((error && error.name) || "Error") + ": " + String((error && error.message) || error) } } })()'

/** A failure code; the page's own error follows it after a colon, as its cause. */
const PAGE_SCRIPT_FAILED = 'page-script-failed'

/** The page's markup, or why the page couldn't give it: `page-script-failed: <cause>`. */
export async function serialiseGuestDom(wc: Pick<WebContents, 'executeJavaScript'>): Promise<{ html: string } | { error: string }> {
  let serialised: unknown
  try { serialised = await wc.executeJavaScript(SERIALISE_GUEST_DOM, true) }
  catch (error) { return { error: `${PAGE_SCRIPT_FAILED}: ${error instanceof Error ? error.message : String(error)}` } }
  const reply = serialised && typeof serialised === 'object' ? serialised as { html?: unknown; failed?: unknown } : {}
  if (typeof reply.failed === 'string') return { error: `${PAGE_SCRIPT_FAILED}: ${reply.failed}` }
  return typeof reply.html === 'string' ? { html: reply.html } : { error: 'guest-dom-unavailable' }
}

export interface BrowserControlRequest {
  op:
    | 'registerAgentBrowser'
    | 'agentBrowser'
    | 'downloads'
    | 'extract'
  webContentsId: number
  panelId?: string
  tabId?: string
  method?: string
  args?: Record<string, unknown>
}

/** Resolve the target guest, enforcing that it belongs to the calling window. */
export function resolveBrowserGuest(event: Electron.IpcMainInvokeEvent, webContentsId: number): WebContents | null {
  const wc = webContents.fromId(webContentsId)
  if (!wc || wc.isDestroyed()) return null
  const callerWin = BrowserWindow.fromWebContents(event.sender)
  const targetWin = BrowserWindow.fromWebContents(wc)
  const nativeOwner = browserViewOwner(webContentsId)
  if (!callerWin || ((!targetWin || targetWin.id !== callerWin.id) && nativeOwner?.id !== callerWin.id)) {
    const hostWc = wc.hostWebContents
    if (!hostWc || hostWc.id !== event.sender.id) {
      log.warn(`[browser:control] denied: webContentsId ${webContentsId} is not owned by the calling window`)
      return null
    }
  }
  return wc
}

// Downloads observed per guest webContents, newest last. `wait download` reads
// this; it is capped because nothing ever prunes it otherwise.
const DOWNLOADS_PER_GUEST = 20
const downloadsByWebContents = new Map<number, Array<{ url: string; filePath: string; state: string; at: number }>>()
const HUMAN_WRITE_EVENT_COMMANDS = new Set([
  'check',
  'click',
  'dblclick',
  'drag',
  'fill',
  'focus',
  'hover',
  'keyboard',
  'mouse',
  'press',
  'select',
  'type',
  'uncheck',
])

export { isAgentBrowserAutomationActive }

/** Whether this request can emit the trusted click/input events reported by the
 * guest preload. Read, Navigate, and non-input Control commands must leave
 * genuine concurrent human writes visible to the history ledger. */
function canEmitGuestInput(method: string, args: Record<string, unknown>): boolean {
  const raw = method === 'command' || method === 'readCommand'
    ? args.command
    : [method]
  if (!Array.isArray(raw) || !raw.every((part) => typeof part === 'string')) return false
  return agentBrowserCommandAccess(raw) === 'Control'
    && (HUMAN_WRITE_EVENT_COMMANDS.has(raw[0])
      || (raw[0] === 'find' && raw.some((part) => HUMAN_WRITE_EVENT_COMMANDS.has(part))))
}

/** Record downloads for a guest's session. Called by the browser panel host when
 *  a partition is first configured, so a download that happens before any agent
 *  asks about it is still observed. Safe to call repeatedly for one session. */
const watchedSessions = new WeakSet<Electron.Session>()
export function watchDownloadsForSession(session: Electron.Session): void {
  if (watchedSessions.has(session)) return
  watchedSessions.add(session)
  session.on('will-download', (_event, item, guest) => {
    const id = guest?.id
    if (id === undefined) return
    const list = downloadsByWebContents.get(id) ?? []
    const entry = { url: item.getURL(), filePath: '', state: 'started', at: Date.now() }
    list.push(entry)
    while (list.length > DOWNLOADS_PER_GUEST) list.shift()
    downloadsByWebContents.set(id, list)
    item.once('done', (_e, state) => {
      entry.state = state
      entry.filePath = item.getSavePath()
    })
  })
}

export function registerBrowserControlHandlers(): void {
  ipcMain.handle(BROWSER_CONTROL, wrapHandler(`[${BROWSER_CONTROL}]`, async (event, req: BrowserControlRequest) => {
    // Clipboard is app-global, but still gated on owning a real guest so the
    // permission story stays "you may drive THIS panel".
    const wc = resolveBrowserGuest(event, req.webContentsId)
    if (!wc) return { error: 'no-guest' }
    switch (req.op) {
      case 'downloads':
        return { downloads: downloadsByWebContents.get(req.webContentsId) ?? [] }

      case 'registerAgentBrowser': {
        if (!req.panelId || !req.tabId) return { error: 'browser-target-required' }
        await agentBrowserService.register(wc, req.panelId, req.tabId)
        return { ok: true }
      }

      case 'extract': {
        // Extraction itself runs in the renderer, which has a DOM. Main owns the
        // guest-ownership boundary and hands over nothing but markup.
        const serialised = await serialiseGuestDom(wc)
        if ('error' in serialised) return serialised
        const url = wc.getURL()
        return { html: serialised.html, url, title: wc.getTitle(), challengeHint: browserChallengeHint(wc.id, url) }
      }

      case 'agentBrowser': {
        if (!req.method) return { error: 'browser-method-required' }
        const suppressHumanWrites = canEmitGuestInput(req.method, req.args ?? {})
        if (suppressHumanWrites) beginAgentBrowserAutomation(req.webContentsId)
        let response: Awaited<ReturnType<typeof agentBrowserService.execute>>
        try {
          response = await agentBrowserService.execute(req.webContentsId, req.method, req.args ?? {})
        } finally {
          if (suppressHumanWrites) endAgentBrowserAutomation(req.webContentsId)
        }
        const callerWinId = BrowserWindow.fromWebContents(event.sender)?.id
        const result = response.result
        if (callerWinId !== undefined && result && typeof result === 'object') {
          const filePath = (result as { path?: unknown }).path
          if (typeof filePath === 'string') await grantFileAccess(callerWinId, filePath)
        }
        return response
      }

      default:
        return { error: 'unsupported-op' }
    }
  }))
}
