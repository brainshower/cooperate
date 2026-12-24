// "Do you trust this folder" for a joined folder, the joining app's main (Always-On
// Server Phase B, REQ-026 AC5). Test Plan §4.7.1, T-I-23.2.26 (trust part):
// always-on-server
//
// The join channel is a stand-in `serve` host. A folder on a server app that answers
// trust is asked there; one that can't be asked counts as not trusted; a folder not
// on such a server (local, a back end of its own, an older server app) is `local`.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  features: undefined as string[] | undefined,
  serveCall: vi.fn(),
}))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn() } }))
vi.mock('./joinedSettings', () => ({ withinTime: <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('not-reachable')), 50))]) }))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: {
    backEndHello: () => (h.features ? { features: h.features } : null),
    resolve: () => ({ serve: { call: h.serveCall } }),
  },
}))

import { servedTrust, trustOnServer } from './joinedTrust'

const LOCATOR = 'cooperate-runtime://rt-1/work/repo'
const JOIN = ['pty.attach', 'serve.services', 'serve.trust']

beforeEach(() => {
  h.features = JOIN
  h.serveCall.mockReset()
})

describe('T-I-23.2.26 trust of a joined folder is asked of the server', () => {
  it('reads the server\'s answer for the screen\'s folder, and saves an answer there', async () => {
    h.serveCall.mockResolvedValueOnce({ ok: true, value: false }).mockResolvedValueOnce({ ok: true, value: true }).mockResolvedValueOnce({ ok: true, value: true })
    await expect(servedTrust(LOCATOR)).resolves.toBe('not-trusted')
    await expect(trustOnServer(LOCATOR)).resolves.toBe(true)
    await expect(servedTrust(LOCATOR)).resolves.toBe('trusted')
    expect(h.serveCall.mock.calls.map(c => [c[0], c[1], c[2]])).toStrictEqual([['trust', 'get', []], ['trust', 'trust', []], ['trust', 'get', []]])
  })

  it('a server that fails, never answers or isn\'t connected counts as unreachable; nothing is saved', async () => {
    h.serveCall.mockResolvedValueOnce({ ok: false, error: { message: 'gone' } })
    await expect(servedTrust(LOCATOR)).resolves.toBe('unreachable')
    h.serveCall.mockReturnValueOnce(new Promise(() => {}))
    await expect(servedTrust(LOCATOR)).resolves.toBe('unreachable')
    h.serveCall.mockRejectedValueOnce(new Error('dropped'))
    await expect(trustOnServer(LOCATOR)).resolves.toBe(false)
    h.features = undefined
    await expect(servedTrust(LOCATOR)).resolves.toBe('unreachable')
    await expect(trustOnServer(LOCATOR)).resolves.toBe(false)
  })

  it('a local folder, a back end of its own or an older server app: this computer\'s list decides', async () => {
    await expect(servedTrust('/Users/me/repo')).resolves.toBe('local')
    h.features = ['pty.attach']
    await expect(servedTrust(LOCATOR)).resolves.toBe('local')
    h.features = ['pty.attach', 'serve.services']
    await expect(servedTrust(LOCATOR)).resolves.toBe('local')
    expect(h.serveCall).not.toHaveBeenCalled()
  })
})
