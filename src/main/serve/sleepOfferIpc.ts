// =============================================================================
// The app's sleep offer (sleepOffer.ts) wired to its windows: the dialog in the
// main window (renderer `SleepOfferHost`), the Settings row (Turn off sleep…,
// Turn sleep back on…), the keep-running quit (offered before the windows
// close) and the next window open after serving with none. It shows only at
// this app's own window (REQ-011 AC5): nothing here is sent to a joined screen.
// =============================================================================

import { app, ipcMain, type BrowserWindow } from 'electron'
import log from '../logger'
import { IS_E2E } from '../windows/reveal'
import { getActiveMainWindow, onWindowRegistered, sendToWindow, windowFromEvent } from '../windowRegistry'
import { setKeepRunningSteps } from '../lifecycle/keepRunning'
import { appSleepSetting } from './platform'
import { setUpAsServer } from './serveState'
import { servingAllowed } from './serveSwitch'
import { createSleepOffer, fileSleepOfferStore, type SleepOffer } from './sleepOffer'
import {
  SERVER_SLEEP_OFFER_ANSWER,
  SERVER_SLEEP_OFFER_PENDING,
  SERVER_SLEEP_OFFER_SHOW,
  SERVER_SLEEP_SETTING_GET,
  SERVER_SLEEP_SETTING_TURN_OFF,
  SERVER_SLEEP_SETTING_TURN_ON,
} from '../../shared/ipc-channels'
import type { SleepChange, SleepOfferAnswer } from '../../shared/sleepSetting'

interface PendingOffer {
  windowId: number
  finish(answer: SleepOfferAnswer | null): void
  applyYes(): Promise<SleepChange>
}

const pending = new Map<number, PendingOffer>()
let nextRequest = 0
let offer: SleepOffer | null = null

/** Show the dialog in the main window and wait for its answer; null without a
 *  main window, or when the window closes first. A window still loading asks
 *  for it when its renderer is up (SERVER_SLEEP_OFFER_PENDING). */
function showInMainWindow(applyYes: () => Promise<SleepChange>): Promise<SleepOfferAnswer | null> {
  const win: BrowserWindow | undefined = getActiveMainWindow()
  if (!win || win.isDestroyed()) return Promise.resolve(null)
  const id = ++nextRequest
  return new Promise(resolve => {
    const onClosed = () => finish(null)
    const finish = (answer: SleepOfferAnswer | null) => {
      if (!pending.delete(id)) return
      win.removeListener('closed', onClosed)
      resolve(answer)
    }
    pending.set(id, { windowId: win.id, finish, applyYes })
    win.once('closed', onClosed)
    sendToWindow(win.id, SERVER_SLEEP_OFFER_SHOW, id)
  })
}

/** The app's offer (after `installSleepOffer`). The join channel calls
 *  `screenJoined`; a start by Connect calls `servedWithoutWindow`. */
export function appSleepOffer(): SleepOffer | null {
  return offer
}

/** Once, before the first window opens. */
export function installSleepOffer(): void {
  const store = fileSleepOfferStore(app.getPath('userData'))
  const setting = appSleepSetting()
  offer = createSleepOffer({ store, setting, showHere: showInMainWindow, servingOn: servingAllowed })
  const current = offer

  ipcMain.handle(SERVER_SLEEP_OFFER_ANSWER, async (_event, requestId: number, answer: SleepOfferAnswer): Promise<SleepChange> => {
    const entry = pending.get(requestId)
    if (!entry) return { ok: true }
    if (answer !== 'yes') {
      entry.finish(answer)
      return { ok: true }
    }
    try {
      return await entry.applyYes()
    } finally {
      entry.finish('yes')
    }
  })
  // A renderer that mounted after the request was sent asks for it.
  ipcMain.handle(SERVER_SLEEP_OFFER_PENDING, event => {
    const win = windowFromEvent(event)
    for (const [id, entry] of pending) if (entry.windowId === win?.id) return id
    return null
  })
  ipcMain.handle(SERVER_SLEEP_SETTING_GET, () => current.state())
  ipcMain.handle(SERVER_SLEEP_SETTING_TURN_OFF, () => current.turnOffFromSettings())
  ipcMain.handle(SERVER_SLEEP_SETTING_TURN_ON, () => current.turnBackOnFromSettings())

  // Quit and Keep Server Running: offered first, while the person is still here.
  setKeepRunningSteps({ beforeWindowsClose: () => current.offerHere() })

  // Served with no window first: offered at the next window here (AC1).
  onWindowRegistered((win, type) => {
    if (type !== 'main') return
    // Once its page has loaded, so the offer goes to this window.
    win.webContents.once('did-finish-load', () => {
      void current.windowOpened(setUpAsServer()).catch(error => log.warn('[sleep offer] offering at the opened window failed: %O', error))
    })
  })

  if (IS_E2E) {
    const root = globalThis as typeof globalThis & { __cateE2E?: Record<string, unknown> }
    const bridge = root.__cateE2E ??= {}
    bridge.sleepOffer = {
      record: () => store.load(),
      changes: () => ('changes' in setting && typeof setting.changes === 'function' ? (setting.changes as () => number)() : 0),
      /** How many offers are showing in a window of this app now. */
      showing: () => pending.size,
    }
  }
}
