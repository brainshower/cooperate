import { setWorkspaceMenuEnabled } from './menu'
import { dialog, ipcMain, type IpcMainEvent } from 'electron'
import { t } from '../shared/i18n'
import { WORKSPACE_VIEW_EVENT, WORKSPACE_VIEW, WORKSPACE_VIEW_ANSWER, WORKSPACE_VIEW_CLOSE } from '../shared/ipc-channels'
import type { ViewClose, ViewRequest } from '../shared/workspaceChooser'
import { isLocalLocator } from '../shared/runtimeLocator'
import { getWorkspaceInfo } from './workspaceManager'
import { getActiveMainWindow, onWindowClosed, onMainWindowFocused, onMainWorkspaceClaimed, getWindow, getWindowType, getWindowWorkspaceId, listWindows, mainWorkspaceOf, workspaceViews,
  claimMainWorkspace, releaseWorkspaceView, reportVisibleTabs, visibleInView, windowFromEvent, sendToWindow } from './windowRegistry'
import { onScreen } from './workspaceChooserIpc'
import { bringWindowForward } from './windows/bringForward'
import { createWindow } from './windows/windowFactory'
import { setViewSnapshot, setViewCloseHandler, retireView, retiringView, forgetView } from './windowPlans'
import { holdLayoutLive } from './workspaceModel/appLayoutModel'
import { flushWindowSessions } from './lifecycle/flushWindowSessions'
import { sessionEnding } from './lifecycle/sessionEnding'
import { keepAppWithoutWindows } from './serve/serveState'
import { isQuitCommitted } from './lifecycle/quitConfirm'
import { closingToKeepRunning } from './lifecycle/keepRunning'
import log from './logger'

function tellViews(key: string): void {
  const ids = workspaceViews(key)
  for (const id of ids) {
    const panels = ids.filter(other => other !== id).flatMap(visibleInView)
    sendToWindow(id, WORKSPACE_VIEW_EVENT, { kind: 'siblings', shared: ids.length > 1, panels })
  }
}

let sequence = 0
function ask(id: number, workspaceId: string, step: ViewClose['step']): Promise<boolean> {
  const win = getWindow(id)
  if (!win || win.webContents.isDestroyed() || win.webContents.isCrashed()) return Promise.resolve(false)
  const contents = win.webContents
  const token = ++sequence
  return new Promise(resolve => {
    const finish = (answer = false) => {
      win.removeListener('closed', cancel)
      contents.removeListener('did-start-loading', cancel)
      contents.removeListener('render-process-gone', cancel)
      clearTimeout(timer)
      ipcMain.removeListener(WORKSPACE_VIEW_ANSWER, receive)
      resolve(answer)
    }
    const cancel = () => finish()
    const receive = (event: IpcMainEvent, key: number, accepted: boolean) => {
      if (key === token && event.sender === contents) finish(accepted === true)
    }
    win.once('closed', cancel)
    const timer = setTimeout(cancel, 120_000)
    contents.once('did-start-loading', cancel)
    contents.once('render-process-gone', cancel)
    ipcMain.on(WORKSPACE_VIEW_ANSWER, receive)
    sendToWindow(id, WORKSPACE_VIEW_CLOSE, { token, workspaceId, step } satisfies ViewClose)
  })
}

const pending = new Set<string>()
async function close(id: number, all: boolean): Promise<string[]> {
  const key = mainWorkspaceOf(id)
  const win = getWindow(id)
  if (!key || !win || pending.has(key)) return []
  pending.add(key)
  try {
    const views = workspaceViews(key)
    const last = all || views.length === 1
    const workspace = getWorkspaceInfo(key)
    if (!workspace) return []
    if (all && views.length > 1) {
      const result = await dialog.showMessageBox(win, {
        type: 'question', message: t('main:menu.file.closeViews', { name: workspace.name, count: views.length }),
        buttons: [t('common:actions.closeWorkspace'), t('common:actions.cancel')], cancelId: 1, defaultId: 1,
      })
      if (result.response !== 0) return []
    }
    const keep = last && keepAppWithoutWindows()
    const targets = last ? views : [id]
    for (const target of targets) {
      if (!await ask(target, key, last && !keep && target === id ? 'check' : 'view')) return []
    }
    const docks = listWindows().filter(w => getWindowType(w.id) === 'dock' && getWindowWorkspaceId(w.id) === key)
    const flushed = await flushWindowSessions(targets, last ? docks.map(w => w.id) : [])
    if (!flushed || !await ask(id, key, 'save')) {
      if (!win.isDestroyed() && !isQuitCommitted() && !closingToKeepRunning()) {
        await dialog.showMessageBox(win, { type: 'warning', message: t('main:menu.file.closeSaveFailed') })
      }
      return []
    }
    if (isQuitCommitted() || closingToKeepRunning() || mainWorkspaceOf(id) !== key) return []
    if (!last) {
      retireView(id)
      releaseWorkspaceView(id)
      tellViews(key)
      win.close()
      return [key]
    }
    const anotherWindow = () => listWindows().some(w =>
      getWindowType(w.id) === 'main' && !views.includes(w.id) && !retiringView(w.id))
    if (!anotherWindow()) sessionEnding('last-window')
    if (!await ask(id, key, keep ? 'leave' : 'remove')) return []
    for (const target of views) {
      releaseWorkspaceView(target)
      if (target !== id) {
        retireView(target)
        getWindow(target)?.close()
      }
    }
    if (keep) for (const dock of docks) dock.close()
    // Decide and reserve synchronously. Concurrent closes must see this
    // window's decision even before Electron finishes unloading it.
    if (anotherWindow()) {
      retireView(id)
      win.close()
    } else await ask(id, key, 'picker')
    return [key]
  } finally {
    updateMenu()
    pending.delete(key)
  }
}

function updateMenu(): void {
  const win = getActiveMainWindow()
  setWorkspaceMenuEnabled(!!win && !!mainWorkspaceOf(win.id))
}

export function registerWorkspaceViews(): void {
  onMainWindowFocused(updateMenu)
  onMainWorkspaceClaimed(updateMenu)
  onWindowClosed(id => {
    forgetView(id)
    const workspace = mainWorkspaceOf(id)
    queueMicrotask(() => {
      updateMenu()
      if (workspace) tellViews(workspace)
    })
  })
  setViewCloseHandler(id => {
    if (!mainWorkspaceOf(id)) return false
    void close(id, false).catch(error => log.warn('Window close failed', error))
    return true
  })
  ipcMain.handle(WORKSPACE_VIEW, async (event, request: ViewRequest): Promise<string[]> => {
    const win = windowFromEvent(event)
    const id = win && mainWorkspaceOf(win.id)
    if (!win || getWindowType(win.id) !== 'main') return []
    if (request.kind === 'restoreFolderless') {
      const ws = getWorkspaceInfo(request.workspaceId)
      if (ws && !ws.rootPath && !workspaceViews(ws.id).length) {
        const other = createWindow({ type: 'main' })
        if (!claimMainWorkspace(ws.id, other.id)) other.destroy()
      }
      return []
    }
    if (!id) return []
    if (request.kind === 'editor' && typeof request.panel === 'string') {
      if (request.content !== undefined && typeof request.content !== 'string') return []
      for (const other of workspaceViews(id)) {
        if (other !== win.id) sendToWindow(other, WORKSPACE_VIEW_EVENT, request)
      }
      return []
    }
    if (request.kind === 'focus') {
      const other = workspaceViews(id).find(view => view !== win.id && visibleInView(view).includes(request.panel))
      const target = other && getWindow(other)
      if (target) bringWindowForward(target)
      return []
    }
    if (request.kind === 'close') return close(win.id, true)
    if (request.kind === 'visible' && Array.isArray(request.panels)) {
      updateMenu()
      reportVisibleTabs(win.id, request.panels.filter(p => typeof p === 'string'))
      tellViews(id)
    }
    if (request.kind === 'new' && !pending.has(id)) {
      const ws = getWorkspaceInfo(id)
      if (!ws || request.snapshot.workspaceId !== id) return []
      if (ws.rootPath && isLocalLocator(ws.rootPath)) await holdLayoutLive(ws.rootPath)
      if (pending.has(id) || mainWorkspaceOf(win.id) !== id) return []
      const other = createWindow({ type: 'main' })
      if (!claimMainWorkspace(id, other.id, true)) { other.destroy(); return [] }
      tellViews(id)
      const bounds = onScreen(request.bounds)
      if (bounds) other.setBounds(bounds)
      setViewSnapshot(other.id, { ...request.snapshot, rootPath: ws.rootPath || null, connection: ws.connection })
    }
    return workspaceViews(id).filter(other => other !== win.id).flatMap(visibleInView)
  })
}
