// =============================================================================
// Notification IPC handlers — OS-level notifications via Electron Notification API
// =============================================================================

import { ipcMain, Notification, app } from 'electron'
import { NOTIFY_OS, NOTIFY_ACTION } from '../../shared/ipc-channels'
import { sendToWindow, windowFromEvent, focusWindow, getActiveMainWindow, getWindow, listWindows } from '../windowRegistry'
import { getWindowPanels } from '../windowPanels'
import { getSetting } from '../settingsFile'
import type { Interrupt, NotificationAction } from '../../shared/types'
import { interruptPresentationPanel } from '../../shared/interruptPresentation'
import type { InterruptStore } from '../interrupts/interruptStore'
import { createDeferral, subscribeBreakpoints } from '../interrupts/deferral'
import { t } from '../../shared/i18n'

// Hold a strong reference to every shown notification until it resolves.
// Without this the Notification is GC'd once the IPC handler returns, and on
// some platforms (notably macOS) its 'click' event then never fires — the OS
// banner still shows, but clicking it is dead. Released on click/close/failed.
const liveNotifications = new Set<Notification>()
const interruptNotifications = new Map<string, Notification>()
function closeInterruptNotification(id: string): void {
  const notification = interruptNotifications.get(id)
  interruptNotifications.delete(id)
  notification?.close()
}

interface NotificationOptions {
  title: string
  body: string
  action?: NotificationAction
  onClick?: () => void
}

interface E2ENotification extends Pick<NotificationOptions, 'title' | 'body' | 'action'> {
  deliveredAt: number
  onClick?: () => void
}

const e2eNotifications: E2ENotification[] = []

function installE2ENotificationBridge(): void {
  const root = globalThis as typeof globalThis & {
    __cateE2E?: Record<string, unknown> & {
      notifications?: () => Array<Pick<E2ENotification, 'title' | 'body' | 'action'>>
      activateNotification?: (index: number) => void
    }
  }
  const bridge = root.__cateE2E ??= {}
  bridge.notifications = () => e2eNotifications.map(({ title, body, action, deliveredAt }) => ({
    deliveredAt,
    title,
    body,
    ...(action ? { action: structuredClone(action) } : {}),
  }))
  bridge.activateNotification = (index: number) => { e2eNotifications[index]?.onClick?.() }
}

if (process.env.CATE_E2E === '1') installE2ENotificationBridge()

function recordE2ENotification(opts: NotificationOptions): void {
  installE2ENotificationBridge()
  e2eNotifications.push({
    deliveredAt: Date.now(),
    title: opts.title,
    body: opts.body,
    ...(opts.action ? { action: structuredClone(opts.action) } : {}),
    onClick: opts.onClick,
  })
}

/**
 * Show one OS notification with the GC-reference guard (above) and the macOS
 * dock bounce, the single place that talks to Electron's Notification API.
 * Shared by the NOTIFY_OS IPC handler and the extension `cate.ui.notify` reverse
 * call so both behave identically (and neither re-introduces the click GC bug).
 */
export function showOsNotification(opts: NotificationOptions): void {
  if (process.env.CATE_E2E === '1') {
    recordE2ENotification(opts)
    return
  }
  if (Notification.isSupported()) {
    const notification = new Notification({ title: opts.title, body: opts.body })
    liveNotifications.add(notification)
    const interruptId = opts.action?.type === "revealInterrupt" ? opts.action.interruptId : undefined
    if (interruptId) interruptNotifications.set(interruptId, notification)
    const release = (): void => {
      liveNotifications.delete(notification)
      if (interruptId && interruptNotifications.get(interruptId) === notification) interruptNotifications.delete(interruptId)
    }
    notification.on('click', () => { opts.onClick?.(); release() })
    notification.on('close', release)
    notification.on('failed', release)
    notification.show()
  }
  // Dock bounce on macOS (independent of banner support).
  if (process.platform === 'darwin') {
    app.dock?.bounce('informational')
  }
}

/** Focus the record's current panel owner and let that renderer use the same
 * reveal path as a Needs Input row. Sidebar chats have no panel report, so they
 * fall back to the active main window. */
export function revealInterrupt(record: Interrupt): void {
  const targetId = interruptPresentationPanel(record, id => id.startsWith('cate-direct:')
    || getWindowPanels().some(panel => panel.workspaceId === record.workspaceId && panel.panelId === id), getWindowPanels())
  const panel = targetId
    ? getWindowPanels().find(candidate => candidate.workspaceId === record.workspaceId && candidate.panelId === targetId)
    : undefined
  const win = panel?.ownerWindowId === undefined ? getActiveMainWindow() : getWindow(panel.ownerWindowId)
  if (!win || win.isDestroyed()) return
  focusWindow(win)
  sendToWindow(win.id, NOTIFY_ACTION, { type: 'revealInterrupt', interruptId: record.id })
}

export interface RecordNotificationDependencies {
  notificationsEnabled: () => boolean
  showNotification: (opts: NotificationOptions) => void
  revealInterrupt: (record: Interrupt) => void
  closeNotification?: (id: string) => void
  hasFocusedWindow?: () => boolean
}

/** Subscribe after the store has loaded so restart-cancelled records never
 * produce startup banners. Only the creation transition is a delivery edge. */
export function startRecordNotificationDelivery(
  store: InterruptStore,
  dependencies: RecordNotificationDependencies = {
    notificationsEnabled: () => getSetting('notificationsEnabled') === true,
    showNotification: showOsNotification,
    closeNotification: closeInterruptNotification,
    revealInterrupt,
    hasFocusedWindow: () => listWindows().some(win => !win.isDestroyed() && win.isFocused()),
  },
): () => void {
  const queue = createDeferral({
    get: store.get,
    held: (id, deadline) => store.setDeferredUntil(id, deadline),
    deliver(record) {
      if (!dependencies.notificationsEnabled()) return
      store.markNotified(record.id)
      const body = record.reason === 'acquire' && 'site' in record.payload
        ? t('context:interrupts.needsInput.summary.login', { site: record.payload.site })
        : record.source === 'terminal-hook'
        ? t('context:interrupts.needsInput.summary.terminalPermission')
        : 'questions' in record.payload
          ? (record.payload.questions[0]?.text ?? '').split(/\r?\n/, 1)[0]
          : 'message' in record.payload
            ? record.payload.message.split(/\r?\n/, 1)[0]
            : ''
      const action: NotificationAction = { type: 'revealInterrupt', interruptId: record.id }
      dependencies.showNotification({
        title: record.actor.displayName,
        body,
        action,
        onClick: () => dependencies.revealInterrupt(record),
      })
    },
  })
  const offBreakpoint = subscribeBreakpoints(queue.breakpoint)
  const off = store.subscribe((record, event) => {
    if (event === 'resolved' || record.seenAt !== undefined) { queue.cancel(record.id); dependencies.closeNotification?.(record.id); return }
    if ((event !== 'created' && event !== 'promoted') || !dependencies.notificationsEnabled()) return
    queue.enqueue(record, dependencies.hasFocusedWindow?.() ?? false)
  })
  if (process.env.CATE_E2E === '1') {
    const bridge = (globalThis as typeof globalThis & { __cateE2E?: Record<string, unknown> }).__cateE2E ??= {}
    bridge.flushDeferredNotifications = (time: number) => queue.flushDue(time)
  }
  return () => { off(); offBreakpoint(); queue.dispose() }
}

export function registerHandlers(): void {
  ipcMain.handle(
    NOTIFY_OS,
    async (
      event,
      payload: { title: string; body: string; action?: NotificationAction },
    ) => {
      const win = windowFromEvent(event)
      const ownerWindowId = win?.id ?? -1

      showOsNotification({
        title: payload.title,
        body: payload.body,
        action: payload.action,
        onClick: () => {
          // Focus the owning window, then hand the action back to its renderer.
          if (win && !win.isDestroyed()) focusWindow(win)
          if (payload.action) sendToWindow(ownerWindowId, NOTIFY_ACTION, payload.action)
        },
      })
    },
  )
}
