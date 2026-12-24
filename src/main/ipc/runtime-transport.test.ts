// Tests for the transport-selection + WSL-distro plumbing in ipc/runtime.ts.
// These cover the branches the existing runtime.test.ts (mintRuntimeId) and
// connection.test.ts (manager lifecycle) don't: buildTransport's guards and the
// `wsl.exe --list --quiet` UTF-16LE parsing.
//
// child_process.execFile is mocked through its util.promisify.custom hook so the
// promisified `execFileP(...)` in the module resolves with our fixture. process
// .platform is overridden per test (the module branches on win32).
// Test Plans: always-on-server-fixes §4.8.2, always-on-server §4.1.4, remote-connection §4.3.1

import { afterEach, beforeEach, describe, expect, test, vi, it } from 'vitest'

const { wslExec } = vi.hoisted(() => ({ wslExec: vi.fn() }))

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  // Minimal execFile whose promisified form delegates to our fixture. The real
  // listWslDistros() calls execFileP('wsl.exe', ['--list','--quiet'], {encoding:'buffer'}).
  const execFile = (() => {}) as unknown as { [k: symbol]: unknown }
  execFile[Symbol.for('nodejs.util.promisify.custom')] = (_cmd: string, args: string[]) => wslExec(args)
  return { ...actual, execFile }
})

// getSshSecret reads from Electron-backed storage; stub it so the SSH branch of
// buildTransport is exercisable in a plain node test.
vi.mock('../runtime/sshSecretStore', () => ({
  getSshSecret: vi.fn(async () => null),
  saveSshSecret: vi.fn(async () => {}),
  deleteSshSecret: vi.fn(async () => {}),
  attachServerRuntime: vi.fn(async () => null),
  serverRecordFor: vi.fn(async () => null),
  recordSignIn: vi.fn(async () => ({})),
}))
vi.mock('../shellEnv', () => ({
  getShellEnv: () => ({ PATH: '/usr/bin', SSH_AUTH_SOCK: '/tmp/resolved-agent.sock' }),
}))

import { writeFileSync } from 'fs'
import { join } from 'path'
import { E2E_LOOPBACK_HOST, buildTransport, joinServeRoot, joinStartOverride, joinTestShell, listWslDistros, watchForWake } from './runtime'
import { E2eLoopbackTransport, LoopbackShell } from '../runtime/transports/e2eLoopbackTransport'
import { JoinTransport } from '../runtime/transports/joinTransport'
import { AddressesTransport } from '../runtime/transports/addressesTransport'
import { SshTransport } from '../runtime/transports/sshTransport'
import { WslTransport } from '../runtime/transports/wslTransport'
import { makeTestTemp } from '../../test/testTempFolder'

const openSshKey = '-----BEGIN OPENSSH PRIVATE KEY-----\ntest fixture\n-----END OPENSSH PRIVATE KEY-----\n'

const origPlatform = process.platform
function setPlatform(p: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: p, configurable: true })
}
/** UTF-16LE buffer like wsl.exe emits. */
const wsl16 = (s: string): Buffer => Buffer.from(s, 'utf16le')

/** A server workspace joins the server app there (Always-On Server REQ-001):
 *  its transport runs the bridge over SSH, never a back end of its own. */
function joinedOverSsh(t: unknown): SshTransport {
  expect(t).toBeInstanceOf(JoinTransport)
  const shell = (t as JoinTransport).shell
  expect(shell).toBeInstanceOf(SshTransport)
  return shell as SshTransport
}

beforeEach(() => {
  wslExec.mockReset()
  // Every test that builds a server transport names the server's serve folder (INV-13).
  vi.stubEnv('CATE_E2E_JOIN_SERVE_ROOT', '/tmp/server-copy/serve')
})
afterEach(() => {
  setPlatform(origPlatform)
  vi.unstubAllEnvs()
})

describe(listWslDistros, () => {
  it('returns [] on a non-Windows host without shelling out', async () => {
    setPlatform('darwin')
    await expect(listWslDistros()).resolves.toStrictEqual([])
    expect(wslExec).not.toHaveBeenCalled()
  })

  it('parses UTF-16LE output into a clean distro list', async () => {
    setPlatform('win32')
    wslExec.mockResolvedValue({ stdout: wsl16('Ubuntu-22.04\r\nDebian\r\nkali-linux\r\n') })
    await expect(listWslDistros()).resolves.toStrictEqual(['Ubuntu-22.04', 'Debian', 'kali-linux'])
    expect(wslExec).toHaveBeenCalledWith(['--list', '--quiet'])
  })

  it('drops blank/whitespace-only lines and trims trailing newline', async () => {
    setPlatform('win32')
    wslExec.mockResolvedValue({ stdout: wsl16('Ubuntu\r\n\r\n   \r\nDebian') })
    await expect(listWslDistros()).resolves.toStrictEqual(['Ubuntu', 'Debian'])
  })

  it('tolerates LF-only line endings', async () => {
    setPlatform('win32')
    wslExec.mockResolvedValue({ stdout: wsl16('Ubuntu\nDebian\n') })
    await expect(listWslDistros()).resolves.toStrictEqual(['Ubuntu', 'Debian'])
  })

  it('returns [] when wsl.exe is missing / errors (no WSL feature)', async () => {
    setPlatform('win32')
    wslExec.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    await expect(listWslDistros()).resolves.toStrictEqual([])
  })
})

describe(buildTransport, () => {
  it.each([
    { kind: 'wsl' as const, distro: 'Ubuntu', distroPath: '~/project' },
    { kind: 'server' as const, host: 'host', user: 'user', remotePath: 'project' },
  ])('rejects a relative $kind workspace path', async (spec) => {
    await expect(buildTransport('runtime_relative', spec)).rejects.toThrow(
      'Remote workspace path must be an absolute POSIX path',
    )
  })

  it('rejects a WSL spec on a non-Windows host with a clear message', async () => {
    setPlatform('darwin')
    await expect(
      buildTransport('wsl_Ubuntu', { kind: 'wsl', distro: 'Ubuntu', distroPath: '/home/me/p' }),
    ).rejects.toThrow(/only available on Windows/)
  })

  it('rejects when no distros are installed', async () => {
    setPlatform('win32')
    wslExec.mockResolvedValue({ stdout: wsl16('') })
    await expect(
      buildTransport('wsl_Ubuntu', { kind: 'wsl', distro: 'Ubuntu', distroPath: '/p' }),
    ).rejects.toThrow(/No WSL distros/)
  })

  it('rejects an unknown distro and lists the installed ones', async () => {
    setPlatform('win32')
    wslExec.mockResolvedValue({ stdout: wsl16('Ubuntu-22.04\r\nDebian\r\n') })
    await expect(
      buildTransport('wsl_Fedora', { kind: 'wsl', distro: 'Fedora', distroPath: '/p' }),
    ).rejects.toThrow(/not found.*Ubuntu-22\.04, Debian/)
  })

  it('builds a WslTransport for an installed distro', async () => {
    setPlatform('win32')
    wslExec.mockResolvedValue({ stdout: wsl16('Ubuntu-22.04\r\n') })
    const t = await buildTransport('wsl_Ubuntu-22.04', {
      kind: 'wsl',
      distro: 'Ubuntu-22.04',
      distroPath: '/home/me/proj',
    })
    expect(t).toBeInstanceOf(WslTransport)
    expect(t.kind).toBe('wsl')
  })

  it('builds an SshTransport for a server spec (no platform gate)', async () => {
    setPlatform('darwin')
    const t = await buildTransport('srv_abc', {
      kind: 'server',
      host: 'example.com',
      user: 'ubuntu',
      port: 2222,
      remotePath: '/home/ubuntu/proj',
      auth: { useAgent: false },
    })
    joinedOverSsh(t)
    expect(t.kind).toBe('server')
  })

  it('a server workspace joins: only an attempt the person asked for may start the server app (Parked 4 A)', async () => {
    setPlatform('darwin')
    const spec = { kind: 'server', host: 'example.com', user: 'u', remotePath: '/p', auth: { useAgent: false } } as const
    expect((await buildTransport('srv_a', spec) as JoinTransport).startPolicy).toBe('unlessQuit')
    expect((await buildTransport('srv_a', spec, { startPolicy: 'always' }) as JoinTransport).startPolicy).toBe('always')
  })

  it('under test the serve folder must be the server copy\'s, and no start command runs unless one is given', () => {
    expect(joinServeRoot({ VITEST: 'true', CATE_E2E_JOIN_SERVE_ROOT: '/tmp/s' })).toBe("'/tmp/s'")
    expect(() => joinServeRoot({ VITEST: 'true' })).toThrow(/CATE_E2E_JOIN_SERVE_ROOT/)
    expect(() => joinServeRoot({ CATE_E2E: '1' })).toThrow(/CATE_E2E_JOIN_SERVE_ROOT/)
    // Outside a test: the server's own folder, under its home.
    expect(joinServeRoot({})).toMatch(/^"\$HOME"\//)
    // The switch is test-only: outside a test it is ignored (GAP-011).
    expect(joinServeRoot({ CATE_E2E_JOIN_SERVE_ROOT: '/tmp/s' })).toMatch(/^"\$HOME"\//)
    expect(joinServeRoot({ CATE_E2E: '0', CATE_E2E_JOIN_SERVE_ROOT: '/tmp/s' })).toMatch(/^"\$HOME"\//)
    expect(joinStartOverride({ CATE_E2E: '1' })).toBeNull()
    expect(joinStartOverride({ VITEST: 'true', CATE_E2E_SERVE_START_CMD: 'sh /tmp/start.sh' })).toBe('sh /tmp/start.sh')
    expect(joinStartOverride({})).toBeUndefined()
  })

  it('the e2e loopback host is a second daemon on this machine, only in an e2e run', async () => {
    setPlatform('darwin')
    const spec = { kind: 'server', host: E2E_LOOPBACK_HOST, user: 'e2e', remotePath: '/tmp/remote-root' } as const
    // Outside an e2e run the name is a host like any other.
    vi.stubEnv('CATE_E2E', '')
    joinedOverSsh(await buildTransport('srv_loop', spec))
    const tarball = join(makeTestTemp('loopback-'), 'runtime.tgz')
    writeFileSync(tarball, 'not a real tarball')
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_RUNTIME_TARBALL', tarball)
    // A single-app spec of sub-phase 1: no server copy to join.
    vi.stubEnv('CATE_E2E_JOIN_SERVE_ROOT', '')
    const loopback = await buildTransport('srv_loop', spec)
    // A second daemon on this machine, behind the server-program commands an SSH
    // server gets (phase 23 INV-10).
    expect(loopback).toBeInstanceOf(E2eLoopbackTransport)
    expect(loopback.kind).toBe('server')
    // A joining copy reaches no other host: no test can open SSH to a real one.
    vi.stubEnv('CATE_E2E_JOIN_SERVE_ROOT', '/tmp/server-copy/serve')
    await expect(buildTransport('srv_other', { ...spec, host: 'example.com' })).rejects.toThrow(/example\.com/)
    vi.unstubAllEnvs()
  })

  it('T-U-23.3.17 a joining test copy reaches the one other computer app-driver named by real SSH, and no other host', async () => {
    setPlatform('darwin')
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_JOIN_SERVE_ROOT', '/tmp/server-copy/serve')
    const spec = { kind: 'server', host: 'mini.invalid', user: 'tester', remotePath: '/tmp/remote-root' } as const
    // Not named: refused, as before (no test opens SSH to a real host).
    await expect(buildTransport('srv_real', spec)).rejects.toThrow(/mini\.invalid/)
    expect(joinTestShell('mini.invalid', { CATE_E2E: '1' })).toBe('refused')
    // Named by app-driver's `start --join --server`: the SSH shell, built and not started.
    vi.stubEnv('CATE_E2E_JOIN_HOST', 'mini.invalid')
    const ssh = joinedOverSsh(await buildTransport('srv_real', spec))
    expect(ssh).toMatchObject({ kind: 'server' })
    expect(joinTestShell('mini.invalid', { CATE_E2E_JOIN_HOST: 'mini.invalid' })).toBe('ssh')
    // Another host is still refused, and this machine's names still use the loopback.
    await expect(buildTransport('srv_other', { ...spec, host: 'example.com' })).rejects.toThrow(/example\.com/)
    expect(joinTestShell(E2E_LOOPBACK_HOST, { CATE_E2E_JOIN_HOST: 'mini.invalid' })).toBe('loopback')
    expect(((await buildTransport('srv_loop', { ...spec, host: E2E_LOOPBACK_HOST })) as JoinTransport).shell).toBeInstanceOf(LoopbackShell)
    // The joining copy never starts an app there by itself.
    expect(joinStartOverride({ CATE_E2E: '1', CATE_E2E_JOIN_HOST: 'mini.invalid' })).toBeNull()
    vi.unstubAllEnvs()
  })

  it('T-U-23.2.06 a workspace with several addresses tries each, the last that worked first, each with the recorded identity', async () => {
    setPlatform('darwin')
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_JOIN_SERVE_ROOT', '/tmp/server-copy/serve')
    const t = await buildTransport('srv_loop', {
      kind: 'server', host: E2E_LOOPBACK_HOST, user: 'e2e', remotePath: '/tmp/remote-root', serverId: 'id-home',
      addresses: [{ host: 'localhost', user: 'e2e' }, { host: E2E_LOOPBACK_HOST, user: 'e2e' }, { host: '127.0.0.1', user: 'e2e' }],
    })
    expect(t).toBeInstanceOf(AddressesTransport)
    expect((t as AddressesTransport).addresses.map(a => a.host)).toStrictEqual(['localhost', E2E_LOOPBACK_HOST, '127.0.0.1'])
    vi.unstubAllEnvs()
  })

  it('a joining copy reaches the loopback through the server copy\'s launcher, with no back end of its own', async () => {
    setPlatform('darwin')
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_JOIN_SERVE_ROOT', '/tmp/server-copy/serve')
    const t = await buildTransport('srv_loop', { kind: 'server', host: E2E_LOOPBACK_HOST, user: 'e2e', remotePath: '/tmp/remote-root' })
    expect(t).toBeInstanceOf(JoinTransport)
    expect((t as JoinTransport).shell).toBeInstanceOf(LoopbackShell)
  })

  it('reads a key from a QUOTED path (strips the quotes — #335)', async () => {
    setPlatform('darwin')
    const dir = makeTestTemp('key-')
    const keyFile = join(dir, 'id_rsa')
    writeFileSync(keyFile, openSshKey)
    const t = await buildTransport('srv_q', {
      kind: 'server',
      host: 'h',
      user: 'u',
      remotePath: '/p',
      auth: { keyPath: `"${keyFile}"`, useAgent: false },
    })
    joinedOverSsh(t)
  })

  it('rejects a PuTTY .ppk key with a clear message (#333)', async () => {
    setPlatform('darwin')
    const dir = makeTestTemp('key-')
    const keyFile = join(dir, 'mykey.ppk')
    writeFileSync(keyFile, 'PuTTY-User-Key-File-2: ssh-rsa\nEncryption: none\n')
    await expect(
      buildTransport('srv_ppk', { kind: 'server', host: 'h', user: 'u', remotePath: '/p', auth: { keyPath: keyFile } }),
    ).rejects.toThrow(/PuTTY .ppk/)
  })

  it('gives a clear error when the key file is missing (#335)', async () => {
    setPlatform('darwin')
    await expect(
      buildTransport('srv_missing', {
        kind: 'server', host: 'h', user: 'u', remotePath: '/p',
        auth: { keyPath: '/no/such/key', useAgent: false },
      }),
    ).rejects.toThrow(/Couldn't read the SSH private key.*file not found/)
  })
})

// Remote Connection REQ-005 AC6 (phase 23): the wake and network triggers are wired.
describe(watchForWake, () => {
  it('T-U-23.1.10 resume from sleep runs the waiting attempts at once; the network coming back does too, only while retrying', () => {
    vi.useFakeTimers()
    try {
      let resume: (() => void) | undefined
      const power = { on: vi.fn((event: string, fn: () => void) => { if (event === 'resume') resume = fn }) }
      let online = false
      const network = { isOnline: () => online }
      let retrying: string[] = []
      const manager = { wakeReconnects: vi.fn(), reconnectingIds: () => retrying }
      const stop = watchForWake(power as never, network as never, manager)
      resume!()
      expect(manager.wakeReconnects).toHaveBeenCalledTimes(1)

      // Back online with nothing retrying: nothing to do.
      online = true
      vi.advanceTimersByTime(2_000)
      expect(manager.wakeReconnects).toHaveBeenCalledTimes(1)
      // Offline, then back online while a schedule waits: an attempt at once.
      online = false
      retrying = ['srv_a']
      vi.advanceTimersByTime(2_000)
      online = true
      vi.advanceTimersByTime(2_000)
      expect(manager.wakeReconnects).toHaveBeenCalledTimes(2)
      // Staying online does not repeat it.
      vi.advanceTimersByTime(10_000)
      expect(manager.wakeReconnects).toHaveBeenCalledTimes(2)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
