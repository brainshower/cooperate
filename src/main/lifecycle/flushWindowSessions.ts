import { ipcMain, type IpcMainEvent } from 'electron'
import {
  DOCK_WINDOW_FLUSH_SYNC, DOCK_WINDOW_FLUSH_SYNC_DONE,
  SESSION_FLUSH_SAVE, SESSION_FLUSH_SAVE_DONE,
} from '../../shared/ipc-channels'
import { flushDockWindowsBeforeQuit } from '../dockWindowFlush'
import { getWindow, sendToWindow, windowFromEvent } from '../windowRegistry'
import log from '../logger'

let sequence = 0

/** Dock state must reach main before the owning renderer asks for it to save. */
export async function flushWindowSessions(mainIds: number[], dockIds: number[]): Promise<boolean> {
  const synced = await flushDockWindowsBeforeQuit({
    windowIds: dockIds,
    requestSync: id => sendToWindow(id, DOCK_WINDOW_FLUSH_SYNC),
    subscribeAck: handler => {
      const listener = (event: IpcMainEvent) => {
        const win = windowFromEvent(event)
        if (win) handler(win.id)
      }
      ipcMain.on(DOCK_WINDOW_FLUSH_SYNC_DONE, listener)
      return () => ipcMain.removeListener(DOCK_WINDOW_FLUSH_SYNC_DONE, listener)
    },
    timeoutMs: 600,
  }).catch(() => new Set<number>())
  const waiting = new Set(mainIds.filter(id => {
    const win = getWindow(id)
    return win && !win.webContents.isLoadingMainFrame()
  }))
  const ready = synced.size === dockIds.length && waiting.size === mainIds.length
  if (!waiting.size) return ready
  const requestId = ++sequence
  return new Promise<boolean>(resolve => {
    const done = () => {
      clearTimeout(timer)
      ipcMain.removeListener(SESSION_FLUSH_SAVE_DONE, onAck)
      resolve(ready && !waiting.size)
    }
    const onAck = (event: IpcMainEvent, receivedId: unknown) => {
      if (receivedId !== requestId) return
      const win = windowFromEvent(event)
      if (win && waiting.delete(win.id) && !waiting.size) done()
    }
    const timer = setTimeout(() => {
      log.warn('Session save timed out in windows %s', [...waiting].join(', '))
      done()
    }, 1500)
    ipcMain.on(SESSION_FLUSH_SAVE_DONE, onAck)
    for (const id of waiting) sendToWindow(id, SESSION_FLUSH_SAVE, requestId)
  })
}
