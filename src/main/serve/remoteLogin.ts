// =============================================================================
// Does this server let other computers connect (Remote Works Like Local REQ-019
// AC4)? A computer joins over SSH, so the server needs its SSH service on:
//
//   - macOS: Remote Login (System Settings › General › Sharing). It is on when
//     something accepts connections on this computer's SSH port; the server's
//     settings can open that system setting.
//   - Linux: an SSH server listening on port 22. There is no button: the
//     screen gives the instruction (install and start the SSH server).
//
// When the check can't tell (anything but a clear accept or refusal), it says
// so; on a Mac the button stays (REQ-019 failure modes). Runs on the server's
// own screen only (AC5): it is about the server computer, not a joined screen.
//
// Nothing here runs by itself: the port check and the settings opener are
// injected, so tests never touch the machine's settings.
// =============================================================================

import { connect } from 'node:net'
import type { ServePlatformName } from './platform'

/** The SSH port the check looks at. */
export const SSH_PORT = 22

export type PortCheck = 'open' | 'refused' | 'unknown'

export type RemoteLoginState =
  | { platform: 'darwin'; remoteLogin: 'on' | 'off' | 'unknown'; canOpenSettings: true }
  | { platform: 'linux'; sshServer: 'listening' | 'not-listening' | 'unknown'; canOpenSettings: false }

/** The system setting a Mac's button opens (System Settings › General › Sharing). */
export const MAC_SHARING_SETTINGS_URL = 'x-apple.systempreferences:com.apple.Sharing-Settings.extension'

export interface RemoteLoginPlatform {
  /** What the port check means here. */
  read(port: PortCheck): RemoteLoginState
  /** Open the system setting, when there is one (a Mac). */
  openSettings?(open: (url: string) => Promise<void>): Promise<void>
}

/** Remote Login per platform, behind one interface (Test Plan **PV**). */
export const REMOTE_LOGIN: Record<ServePlatformName, RemoteLoginPlatform> = {
  darwin: {
    read: port => ({ platform: 'darwin', remoteLogin: port === 'open' ? 'on' : port === 'refused' ? 'off' : 'unknown', canOpenSettings: true }),
    openSettings: open => open(MAC_SHARING_SETTINGS_URL),
  },
  linux: {
    read: port => ({ platform: 'linux', sshServer: port === 'open' ? 'listening' : port === 'refused' ? 'not-listening' : 'unknown', canOpenSettings: false }),
  },
}

/** Is anything accepting on this computer's SSH port? A refusal is a clear no;
 *  a timeout or any other error is "can't tell". */
export function checkSshPort(opts: { port?: number; host?: string; timeoutMs?: number } = {}): Promise<PortCheck> {
  return new Promise(resolve => {
    const socket = connect(opts.port ?? SSH_PORT, opts.host ?? '127.0.0.1')
    const done = (result: PortCheck) => { clearTimeout(timer); socket.destroy(); resolve(result) }
    const timer = setTimeout(() => done('unknown'), opts.timeoutMs ?? 2_000)
    socket.once('connect', () => done('open'))
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code === 'ECONNREFUSED' ? 'refused' : 'unknown'))
  })
}

/** The server's Remote Login (or SSH server) state now. */
export async function readRemoteLogin(platform: ServePlatformName, check: () => Promise<PortCheck> = checkSshPort): Promise<RemoteLoginState> {
  let port: PortCheck
  try { port = await check() } catch { port = 'unknown' }
  return REMOTE_LOGIN[platform].read(port)
}

/** Open the system setting for Remote Login; false where there is none (Linux). */
export async function openRemoteLoginSettings(platform: ServePlatformName, open: (url: string) => Promise<void>): Promise<boolean> {
  const opener = REMOTE_LOGIN[platform].openSettings
  if (!opener) return false
  await opener(open)
  return true
}
