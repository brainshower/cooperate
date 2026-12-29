// Test Plans: remote-connection §4.3.1, cooperate-rename §4.1.4, cooperate-rename §4.4.2, remote-works-like-local §4.3.2, remote-works-like-local §4.3.3
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams, spawn as nodeSpawn } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { messageText } from '../../../shared/i18n'
import { refOf } from '../../../shared/i18n/messageError'

vi.mock('../../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../runtimeArtifacts', () => ({
  ensureLocalTarball: vi.fn(async () => '/tmp/cate-runtime.tgz'),
  isRuntimeDevMode: () => false,
  isRuntimeTarget: (target: string) => ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'].includes(target),
  localTarballIfPresent: () => null,
  releaseUrl: () => 'https://example.invalid/runtime.tgz',
  tarballHash: vi.fn(),
  localRuntimeBundlePath: () => null,
  canSupplyServerProgram: () => true,
  shippedRuntimeTarget: () => 'linux-x64',
  RUNTIME_TARGETS: ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'],
}))

import { classifySshFailure, endIdleSharedConnections, notAcceptingInstructions, signedInWithKey, SshTransport, withoutDebugLines } from './sshTransport'
import { SWAPPED_BRAND, swappedBrandModule, SWAPPED_PINNED } from '../../../test/brandSwap'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES, SSH_ENV_PATTERN } from '../../../shared/processEnvNames'
const TEST_HOME_DIR = BRAND.pinned.homeDirName

class FakePipe extends EventEmitter {
  write = vi.fn()
}

class FakeChild extends EventEmitter {
  stdin = new FakePipe()
  stdout = new FakePipe()
  stderr = new FakePipe()
  kill = vi.fn()
}

interface SpawnCall {
  binary: string
  args: string[]
  options: { env?: NodeJS.ProcessEnv }
  child: FakeChild
}

let calls: SpawnCall[]
let transports: SshTransport[]
let installed: boolean
let connectionFailure: string
let spawnFailure: NodeJS.ErrnoException | null
let removalFails: boolean

function commandResult(binary: string, args: string[]): { stdout?: string; stderr?: string; code?: number; hold?: boolean } {
  if (binary === 'scp') return { code: 0 }
  const command = args.at(-1) ?? ''
  if (command.includes('/runtime.cjs') && command.includes('--root')) return { hold: true }
  if (connectionFailure) return { code: 255, stderr: connectionFailure }
  if (command.startsWith('uname -s')) return { stdout: 'Linux\nx86_64\nglibc 2.37\n' }
  if (command === 'printf %s "$HOME"') return { stdout: '/home/tester' }
  if (command.startsWith('find ') && removalFails) return { code: 1, stderr: 'permission denied' }
  if (removedTag(command)) return { stdout: `${removedTag(command)}\n` }
  if (command.includes('CATE_PULL_OK')) return { code: 1, stderr: 'remote has no network' }
  if (command.includes('CATE_EXTRACT_OK')) return { stdout: 'CATE_EXTRACT_OK\n' }
  if (command.includes('/.ok')) return { stdout: installed ? '3.0.0\n' : '' }
  return { code: 0 }
}

const fakeSpawn = ((binary: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
  const child = new FakeChild()
  calls.push({ binary, args, options, child })
  const failure = spawnFailure
  spawnFailure = null
  queueMicrotask(() => {
    if (failure) {
      child.emit('error', failure)
      return
    }
    child.emit('spawn')
    const result = commandResult(binary, args)
    if (result.hold) return
    if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout))
    if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr))
    child.emit('close', result.code ?? 0)
  })
  return child as unknown as ChildProcessWithoutNullStreams
}) as unknown as typeof nodeSpawn

function makeTransport(overrides: Partial<ConstructorParameters<typeof SshTransport>[0]> = {}): SshTransport {
  const transport = new SshTransport({
    host: 'corp-bastion',
    user: '',
    root: "/srv/O'Reilly project",
    id: 'runtime-ssh',
    keyPath: '/home/alice/.ssh/id_ecdsa',
    passphrase: 'correct horse battery staple',
    useAgent: true,
    env: { PATH: '/usr/bin:/bin', SSH_AUTH_SOCK: '/tmp/resolved-agent.sock' },
    idleSuspend: true,
    spawn: fakeSpawn,
    ...overrides,
  })
  transports.push(transport)
  return transport
}

beforeEach(() => {
  calls = []
  transports = []
  installed = true
  connectionFailure = ''
  spawnFailure = null
  removalFails = false
})

afterEach(async () => {
  await Promise.all(transports.map((transport) => transport.dispose()))
})

describe('SshTransport system OpenSSH connection', () => {
  it('preserves the Host alias and delegates certificates, agents, and proxy config to OpenSSH', async () => {
    const transport = makeTransport()

    await expect(transport.isInstalled('3.0.0')).resolves.toBe(true)

    const probe = calls[0]
    expect(probe.binary).toBe('ssh')
    expect(probe.args).toStrictEqual(expect.arrayContaining([
      '-T',
      '-i', '/home/alice/.ssh/id_ecdsa',
      'corp-bastion',
      'uname -s; uname -m; (ldd --version 2>&1 | head -n1) || true',
    ]))
    expect(probe.args.join(' ')).not.toContain('id_ecdsa-cert.pub')
    expect(probe.args).not.toContain('server.example')
    expect(probe.options.env?.SSH_AUTH_SOCK).toBe('/tmp/resolved-agent.sock')

    // The passphrase is provided through a mode-0600 Node preload, never argv.
    expect(probe.args).toStrictEqual(expect.arrayContaining([
      '-o', 'PreferredAuthentications=publickey',
      '-o', `SendEnv=-${SSH_ENV_PATTERN}`,
    ]))
    expect(probe.args.join(' ')).not.toContain('correct horse')
    expect(probe.options.env?.[ENV_NAMES.SSH_PASSPHRASE]).toBe('correct horse battery staple')
    const askpass = probe.options.env?.SSH_ASKPASS
    expect(askpass).toBe(process.execPath)
    if (!askpass) throw new Error('test setup did not provide SSH_ASKPASS')
    const helper = probe.options.env?.[ENV_NAMES.SSH_ASKPASS_SCRIPT]
    expect(helper).toBeTruthy()
    // Windows reports ACL-backed files as 0666; POSIX platforms expose the
    // restrictive mode that protects the helper itself.
    if (process.platform !== 'win32') expect((await stat(helper!)).mode & 0o777).toBe(0o600)
    await expect(readFile(helper!, 'utf8')).resolves.not.toContain('correct horse')
    expect(execFileSync(
      askpass,
      ['Enter passphrase for key'],
      { env: probe.options.env, encoding: 'utf8' },
    )).toBe('correct horse battery staple')
  })

  it('honors an explicit user and port without disabling configured identities', async () => {
    const transport = makeTransport({ user: 'alice', port: 2222, passphrase: undefined })
    await transport.isInstalled('3.0.0')

    expect(calls[0].args).toStrictEqual(expect.arrayContaining([
      '-p', '2222', 'alice@corp-bastion',
    ]))
    expect(calls[0].args).not.toContain('IdentitiesOnly=yes')
  })

  it('T-U-23.1.07 a reconnect attempt can never stop at a prompt (INV-11): batch mode without a passphrase; with one, only the askpass helper answers, for public keys', async () => {
    // Every ssh call of an attempt carries the same connection options.
    await makeTransport({ passphrase: undefined }).isInstalled('3.0.0')
    expect(calls[0].args).toStrictEqual(expect.arrayContaining(['-o', 'BatchMode=yes', '-T']))
    expect(calls[0].options.env?.SSH_ASKPASS_REQUIRE).toBeUndefined()
    calls = []
    await makeTransport().isInstalled('3.0.0')
    expect(calls[0].args).toStrictEqual(expect.arrayContaining(['-o', 'PreferredAuthentications=publickey', '-T']))
    // Forced: OpenSSH asks the helper, never a terminal; host passwords and
    // keyboard-interactive are never tried.
    expect(calls[0].options.env?.SSH_ASKPASS_REQUIRE).toBe('force')
    expect(calls[0].args.join(' ')).not.toMatch(/keyboard-interactive|PasswordAuthentication=yes/)
  })

  it('fully disables agent authentication when requested', async () => {
    const transport = makeTransport({ useAgent: false, passphrase: undefined })
    await transport.isInstalled('3.0.0')

    expect(calls[0].args).toStrictEqual(expect.arrayContaining(['-o', 'IdentityAgent=none']))
    expect(calls[0].options.env?.SSH_AUTH_SOCK).toBeUndefined()
  })

  it('surfaces actionable OpenSSH authentication failures', async () => {
    connectionFailure = 'alice@corp: Permission denied (publickey,keyboard-interactive).'
    const transport = makeTransport()

    await expect(transport.isInstalled('3.0.0')).rejects.toThrow(
      'SSH authentication failed for "corp-bastion"',
    )
  })

  it('reports the failure as a keyed message with OpenSSH\'s output as its detail', async () => {
    connectionFailure = 'alice@corp: Permission denied (publickey,keyboard-interactive).'
    const error = await makeTransport().isInstalled('3.0.0').then(() => null, (e: unknown) => e)

    expect(refOf(error)).toStrictEqual({
      key: 'workspace:runtime.errors.ssh.authFailed',
      params: { target: 'corp-bastion', detail: 'alice@corp: Permission denied (publickey,keyboard-interactive).' },
    })
    expect((error as { code?: string }).code).toBe('ssh-auth-failed')
    expect((error as Error).message).toBe(
      'SSH authentication failed for "corp-bastion". OpenSSH reported: alice@corp: Permission denied (publickey,keyboard-interactive).',
    )
    expect(messageText(refOf(error)!)).toBe((error as Error).message)
  })

  it('states that OpenSSH proxy configuration was applied on routing failures', async () => {
    connectionFailure = 'ssh: Could not resolve hostname internal.corp: nodename nor servname provided'
    const transport = makeTransport()

    await expect(transport.isInstalled('3.0.0')).rejects.toThrow(
      'OpenSSH configuration, including ProxyCommand, was applied',
    )
  })

  it('reports a missing system OpenSSH client explicitly', async () => {
    spawnFailure = Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' })
    const transport = makeTransport()

    await expect(transport.isInstalled('3.0.0')).rejects.toThrow(
      'The system OpenSSH ssh client was not found',
    )
  })

  it('uses the same alias and identity for the OpenSSH upload fallback', async () => {
    installed = false
    const transport = makeTransport({ passphrase: undefined })
    await transport.bootstrap('3.0.0')

    const upload = calls.find((call) => call.binary === 'scp')
    expect(upload?.args).toStrictEqual(expect.arrayContaining([
      '-i', '/home/alice/.ssh/id_ecdsa',
      '/tmp/cate-runtime.tgz',
      `corp-bastion:/home/tester/${TEST_HOME_DIR}/runtime/3.0.0/linux-x64/pkg.tgz`,
    ]))
  })
})

describe('SshTransport runtime channel', () => {
  it('quotes launch arguments and buffers frames, diagnostics, and early close events', async () => {
    const transport = makeTransport({ passphrase: undefined })
    await transport.isInstalled('3.0.0')
    const channel = await transport.launch()
    const launch = calls.at(-1)!

    expect(launch.binary).toBe('ssh')
    expect(launch.args.at(-2)).toBe('corp-bastion')
    expect(launch.args.at(-1)).toBe(
      `'/home/tester/${TEST_HOME_DIR}/runtime/3.0.0/linux-x64/runtime/bin/node' ` +
      `'/home/tester/${TEST_HOME_DIR}/runtime/3.0.0/linux-x64/runtime.cjs' ` +
      "--root '/srv/O'\\''Reilly project' --id 'runtime-ssh' " +
      "--idle-suspend",
    )

    launch.child.stdout.emit('data', Buffer.from('response\n'))
    launch.child.stderr.emit('data', Buffer.from('diagnostic'))
    launch.child.emit('close', 9)

    const data = vi.fn()
    const stderr = vi.fn()
    const close = vi.fn()
    channel.onData(data)
    channel.onStderr?.(stderr)
    channel.onClose(close)
    await new Promise<void>((resolve) => queueMicrotask(() => resolve()))
    expect(data.mock.calls[0][0].toString()).toBe('response\n')
    expect(stderr.mock.calls[0][0].toString()).toBe('diagnostic')
    expect(close).toHaveBeenCalledWith({ code: 9 })

    channel.write('{"id":1}\n')
    expect(launch.child.stdin.write).toHaveBeenCalledWith('{"id":1}\n')
    channel.kill()
    expect(launch.child.kill).toHaveBeenCalledTimes(1)
  })

  // Requirement (draft): REQ-005: When a write to a server fails because its ssh process has exited, the connection shall report that it closed, so that reconnecting starts.
  it('T-U-23.1.50 reports a write to an ssh process that already exited as a disconnect, not an uncaught error', async () => {
    const transport = makeTransport({ passphrase: undefined })
    await transport.isInstalled('3.0.0')
    const channel = await transport.launch()
    const { child } = calls.at(-1)!
    const close = vi.fn<(info: { code: number | null }) => void>()
    channel.onClose(close)
    // Node reports the broken pipe as an 'error' event on stdin, before the child's 'close'.
    // An 'error' event nobody listens for is thrown, which ends the app.
    const brokenPipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })

    channel.write('{"id":1}\n')
    expect(() => child.stdin.emit('error', brokenPipe)).not.toThrow()
    child.emit('close', 255)

    expect(close).toHaveBeenCalledExactlyOnceWith({ code: 255 })
  })

  it('rejects launch when the ssh executable cannot start', async () => {
    const transport = makeTransport({ passphrase: undefined })
    await transport.isInstalled('3.0.0')
    spawnFailure = Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' })

    await expect(transport.launch()).rejects.toThrow('system OpenSSH ssh client was not found')
  })
})

describe('T-U-20.1.08 remote runtime folder from the brand registry', () => {
  afterEach(() => { vi.doUnmock('../../../shared/brand'); vi.resetModules() })
  async function swappedTransport(homeDirName: string = SWAPPED_PINNED.homeDirName): Promise<SshTransport> {
    vi.resetModules()
    vi.doMock('../../../shared/brand', () => ({ ...swappedBrandModule(), BRAND: { ...SWAPPED_BRAND, pinned: { ...SWAPPED_PINNED, homeDirName } } }))
    const { SshTransport: Swapped } = await import('./sshTransport')
    const transport = new Swapped({ host: 'corp-bastion', user: '', root: '/srv/repo', id: 'runtime-ssh', useAgent: true, env: { PATH: '/usr/bin:/bin' }, spawn: fakeSpawn })
    transports.push(transport)
    return transport
  }
  const commands = () => calls.filter(call => call.binary === 'ssh').map(call => call.args.at(-1) ?? '')
  it('T-U-20.1.08 check, install and uninstall use <remote home>/<home folder>/runtime, quoted', async () => {
    installed = false
    const transport = await swappedTransport()
    await expect(transport.isInstalled('3.0.0')).resolves.toBe(false)
    await transport.bootstrap('3.0.0', true)
    await transport.uninstall()
    const dir = `/home/tester/${SWAPPED_PINNED.homeDirName}/runtime`
    expect(commands().some(command => command.includes(`'${dir}/3.0.0/linux-x64'`))).toBe(true)
    expect(calls.find(call => call.binary === 'scp')?.args.at(-1)).toBe(`corp-bastion:${dir}/3.0.0/linux-x64/pkg.tgz`)
    // Remove (phase 23 REQ-007) deletes set-up copies under the home folder,
    // never the whole runtime folder.
    const removal = commands().find(command => command.includes('_REMOVED'))!
    expect(removal).toContain(SWAPPED_PINNED.homeDirName)
    expect(commands()).not.toContain(`rm -rf '${dir}'`)
    expect(commands().join('\n')).not.toContain('/.cooperate/')
  })

  it('T-U-20.1.08 a home folder name with a space stays one shell argument', async () => {
    const transport = await swappedTransport('.zz home')
    await transport.uninstall()
    const removal = commands().find(command => command.includes('_REMOVED'))!
    const { mkdtempSync, mkdirSync, existsSync, rmSync } = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const home = mkdtempSync(path.join(os.tmpdir(), 'ssh home '))
    try {
      const runtime = path.join(home, '.zz home', 'runtime', '3.0.0')
      mkdirSync(path.join(runtime, 'linux-x64'), { recursive: true })
      execFileSync('sh', ['-c', removal], { env: { ...process.env, HOME: home } })
      expect(existsSync(path.join(runtime, 'linux-x64'))).toBe(false)
      expect(existsSync(path.join(home, '.zz home'))).toBe(true)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})

// Phase 20 (CoOperate Rename), REQ-025. Test Plan: cooperate-rename
describe('T-U-20.1.52 old runtime versions on the host', () => {
  const commands = () => calls.filter(call => call.binary === 'ssh').map(call => call.args.at(-1) ?? '')
  const root = `/home/tester/${BRAND.pinned.homeDirName}/runtime`

  it('T-U-20.1.52 after a successful install the other version folders are removed', async () => {
    installed = false
    await makeTransport().bootstrap('3.0.0')
    const removal = commands().find(command => command.startsWith('find '))
    // Phase 23 REQ-008 AC5: only other releases' set-up copies, never own copies.
    expect(removal).toContain(`find '${root}' -mindepth 2 -maxdepth 2 -type d`)
    expect(removal).toContain(`! -path '${root}/3.0.0/*'`)
    // It runs after the install, not before.
    expect(commands().indexOf(removal!)).toBeGreaterThan(commands().findIndex(command => command.includes('CATE_EXTRACT_OK')))
  })

  it('T-U-20.1.52 a failed removal does not fail the install', async () => {
    installed = false
    removalFails = true
    await expect(makeTransport().bootstrap('3.0.0')).resolves.toBeUndefined()
  })

  it('T-U-20.1.52 the command, run by a real shell, keeps only this version and nothing outside the root', async () => {
    const { buildRemoveOtherVersionsCommand } = await import('./transport')
    const { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync, existsSync } = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const base = mkdtempSync(path.join(os.tmpdir(), 'remote versions '))
    try {
      const runtimeRoot = path.join(base, '.home dir', 'runtime')
      for (const version of ['1.0.0', '2.0.0', '3.0.0']) mkdirSync(path.join(runtimeRoot, version, 'linux-x64'), { recursive: true })
      // The server's own copy of another release stays (phase 23 REQ-008 AC5).
      mkdirSync(path.join(runtimeRoot, '2.0.0', 'linux-x64-0123456789abcdef'), { recursive: true })
      writeFileSync(path.join(runtimeRoot, 'notes.txt'), 'x')
      mkdirSync(path.join(base, 'sibling'))
      execFileSync('sh', ['-c', buildRemoveOtherVersionsCommand(path.join(runtimeRoot, '3.0.0', 'linux-x64'), '3.0.0')])
      expect(readdirSync(runtimeRoot).sort()).toStrictEqual(['2.0.0', '3.0.0', 'notes.txt'])
      expect(readdirSync(path.join(runtimeRoot, '2.0.0'))).toStrictEqual(['linux-x64-0123456789abcdef'])
      expect(existsSync(path.join(base, 'sibling'))).toBe(true)
    } finally { rmSync(base, { recursive: true, force: true }) }
  })
})

/** The tag a removal script prints when it ran to the end (it carries the brand's env prefix). */
function removedTag(script: string): string | null {
  return /echo ([A-Z0-9]+_REMOVED)\b/.exec(script)?.[1] ?? null
}

// Remote Works Like Local §7.3 (REQ-011 AC1, AC4): every channel to a server uses one shared
// SSH connection. The real sharing is proven over a real sshd (serverSession.itest.ts,
// T-I-23.4.06); here, where its control sockets go and what a channel asks OpenSSH for.
describe('the shared connection (Remote Works Like Local §7.3)', () => {
  it('its control sockets go in the data folder when the path fits, else a short folder in the temporary folder, and nowhere on Windows', async () => {
    const { sshControlDir } = await import('./sshTransport')
    expect(sshControlDir('/Users/sam/Library/Application Support/CoOperate', { platform: 'darwin' })).toBe('/Users/sam/Library/Application Support/CoOperate/ssh')
    const long = `/var/folders/ab/${'x'.repeat(60)}/userData`
    const fallback = sshControlDir(long, { platform: 'linux', tmpdir: '/tmp' })!
    expect(fallback).toMatch(new RegExp(`^/tmp/${BRAND.pinned.cliCommand}-ssh-[0-9a-f]{10}$`))
    // The same data folder always gets the same folder.
    expect(sshControlDir(long, { platform: 'linux', tmpdir: '/tmp' })).toBe(fallback)
    expect(sshControlDir('/home/sam/.config/x', { platform: 'win32' })).toBeNull()
  })

  it('a channel asks for the server\'s control socket and never starts one itself; the same server is the same socket, another server another', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const controlDir = join(await mkdtemp(join(tmpdir(), 'ssh-shared-')), 'Application Support')
    try {
      const socketOf = (args: string[]) => args.find(arg => arg.startsWith('ControlPath='))
      // The fake check answers 0: the shared connection is up, so the channel only uses it.
      await makeTransport({ host: 'home-mac.local', user: 'sam', root: '/home/sam/a', controlDir, passphrase: undefined }).open('true')
      expect(calls.map(call => call.args.slice(0, 2))).toStrictEqual([['-O', 'check'], ['-T', '-o']])
      const channel = calls[1]!.args
      expect(socketOf(channel)).toMatch(new RegExp(`^ControlPath="${controlDir}/cm-[0-9a-f]{12}"$`))
      expect(socketOf(calls[0]!.args)).toBe(socketOf(channel))
      expect(channel).toContain('ControlMaster=no')
      expect(channel).not.toContain('-M')
      await makeTransport({ host: 'home-mac.local', user: 'sam', root: '/home/sam/b', controlDir, passphrase: undefined }).open('true')
      expect(socketOf(calls[3]!.args)).toBe(socketOf(channel))
      await makeTransport({ host: 'studio.local', user: 'sam', root: '/home/sam/c', controlDir, passphrase: undefined }).open('true')
      expect(socketOf(calls[5]!.args)).not.toBe(socketOf(channel))
    } finally {
      await rm(join(controlDir, '..'), { recursive: true, force: true })
    }
  })
})

// Remote Works Like Local Test Plan §4.3.6 (T-U-23.4.20 to .23's area; Gaps GAP-004):
// remote-works-like-local
describe('this computer\'s key alone signs in (Remote Works Like Local REQ-017 AC4, AC6; GAP-004)', () => {
  const OURS = 'SHA256:oursAAAAbbbbCCCCddddEEEEffffGGGGhhhhIIIIjjj'
  const THEIRS = 'SHA256:theirsAAAAbbbbCCCCddddEEEEffffGGGGhhhhIIII'
  const ours = '/Users/sam/Library/Application Support/CoOperate/ssh/cooperate_ed25519'

  it('reads which key the server took from OpenSSH\'s -v output: ours, the person\'s after ours was refused, or after our signature failed', () => {
    const accepted = [
      'OpenSSH_10.5p1, LibreSSL 3.3.6',
      `debug1: Will attempt key: ${ours} ED25519 ${OURS} explicit`,
      `debug1: Offering public key: ${ours} ED25519 ${OURS} explicit`,
      `debug1: Server accepts key: ${ours} ED25519 ${OURS} explicit`,
      'Authenticated to 127.0.0.1 ([127.0.0.1]:2222) using "publickey".',
    ].join('\n')
    expect(signedInWithKey(accepted, OURS)).toBe(true)
    const theirsAfterRefusal = [
      `debug1: Offering public key: ${ours} ED25519 ${OURS} explicit`,
      'debug1: Authentications that can continue: publickey',
      `debug1: Offering public key: /Users/sam/.ssh/id_ed25519 ED25519 ${THEIRS}`,
      `debug1: Server accepts key: /Users/sam/.ssh/id_ed25519 ED25519 ${THEIRS}`,
      'Authenticated to 127.0.0.1 ([127.0.0.1]:2222) using "publickey".',
    ].join('\n')
    expect(signedInWithKey(theirsAfterRefusal, OURS)).toBe(false)
    const theirsAfterOursFailedToSign = [
      `debug1: Server accepts key: ${ours} ED25519 ${OURS} explicit`,
      'debug1: Trying private key: /Users/sam/.ssh/id_rsa',
      'Authenticated to 127.0.0.1 ([127.0.0.1]:2222) using "publickey".',
    ].join('\n')
    expect(signedInWithKey(theirsAfterOursFailedToSign, OURS)).toBe(false)
    // An older OpenSSH names the key on the line before.
    const older = [`debug1: Offering public key: ED25519 ${OURS} ${ours}`, 'debug1: Server accepts key: pkalg ssh-ed25519 blen 51', 'debug1: Authentication succeeded (publickey).'].join('\n')
    expect(signedInWithKey(older, OURS)).toBe(true)
    expect(signedInWithKey('', OURS)).toBe(false)
  })

  it('a failure is told from OpenSSH\'s own lines, not its -v debug lines', () => {
    expect(withoutDebugLines('OpenSSH_10.5p1, LibreSSL 3.3.6\ndebug1: Connecting to x\nsam@x: Permission denied (publickey).')).toBe('sam@x: Permission denied (publickey).')
  })

  it('with onlyThisKey: IdentitiesOnly, and the first connection checks the key the server took; one of the person\'s own is refused', async () => {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'only-this-key-'))
    try {
      const keyPath = join(dir, 'cooperate_ed25519')
      const blob = 'AAAAC3NzaC1lZDI1NTE5AAAAIGZha2UtY29tcHV0ZXIta2V5LWZvci1hLXRlc3QtMTIz'
      await writeFile(`${keyPath}.pub`, `ssh-ed25519 ${blob} cooperate\n`)
      const { createHash } = await import('node:crypto')
      const fingerprint = `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`
      connectionFailure = ''
      const check = (args: string[]) => args[0] === '-v'
      let tookKey = `debug1: Server accepts key: ${keyPath} ED25519 ${fingerprint} explicit\nAuthenticated to corp-bastion using "publickey".`
      const spawnWith = ((binary: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
        if (!check(args)) return fakeSpawn(binary, args, options)
        const child = new FakeChild()
        calls.push({ binary, args, options, child })
        queueMicrotask(() => { child.emit('spawn'); child.stderr.emit('data', Buffer.from(tookKey)); child.emit('close', 0) })
        return child as unknown as ChildProcessWithoutNullStreams
      }) as unknown as typeof nodeSpawn
      const transport = makeTransport({ keyPath, useAgent: false, onlyThisKey: true, spawn: spawnWith })
      expect((await transport.exec('printf ok')).code).toBe(0)
      expect(calls[0].args).toStrictEqual(expect.arrayContaining(['-v', '-o', 'IdentitiesOnly=yes', '-o', 'ControlPath=none', '-i', keyPath]))
      expect(calls[1].args).toStrictEqual(expect.arrayContaining(['-o', 'IdentitiesOnly=yes']))
      // Checked once per transport.
      await transport.exec('true')
      expect(calls.filter(call => check(call.args))).toHaveLength(1)
      // The person's own key took it: refused as a removed key is (sign-in refused).
      tookKey = `debug1: Server accepts key: /Users/sam/.ssh/id_ed25519 ED25519 ${'SHA256:someoneElse'}\nAuthenticated to corp-bastion using "publickey".`
      const other = makeTransport({ keyPath, useAgent: false, onlyThisKey: true, spawn: spawnWith })
      await expect(other.exec('true')).rejects.toMatchObject({ code: 'ssh-auth-failed' })
      // Without onlyThisKey nothing is checked and IdentitiesOnly stays off.
      calls = []
      await makeTransport({ keyPath, spawn: spawnWith }).exec('true')
      expect(calls.some(call => check(call.args))).toBe(false)
      expect(calls[0].args).not.toContain('IdentitiesOnly=yes')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// Remote Works Like Local Test Plan §4.3.2, §4.3.3:
// remote-works-like-local
describe('the server\'s identity, checked strictly (Remote Works Like Local REQ-013 AC6)', () => {
  const option = (args: string[], name: string) => args.filter((arg, index) => args[index - 1] === '-o' && arg.startsWith(`${name}=`))

  it('T-U-23.4.17 every run checks strictly against CoOperate\'s known hosts and the person\'s, each file quoted; accept-new is gone', async () => {
    const files = ['/Users/sam/Library/Application Support/CoOperate/ssh/known_hosts', '/Users/sam/.ssh/known_hosts']
    await makeTransport({ knownHosts: { files }, passphrase: undefined, controlDir: '/tmp/cm' }).isInstalled('3.0.0')
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls.filter(call => !call.args.includes('-O'))) {
      expect(option(call.args, 'StrictHostKeyChecking')).toStrictEqual(['StrictHostKeyChecking=yes'])
      expect(option(call.args, 'UserKnownHostsFile')).toStrictEqual([`UserKnownHostsFile="${files[0]}" "${files[1]}"`])
      expect(call.args.join(' ')).not.toContain('accept-new')
    }
  })

  it('escapes quotes and backslashes in OpenSSH file names', async () => {
    const files = [String.raw`/tmp/a "quoted" folder/b\c`]
    await makeTransport({ knownHosts: { files }, passphrase: undefined }).isInstalled('3.0.0')
    expect(calls[0]!.args).toContain(String.raw`UserKnownHostsFile="/tmp/a \"quoted\" folder/b\\c"`)
  })

  it('T-U-23.4.17 with no files named, OpenSSH\'s own files apply, still strictly', async () => {
    await makeTransport({ passphrase: undefined }).isInstalled('3.0.0')
    expect(option(calls[0]!.args, 'StrictHostKeyChecking')).toStrictEqual(['StrictHostKeyChecking=yes'])
    expect(option(calls[0]!.args, 'UserKnownHostsFile')).toStrictEqual([])
  })

  it('T-U-23.4.17 no connection adds a server\'s key by itself: there is no first-contact switch left', async () => {
    // A known-hosts option of any shape (an old caller passing a first-contact flag) still checks strictly.
    await makeTransport({ knownHosts: { files: ['/data/ssh/known_hosts'], ...{ firstContact: true } } as never, passphrase: undefined }).isInstalled('3.0.0')
    expect(option(calls[0]!.args, 'StrictHostKeyChecking')).toStrictEqual(['StrictHostKeyChecking=yes'])
    expect(calls[0]!.args.join(' ')).not.toContain('accept-new')
  })
})

describe('"not accepting connections" told apart (Remote Works Like Local REQ-014)', () => {
  const codeOf = (stderr: string) => (classifySshFailure('ssh', 'sam@home-mac.local', stderr) as { code?: string }).code
  // What OpenSSH 10 prints, captured against a closed port, a port that isn't SSH, and the stand-in server.
  const REFUSED = 'ssh: connect to host home-mac.local port 22: Connection refused'
  const NOT_SSH_CLOSED = 'Connection closed by 192.168.1.20 port 22'
  const NOT_SSH_RESET = 'kex_exchange_identification: read: Connection reset by peer\r\nConnection reset by 192.168.1.20 port 22'
  const NOT_SSH_BANNER = 'banner exchange: Connection to 192.168.1.20 port 22: invalid format'

  it('T-U-23.4.18 a refused connection, or a port open that isn\'t SSH, is "not accepting connections", in today\'s words', () => {
    for (const stderr of [REFUSED, NOT_SSH_CLOSED, NOT_SSH_RESET, NOT_SSH_BANNER]) {
      const error = classifySshFailure('ssh', 'sam@home-mac.local', stderr)
      expect((error as { code?: string }).code, stderr).toBe('ssh-not-accepting')
      expect(refOf(error)?.key).toBe('workspace:runtime.errors.ssh.failed')
    }
  })

  it('T-U-23.4.18 an address that doesn\'t resolve, nothing answering, and a refused sign-in keep their own kinds', () => {
    expect(codeOf('ssh: Could not resolve hostname home-mac.local: nodename nor servname provided, or not known')).toBe('ssh-unresolved')
    expect(codeOf('ssh: connect to host home-mac.local port 22: Operation timed out')).toBe('ssh-no-answer')
    expect(codeOf('ssh: connect to host 192.168.1.20 port 22: No route to host')).toBe('ssh-no-answer')
    // Timed out during the banner: nothing answered, not "not accepting".
    expect(codeOf('Connection timed out during banner exchange')).toBe('ssh-no-answer')
    expect(codeOf('sam@home-mac.local: Permission denied (publickey,password).')).toBe('ssh-auth-failed')
  })

  it('T-U-23.4.18 the server\'s identity unknown and changed are two kinds (strict checking)', () => {
    expect(codeOf('No ED25519 host key is known for home-mac.local and you have requested strict checking.\nHost key verification failed.')).toBe('ssh-host-unknown')
    expect(codeOf('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key for home-mac.local has changed and you have requested strict checking.\nHost key verification failed.')).toBe('ssh-host-key')
  })

  // PV: the instruction is the server's system's when known, both systems' when not.
  for (const system of ['darwin', 'linux'] as const) {
    it(`T-U-23.4.18 PV ${system}: a server known to be ${system} gets that one instruction`, () => {
      expect(notAcceptingInstructions(system)).toStrictEqual([system])
    })
  }
  it('T-U-23.4.18 PV a server whose system isn\'t known gets both the Mac and the Linux instruction', () => {
    expect(notAcceptingInstructions(undefined)).toStrictEqual(['darwin', 'linux'])
  })
})

// Remote Works Like Local Spec §7.3, REQ-019 AC2 (Gaps GAP-008):
// Remote Works Like Local Gaps
describe('the shared connection ends with its last workspace (GAP-008)', () => {
  const ending = () => calls.filter(call => call.args[0] === '-O' && call.args[1] === 'exit')

  async function withControlDir(run: (controlDir: string) => Promise<void>): Promise<void> {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'ssh-shared-'))
    try { await run(join(dir, 'ssh')) } finally { await rm(dir, { recursive: true, force: true }) }
  }

  it('the last transport on a shared connection to close ends it (at once on quit); one still open keeps it', async () => {
    await endIdleSharedConnections()
    calls = []
    await withControlDir(async controlDir => {
      const first = makeTransport({ host: 'home-mac.local', user: 'sam', root: '/home/sam/a', controlDir, passphrase: undefined })
      const second = makeTransport({ host: 'home-mac.local', user: 'sam', root: '/home/sam/b', controlDir, passphrase: undefined })
      await first.exec('true')
      await second.exec('true')
      await first.dispose()
      await endIdleSharedConnections()
      expect(ending()).toHaveLength(0)
      await second.dispose()
      await endIdleSharedConnections()
      expect(ending()).toHaveLength(1)
      expect(ending()[0]!.args).toStrictEqual(expect.arrayContaining([expect.stringMatching(/^ControlPath=".*cm-[0-9a-f]{12}"$/)]))
      // A transport that never used it ends nothing.
      await makeTransport({ host: 'home-mac.local', user: 'sam', controlDir, passphrase: undefined }).dispose()
      await endIdleSharedConnections()
      expect(ending()).toHaveLength(1)
    })
  })

  it('a sign-in refused or an identity changed ends the shared connection', async () => {
    await endIdleSharedConnections()
    calls = []
    await withControlDir(async controlDir => {
      let failure = ''
      const spawnWith = ((binary: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
        if (args.at(-1) !== 'true' || !failure) return fakeSpawn(binary, args, options)
        const child = new FakeChild()
        calls.push({ binary, args, options, child })
        queueMicrotask(() => { child.emit('spawn'); child.stderr.emit('data', Buffer.from(failure)); child.emit('close', 255) })
        return child as unknown as ChildProcessWithoutNullStreams
      }) as unknown as typeof nodeSpawn
      const transport = makeTransport({ host: 'home-mac.local', user: 'sam', controlDir, passphrase: undefined, spawn: spawnWith })
      await transport.exec('true')
      failure = 'sam@home-mac.local: Permission denied (publickey).'
      await expect(transport.exec('true')).rejects.toMatchObject({ code: 'ssh-auth-failed' })
      await vi.waitFor(() => expect(ending()).toHaveLength(1))
      failure = 'Connection timed out during banner exchange'
      await expect(transport.exec('true')).rejects.toThrow()
      expect(transport.failure('@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @')).toMatchObject({ code: 'ssh-host-key' })
      await vi.waitFor(() => expect(ending()).toHaveLength(2))
    })
  })
})
