// =============================================================================
// Context capture IPC (main side) — Requirements §7.3.
//
//   renderer -> main   CONTEXT_CAPTURED          hold + broadcast (lastCapture.ts)
//   renderer -> main   CONTEXT_WINDOW_ID         sendSync: the sender's window id
//   dock     -> main   CONTEXT_READOUT_PIN_TO_MAIN  route a pin into the main window
//   renderer -> main   CONTEXT_READOUT_STATE     floating readout open/closed (guest Escape)
//   renderer -> main   CONTEXT_COPY              invoke: write the two clipboard flavors (clipboard.ts)
// =============================================================================

import { t, englishT } from '../../shared/i18n'
import { ipcMain, webContents, type WebContents } from 'electron'
import {
  CONTEXT_CAPTURED,
  CONTEXT_COPY,
  CONTEXT_COPY_WITH_IMAGE,
  CONTEXT_READ_GUEST,
  CONTEXT_READOUT_PIN_FROM_DOCK,
  CONTEXT_READOUT_PIN_TO_MAIN,
  CONTEXT_READOUT_STATE,
  CONTEXT_WINDOW_ID,
} from '../../shared/ipc-channels'
import { isContextEnvelope } from '../../shared/contextCapture'
import { getActiveMainWindow, getWindowWorkspaceId, sendToWindow, windowFromEvent } from '../windowRegistry'
import { writeContextReference, writeContextReferenceWithImage, type ContextCopyResult } from './clipboard'
import { receiveCapture } from './lastCapture'
import { setReadoutOpen } from './readoutState'
import { readGuestContext, supportsGuestContext } from './guestSelection'

/** Senders whose `destroyed` cleanup is already registered: the renderer
 *  reports the readout state on every open, close and update, and a `once`
 *  listener per report would pile up for the window's lifetime (GAP-032). */
const destroyHooked = new WeakSet<WebContents>()

export function registerContextHandlers(): void {
  ipcMain.on(CONTEXT_CAPTURED, (event, record: unknown) => {
    // Only a registered Cate window may report a capture.
    if (!windowFromEvent(event)) return
    receiveCapture(record)
  })

  ipcMain.on(CONTEXT_READOUT_STATE, (event, open: unknown) => {
    if (!windowFromEvent(event)) return
    const sender = event.sender
    setReadoutOpen(sender.id, open === true)
    if (destroyHooked.has(sender)) return
    destroyHooked.add(sender)
    sender.once('destroyed', () => setReadoutOpen(sender.id, false))
  })

  ipcMain.on(CONTEXT_WINDOW_ID, (event) => {
    event.returnValue = windowFromEvent(event)?.id ?? -1
  })

  ipcMain.handle(CONTEXT_READ_GUEST, (event, id: unknown) => {
    if (!windowFromEvent(event) || event.senderFrame !== event.sender.mainFrame || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return null
    const guest = webContents.fromId(id)
    if (!guest || guest.hostWebContents !== event.sender || !supportsGuestContext(guest)) return null
    return readGuestContext(guest)
  })

  // REQ-033 AC1: main writes the clipboard; the renderer only hands over the
  // envelope it just assembled. Nothing is retained here (INV-01).
  ipcMain.handle(CONTEXT_COPY, async (event, envelope: unknown): Promise<ContextCopyResult> => {
    if (!windowFromEvent(event)) return { ok: false, error: t('main:errors.notAppWindow') }
    if (!isContextEnvelope(envelope)) return { ok: false, error: englishT('context:captureRequests.invalidEnvelope') }
    return writeContextReference(envelope)
  })

  ipcMain.handle(CONTEXT_COPY_WITH_IMAGE, async (event, envelope: unknown, png: unknown, framePath: unknown): Promise<ContextCopyResult> => {
    if (!windowFromEvent(event)) return { ok: false, error: t('main:errors.notAppWindow') }
    if (!isContextEnvelope(envelope)) return { ok: false, error: englishT('context:captureRequests.invalidEnvelope') }
    if (!(png instanceof Uint8Array)) return { ok: false, error: englishT('context:captureRequests.notImage') }
    return writeContextReferenceWithImage(envelope, png, typeof framePath === 'string' && framePath ? framePath : null)
  })

  ipcMain.handle(CONTEXT_READOUT_PIN_TO_MAIN, async (event, request: unknown) => {
    const source = windowFromEvent(event)
    const workspaceId = source ? getWindowWorkspaceId(source.id) : undefined
    const main = getActiveMainWindow()
    if (!workspaceId || !main) return
    const record = request && typeof request === 'object' ? (request as { record?: unknown }).record ?? null : null
    sendToWindow(main.id, CONTEXT_READOUT_PIN_FROM_DOCK, { workspaceId, record })
  })
}
