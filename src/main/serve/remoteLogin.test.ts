// =============================================================================
// Does the server let other computers connect (Remote Works Like Local REQ-019
// AC4)? Test Plan T-U-23.4.23 (**PV**):
// remote-works-like-local §4.3.8
//
// One check per platform through the platform interface, with the port check
// and the settings opener stubbed: nothing here changes or opens the machine's
// settings. A Mac reads Remote Login on, off or can't tell, and opens its
// system setting; Linux reads an SSH server listening on port 22 or not, and
// has no button. The real port check is run once against loopback ports.
// =============================================================================

import { createServer } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { checkSshPort, MAC_SHARING_SETTINGS_URL, openRemoteLoginSettings, readRemoteLogin, type PortCheck } from './remoteLogin'

const stub = (result: PortCheck) => async () => result

describe('T-U-23.4.23 PV the Remote Login check', () => {
  it('Mac: on, off, and can\'t tell; the button opens System Settings › General › Sharing, and stays when it can\'t tell', async () => {
    await expect(readRemoteLogin('darwin', stub('open'))).resolves.toStrictEqual({ platform: 'darwin', remoteLogin: 'on', canOpenSettings: true })
    await expect(readRemoteLogin('darwin', stub('refused'))).resolves.toStrictEqual({ platform: 'darwin', remoteLogin: 'off', canOpenSettings: true })
    await expect(readRemoteLogin('darwin', stub('unknown'))).resolves.toStrictEqual({ platform: 'darwin', remoteLogin: 'unknown', canOpenSettings: true })
    await expect(readRemoteLogin('darwin', async () => { throw new Error('no network stack') })).resolves.toMatchObject({ remoteLogin: 'unknown' })
    const open = vi.fn(async () => {})
    await expect(openRemoteLoginSettings('darwin', open)).resolves.toBe(true)
    expect(open).toHaveBeenCalledWith(MAC_SHARING_SETTINGS_URL)
  })

  it('Linux: an SSH server listening on port 22 or not, or can\'t tell; there is no button', async () => {
    await expect(readRemoteLogin('linux', stub('open'))).resolves.toStrictEqual({ platform: 'linux', sshServer: 'listening', canOpenSettings: false })
    await expect(readRemoteLogin('linux', stub('refused'))).resolves.toStrictEqual({ platform: 'linux', sshServer: 'not-listening', canOpenSettings: false })
    await expect(readRemoteLogin('linux', stub('unknown'))).resolves.toStrictEqual({ platform: 'linux', sshServer: 'unknown', canOpenSettings: false })
    const open = vi.fn(async () => {})
    await expect(openRemoteLoginSettings('linux', open)).resolves.toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  it('the port check: a listener is open, a closed port refused (loopback ports only)', async () => {
    const server = createServer(socket => socket.destroy())
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    await expect(checkSshPort({ port })).resolves.toBe('open')
    await new Promise<void>(resolve => server.close(() => resolve()))
    await expect(checkSshPort({ port })).resolves.toBe('refused')
  })
})
