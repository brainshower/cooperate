import { englishT } from '../../shared/i18n'
import { ipcMain } from 'electron'
import { LOCK_STATE } from '../../shared/ipc-channels'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { broadcastToAll } from '../windowRegistry'
import { listWorkspaceLocks, subscribeWorkspaceLocks } from './lockStore'

/** Windows observe the same session-scoped authority used by CLI and panel claims. */
export function registerLockHandlers(): () => void {
  ipcMain.handle(LOCK_STATE, (event, workspaceId?: string) => {
    humanWindowSessionKey(event)
    if (workspaceId !== undefined && (typeof workspaceId !== 'string' || !workspaceId)) throw new Error(englishT('main:lockRequests.invalidWorkspace'))
    return listWorkspaceLocks(workspaceId)
  })
  return subscribeWorkspaceLocks((workspaceId, locks) => {
    broadcastToAll(LOCK_STATE, { workspaceId, locks })
  })
}
