// =============================================================================
// Running with no window: the menu-bar item (Always-On Server REQ-009 AC3, AC4;
// Build Spec C-9). A `Tray`: the macOS menu bar, and on Linux the status-notifier
// (AppIndicator) tray, the same Electron API (INV-09).
//
// Shown exactly while the app runs with no window open; destroyed as soon as a
// window opens. Its menu: the heading and the work line (both disabled), Open
// (the window comes back with everything in it) and Quit (the default full quit,
// through today's confirm, which keeps two buttons with no window open).
//
// Under e2e no real item goes in the menu bar of the machine running the tests:
// the same menu and handlers are reachable through
// `globalThis.__cateE2E.serverTray` (visible / items / click).
// =============================================================================

import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import { t } from '../../shared/i18n'
import log from '../logger'
import { IS_E2E } from '../windows/reveal'
import { isQuitCommitted } from '../lifecycle/quitConfirm'
import { endKeepRunningClose } from '../lifecycle/keepRunning'
import { openMainWindow } from '../lifecycle/mainWindowOpen'
import { listWindows, onWindowClosed, onWindowRegistered } from '../windowRegistry'
import { keepAppWithoutWindows, mainWindowOpened, onServeStateChange, runningWork, type RunningWork } from './serveState'

export const SERVER_TRAY_OPEN = 'server-tray-open'
export const SERVER_TRAY_QUIT = 'server-tray-quit'

export interface ServerTrayItem {
  id: string
  label: string
  enabled: boolean
  separator?: boolean
}

/** The work line: what runs now (Build Spec C-9; C-2's counting). */
export function serverTrayWorkLine(work: RunningWork): string {
  const chats = work.chats > 0 ? t('main:serverTray.chats', { count: work.chats }) : null
  const terminals = work.terminals > 0 ? t('main:serverTray.terminals', { count: work.terminals }) : null
  if (chats && terminals) return t('main:serverTray.runningBoth', { chats, terminals })
  const one = chats ?? terminals
  return one ? t('main:serverTray.runningOne', { what: one }) : t('main:serverTray.nothingRunning')
}

/** The menu, built from the running work: pure, so tests and the e2e hook read
 *  exactly what the real item shows. */
export function serverTrayMenu(work: RunningWork): ServerTrayItem[] {
  return [
    { id: 'heading', label: t('main:serverTray.heading'), enabled: false },
    { id: 'work', label: serverTrayWorkLine(work), enabled: false },
    { id: 'separator-open', label: '', enabled: false, separator: true },
    { id: SERVER_TRAY_OPEN, label: t('main:serverTray.open'), enabled: true },
    { id: 'separator-quit', label: '', enabled: false, separator: true },
    { id: SERVER_TRAY_QUIT, label: t('main:serverTray.quit'), enabled: true },
  ]
}

function clickServerTray(id: string): void {
  if (id === SERVER_TRAY_OPEN) openMainWindow('server-tray')
  // The default full quit, with today's confirm (shutdown.ts before-quit).
  else if (id === SERVER_TRAY_QUIT) app.quit()
}

// HardDrives (Phosphor, regular), black on transparent, 16 and 32 px: rendered
// once from the icon's path with an Electron canvas. A template image, so the
// system tints it for light and dark menu bars.
const ICON_1X = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAdElEQVR4AexRQQqAMAwbvkxfpr5Mn2bSUQkDR8s8bjQttCFk7VIG368CK8wcCYBaijq4rBNLu9NUgL2eg5sEgByUGq1A7SZyK0D1L3BHlOac1aACp3ViaXOaCvgffdar7mZeAVvSJQ5fgfeN4r2YOoChfDwAAAD////S81sAAAAGSURBVAMA7O4jIXt3D3sAAAAASUVORK5CYII='
const ICON_2X = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABMElEQVR4AeyUAQrCMAxFpyfTk4kn05tpXiG40L8ObIIgk/2utenrX7rlvPz4dxg4MqAycLH38mF6JQsmbMN+LmXgZtNdoP03e8GEHTjKAIEEnazJlOEWZy/+UwZ8bubORmiXUWWAVHPmaGiiysBw0/VklYGrbYLudh9eVQbY9GkNstv2pQz4ouw6gAtn029SBkhbF9ii5xqYsANFGSCQ88usAbBgwt41EAKqByoDFBC+3+x3ACbs8EzKAEWkCwyrvhvAhB1WKwMEEsS5ZQqms+k3KQNtYrJhI7SLqTJAqjlzNDRRZWC46XqyygDfPOoKz3pz+lUGYFN0EP1NKQO+KLsOYMLZ9JuUAdLWBbbouQYm7EBRBgjk/DJrACyYsHcNhIDqgcpA9Z6B//8GwuOKwRsAAP//WxSswQAAAAZJREFUAwCVgW5BJq48YAAAAABJRU5ErkJggg=='

function trayIcon(): Electron.NativeImage {
  const image = nativeImage.createEmpty()
  image.addRepresentation({ scaleFactor: 1, dataURL: `data:image/png;base64,${ICON_1X}` })
  image.addRepresentation({ scaleFactor: 2, dataURL: `data:image/png;base64,${ICON_2X}` })
  image.setTemplateImage(true)
  return image
}

const WORK_LINE_REFRESH_MS = 5000

let tray: Tray | null = null
let refreshTimer: ReturnType<typeof setInterval> | null = null
let e2eVisible = false

function nativeMenu(): Menu {
  const template: MenuItemConstructorOptions[] = serverTrayMenu(runningWork()).map(item => item.separator
    ? { type: 'separator' }
    : { id: item.id, label: item.label, enabled: item.enabled, click: () => clickServerTray(item.id) })
  return Menu.buildFromTemplate(template)
}

/** Show or remove the item. */
export function setServerTrayVisible(visible: boolean): void {
  if (IS_E2E) {
    e2eVisible = visible
    return
  }
  if (visible && !tray) {
    tray = new Tray(trayIcon())
    tray.setToolTip(t('main:serverTray.tooltip'))
    // The work line is rebuilt when the menu opens (where the platform reports
    // it) and every few seconds, so an open menu is never far behind.
    const refresh = () => tray?.setContextMenu(nativeMenu())
    refresh()
    tray.on('mouse-down', refresh)
    tray.on('right-click', refresh)
    refreshTimer = setInterval(refresh, WORK_LINE_REFRESH_MS)
    log.info('[server tray] shown: running with no window')
  } else if (!visible && tray) {
    if (refreshTimer) clearInterval(refreshTimer)
    refreshTimer = null
    tray.destroy()
    tray = null
    log.info('[server tray] removed')
  }
}

/** Visible exactly while the app runs on with no window open. */
function syncServerTray(): void {
  setServerTrayVisible(!isQuitCommitted() && keepAppWithoutWindows() && listWindows().length === 0)
}

/** Wire the item to the windows and the serve state. Once, after app ready. */
export function installServerTray(): void {
  onWindowRegistered((_win, type) => {
    endKeepRunningClose()
    // Opened again (icon, launch, Open): keep-running mode ends, so closing
    // this window quits as usual unless a screen is joined (REQ-009 AC6).
    if (type === 'main') mainWindowOpened()
    syncServerTray()
  })
  // Closed handlers run before the registry drops the window: look after it has.
  onWindowClosed(() => setImmediate(syncServerTray))
  onServeStateChange(syncServerTray)
  if (IS_E2E) {
    const root = globalThis as typeof globalThis & { __cateE2E?: Record<string, unknown> }
    const bridge = root.__cateE2E ??= {}
    bridge.serverTray = {
      visible: () => e2eVisible,
      items: () => serverTrayMenu(runningWork()).filter(item => !item.separator).map(({ id, label, enabled }) => ({ id, label, enabled })),
      click: (id: string) => clickServerTray(id),
    }
  }
  syncServerTray()
}
