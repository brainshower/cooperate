// =============================================================================
// The server's own settings, from main (Remote Works Like Local REQ-035; REQ-019
// AC4, AC5): Remote Login's state (or the SSH server's, on Linux), the system
// setting that turns it on, and the computers that can connect, with Remove.
// A test copy (CATE_E2E) never reads this account's real authorized_keys, never
// checks the machine's SSH port and never opens System Settings: its computers
// are in its own data folder, its port check is what `CATE_E2E_REMOTE_LOGIN`
// says (`CATE_E2E_SERVE_PLATFORM=linux` gives it Linux's SSH server line), and
// opening the setting is only logged.
// =============================================================================

import { join } from 'node:path'
import { app, ipcMain, shell } from 'electron'
import log from '../logger'
import { SERVER_COMPUTERS_LIST, SERVER_COMPUTERS_REMOVE, SERVER_REMOTE_LOGIN, SERVER_REMOTE_LOGIN_OPEN } from '../../shared/ipc-channels'
import type { RemoteLoginView, ServerComputersAnswer } from '../../shared/serverComputers'
import { createAuthorizedComputers } from '../serve/authorizedComputers'
import { openRemoteLoginSettings, readRemoteLogin, type PortCheck } from '../serve/remoteLogin'
import type { ServePlatformName } from '../serve/platform'

const testCopy = () => process.env.CATE_E2E === '1'

function platformName(): ServePlatformName | null {
  // A test copy can be told it runs on Linux (its SSH server line, C-51), on any computer.
  if (testCopy() && process.env.CATE_E2E_SERVE_PLATFORM === 'linux') return 'linux'
  return process.platform === 'darwin' || process.platform === 'linux' ? process.platform : null
}

function computers() {
  return createAuthorizedComputers(testCopy() ? { path: join(app.getPath('userData'), 'e2e-authorized_keys') } : {})
}

/** A test copy's port check, as its environment says (default: can't tell). */
function e2ePortCheck(): Promise<PortCheck> {
  const said = process.env.CATE_E2E_REMOTE_LOGIN
  return Promise.resolve(said === 'open' || said === 'refused' ? said : 'unknown')
}

export function registerServerComputersHandlers(): void {
  ipcMain.handle(SERVER_REMOTE_LOGIN, async (): Promise<RemoteLoginView> => {
    const platform = platformName()
    if (!platform) return null
    const state = await readRemoteLogin(platform, testCopy() ? e2ePortCheck : undefined)
    return state.platform === 'darwin' ? { platform: 'darwin', remoteLogin: state.remoteLogin } : { platform: 'linux', sshServer: state.sshServer }
  })

  ipcMain.handle(SERVER_REMOTE_LOGIN_OPEN, async (): Promise<boolean> => {
    const platform = platformName()
    if (!platform) return false
    return openRemoteLoginSettings(platform, async url => {
      if (testCopy()) { log.info('[server-settings] would open the Remote Login setting'); return }
      await shell.openExternal(url)
    }).catch(error => { log.warn('[server-settings] could not open the Remote Login setting: %O', error); return false })
  })

  ipcMain.handle(SERVER_COMPUTERS_LIST, async (): Promise<ServerComputersAnswer> => {
    try {
      return { ok: true, computers: await computers().list() }
    } catch (error) {
      log.warn('[server-settings] the computers that can connect could not be read: %s', (error as Error).message)
      return { ok: false }
    }
  })

  ipcMain.handle(SERVER_COMPUTERS_REMOVE, async (_event, id: unknown): Promise<boolean> => {
    if (typeof id !== 'string' || !id) return false
    try {
      const removed = await computers().remove(id)
      log.info('[server-settings] a computer was %s', removed ? 'removed' : 'not found')
      return removed
    } catch (error) {
      log.warn('[server-settings] a computer could not be removed: %s', (error as Error).message)
      return false
    }
  })
}
