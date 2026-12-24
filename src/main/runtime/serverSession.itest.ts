// =============================================================================
// One sign-in per server, over one SSH connection (Remote Works Like Local REQ-011 AC1, AC4;
// Spec §7.3). Test Plan T-I-23.4.06 (sshd):
// remote-works-like-local §4.2.4
//
// A throwaway sshd on loopback with its own host key and an authorized key of its own (no real
// ~/.ssh, INV-08: the client reads only the test's config, key and known-hosts file), in front of
// a real join server and its real back end. Two folders are joined and the server's list and
// folders are asked, each through the real SshTransport with the same control path: the sshd
// accepts one sign-in, and nothing is asked (BatchMode: a question would fail the connection).
// Without a control path each channel signs in on its own (the contrast that shows the count
// sees sign-ins). Closing the last transport on the connection ends it (GAP-008), and at the
// server's session limit OpenSSH opens the channel on a connection of its own (GAP-009). Opt in with CATE_LOCAL_SSH_E2E=1 (`npm run test:ssh:loopback`); macOS and Linux.
// =============================================================================

import { execFileSync, spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { afterAll, beforeAll, describe, expect, vi, it } from 'vitest'
import { build } from 'esbuild'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./runtimeArtifacts', () => ({
  ensureLocalTarball: async () => '',
  isRuntimeDevMode: () => false,
  isRuntimeTarget: () => true,
  localTarballIfPresent: () => null,
  releaseUrl: () => 'http://127.0.0.1:1/no-download',
  tarballHash: async () => 'loopback',
  localRuntimeBundlePath: () => null,
  RUNTIME_TARGETS: ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'],
  canSupplyServerProgram: () => true,
  shippedRuntimeTarget: () => `${process.platform}-${process.arch}`,
}))

import { endIdleSharedConnections, SHARED_CONNECTION_LINGER_MS, SshTransport, sshControlDir } from './transports/sshTransport'
import { RuntimeManager } from './runtimeManager'
import { LocalSubprocessTransport } from './transports/localTransport'
import { RuntimeRpcClient } from './rpcClient'
import { RemoteRuntime } from './RemoteRuntime'
import { createJoinServer, type JoinServer } from '../serve/joinServer'
import { ensureServerId } from '../serve/serverIdentity'
import { serveSocketPath } from '../serve/serveRoot'
import { joinOverChannel } from '../serve/joinClient'
import { openServerSession } from '../serve/serverSession'
import { createServerWorkspaces, EMPTY_SERVER_WORKSPACES, type ServerWorkspacesFile } from '../serve/serverWorkspaces'

const ENABLED = process.env.CATE_LOCAL_SSH_E2E === '1' && process.platform !== 'win32'

interface Fixture {
  root: string
  remoteHome: string
  clientConfig: string
  identity: string
  port: number
  user: string
  sshd: ChildProcess
  sshdLog: () => string
}

let fixture: Fixture | null = null
let buildDir = ''
let manager: RuntimeManager | null = null
let server: JoinServer | null = null
let serveRoot = ''
let folderA = ''
let folderB = ''
const transports: SshTransport[] = []

async function unusedPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve) })
  const address = probe.address()
  if (!address || typeof address === 'string') throw new Error('no loopback port')
  await new Promise<void>(resolve => probe.close(() => resolve()))
  return address.port
}

async function waitForSshd(port: number, child: ChildProcess, log: () => string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode != null) throw new Error(`loopback sshd exited during startup:\n${log()}`)
    const open = await new Promise<boolean>(resolve => {
      const socket = connect(port, '127.0.0.1')
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('error', () => resolve(false))
    })
    if (open) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`loopback sshd did not listen on port ${port}:\n${log()}`)
}

async function createFixture(): Promise<Fixture> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'server-session-')))
  const remoteHome = join(root, 'remote-home')
  await mkdir(remoteHome)
  const hostKey = join(root, 'host_ed25519')
  const identity = join(root, 'identity_ed25519')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey], { stdio: 'pipe' })
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'server-session-test', '-f', identity], { stdio: 'pipe' })
  const authorizedKeys = join(root, 'authorized_keys')
  await writeFile(authorizedKeys, await readFile(`${identity}.pub`, 'utf8'))
  const user = userInfo().username
  const port = await unusedPort()
  const serverConfig = join(root, 'sshd_config')
  await writeFile(serverConfig, [
    `Port ${port}`,
    'ListenAddress 127.0.0.1',
    `HostKey ${hostKey}`,
    `PidFile ${join(root, 'sshd.pid')}`,
    `AuthorizedKeysFile ${authorizedKeys}`,
    'AuthenticationMethods publickey',
    'PasswordAuthentication no',
    'KbdInteractiveAuthentication no',
    'UsePAM no',
    'StrictModes no',
    `AllowUsers ${user}`,
    'X11Forwarding no',
    'PrintMotd no',
    `SetEnv HOME=${remoteHome}`,
    'LogLevel VERBOSE',
    '',
  ].join('\n'))
  const clientConfig = join(root, 'ssh_config')
  await writeFile(clientConfig, [
    'Host *',
    `  UserKnownHostsFile ${join(root, 'known_hosts')}`,
    '  GlobalKnownHostsFile /dev/null',
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    '  LogLevel ERROR',
    '',
  ].join('\n'))
  await chmod(clientConfig, 0o600)
  // The transport checks the server's identity strictly (REQ-013 AC6): its key is known before.
  const hostPublic = (await readFile(`${hostKey}.pub`, 'utf8')).trim().split(/\s+/).slice(0, 2).join(' ')
  await writeFile(join(root, 'known_hosts'), `[127.0.0.1]:${port} ${hostPublic}\n`)
  const sshdPath = process.env.CATE_SSHD_PATH || (existsSync('/usr/sbin/sshd') ? '/usr/sbin/sshd' : 'sshd')
  execFileSync(sshdPath, ['-t', '-f', serverConfig], { stdio: 'pipe' })
  const sshd = nodeSpawn(sshdPath, ['-D', '-e', '-f', serverConfig], { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  sshd.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const sshdLog = () => stderr
  await waitForSshd(port, sshd, sshdLog)
  return { root, remoteHome, clientConfig, identity, port, user, sshd, sshdLog }
}

/** A second sshd on the fixture's host key, accounts and keys, with extra settings. */
async function startSshd(extra: string[]): Promise<{ port: number; signIns: () => number; stop: () => Promise<void> }> {
  const port = await unusedPort()
  const base = await readFile(join(fixture!.root, 'sshd_config'), 'utf8')
  const config = join(fixture!.root, `sshd_config_${port}`)
  await writeFile(config, base
    .replace(/^Port \d+$/m, `Port ${port}`)
    .replace(/^PidFile .*$/m, `PidFile ${join(fixture!.root, `sshd_${port}.pid`)}`) + extra.join('\n') + '\n')
  const knownHosts = join(fixture!.root, 'known_hosts')
  const line = (await readFile(knownHosts, 'utf8')).split('\n')[0]!.replace(/^\[127\.0\.0\.1\]:\d+/, `[127.0.0.1]:${port}`)
  await writeFile(knownHosts, `${await readFile(knownHosts, 'utf8')}${line}\n`)
  const sshdPath = process.env.CATE_SSHD_PATH || (existsSync('/usr/sbin/sshd') ? '/usr/sbin/sshd' : 'sshd')
  const sshd = nodeSpawn(sshdPath, ['-D', '-e', '-f', config], { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  sshd.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  await waitForSshd(port, sshd, () => stderr)
  return {
    port,
    signIns: () => (stderr.match(/Accepted publickey for /g) ?? []).length,
    stop: async () => {
      if (sshd.exitCode != null) return
      sshd.kill('SIGTERM')
      await Promise.race([once(sshd, 'close'), new Promise(resolve => setTimeout(resolve, 2_000))])
    },
  }
}

/** Every ssh the transport runs reads the test's own config only. */
const configSpawn = ((file: string, args: string[] = [], options: SpawnOptions = {}) =>
  nodeSpawn(file, ['-F', fixture!.clientConfig, ...args], options)) as unknown as typeof nodeSpawn

/** The transport the app builds for one folder of the server (runtime.ts sshShell). */
function transportFor(folder: string, id: string, controlDir: string | undefined, port = fixture!.port): SshTransport {
  const transport = new SshTransport({
    host: '127.0.0.1', user: fixture!.user, port, root: folder, id,
    keyPath: fixture!.identity, useAgent: false, env: process.env, spawn: configSpawn,
    ...(controlDir ? { controlDir } : {}),
  })
  transports.push(transport)
  return transport
}

/** Sign-ins the sshd accepted so far. */
const signIns = () => (fixture!.sshdLog().match(/Accepted publickey for /g) ?? []).length

async function joinFolder(transport: SshTransport, folder: string, runtimeId: string) {
  const channel = await transport.open(`sh ${join(serveRoot, 'bridge')}`)
  const joined = await joinOverChannel(channel, { folder, screen: { name: 'loopback laptop', kind: 'computer' }, runtimeId }, { timeoutMs: 20_000 })
  const rpc = new RuntimeRpcClient(line => joined.channel.write(line))
  joined.channel.onData(chunk => rpc.handleChunk(chunk))
  joined.channel.onClose(() => rpc.dispose())
  await rpc.ready
  return { joined, rpc, runtime: new RemoteRuntime(runtimeId, rpc) }
}

beforeAll(async () => {
  if (!ENABLED) return
  fixture = await createFixture()
  buildDir = await mkdtemp(join(process.cwd(), 'server-session-build-'))
  const bundle = join(buildDir, 'runtime.cjs')
  await build({
    entryPoints: [resolvePath(__dirname, '../../runtime/index.ts')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node20', outfile: bundle,
    external: ['fsevents', 'node-pty', '@parcel/watcher', 'electron', 'pdfjs-dist', 'file-type', 'tesseract.js'],
    logLevel: 'silent',
  })
  folderA = join(fixture.remoteHome, 'website-redesign')
  folderB = join(fixture.remoteHome, 'quarterly-report')
  await mkdir(folderA)
  await mkdir(folderB)
  await writeFile(join(folderA, 'plan.md'), '# plan\n')
  await writeFile(join(folderB, 'figures.csv'), 'a,b\n')
  serveRoot = join(fixture.root, 'serve')
  manager = new RuntimeManager()
  await manager.connect('local', new LocalSubprocessTransport({ nodePath: process.execPath, bundlePath: bundle, root: fixture.remoteHome, id: 'local' }))
  let listFile: ServerWorkspacesFile = structuredClone(EMPTY_SERVER_WORKSPACES)
  let clock = 1_000
  const list = createServerWorkspaces({
    store: { get: () => listFile, set: next => { listFile = structuredClone(next) } },
    openFolders: () => [], recentFolders: () => [], describe: async () => null, now: () => (clock += 1),
  })
  const serverId = ensureServerId(serveRoot)
  server = createJoinServer({
    root: serveRoot, serverId, release: '0.0.0-loopback',
    socketPath: serveSocketPath(serverId, { root: serveRoot }),
    backEnd: () => manager!.resolve('local'), backEndScope: 'local',
    backEndHello: () => manager!.backEndHello('local'),
    bridgeProgram: { node: process.execPath, program: bundle },
    ensureWorkspace: async folder => {
      await manager!.resolve('local').addAllowedRoot(folder, `server-ws:${folder}`)
      list.opened({ folder, name: folder.split('/').pop()! })
    },
    workspaceList: () => ({ list: () => list.list(), remove: folder => list.remove(folder), made: folder => list.opened({ folder, name: folder }) }),
  })
  await server.start()
}, 120_000)

afterAll(async () => {
  for (const transport of transports) await transport.dispose().catch(() => {})
  await server?.stop()
  await manager?.disposeAll()
  if (fixture) {
    if (fixture.sshd.exitCode == null) {
      fixture.sshd.kill('SIGTERM')
      await Promise.race([once(fixture.sshd, 'close'), new Promise(resolve => setTimeout(resolve, 2_000))])
    }
    await rm(fixture.root, { recursive: true, force: true })
  }
  if (buildDir) await rm(buildDir, { recursive: true, force: true })
}, 30_000)

describe.skipIf(!ENABLED)('one connection per server over the real sshd (Remote Works Like Local §7.3)', () => {
  it('T-I-23.4.06 one sign-in, then two folders joined and the list and folders asked: nothing is asked again, and one SSH connection carries them all', async ({ onTestFinished }) => {
    // Keep the path short enough that macOS won't fall back to a space-free socket directory.
    const profile = await mkdtemp('/tmp/session-')
    onTestFinished(() => rm(profile, { recursive: true, force: true }))
    const controlDir = sshControlDir(join(profile, 'Application Support'))
    expect(controlDir).toContain('Application Support')
    const before = signIns()

    const first = await joinFolder(transportFor(folderA, 'srv_website', controlDir!), folderA, 'srv_website')
    expect((await first.runtime.file.readDir(folderA)).map(node => node.name)).toStrictEqual(['plan.md'])
    const second = await joinFolder(transportFor(folderB, 'srv_reports', controlDir!), folderB, 'srv_reports')
    expect((await second.runtime.file.readDir(folderB)).map(node => node.name)).toStrictEqual(['figures.csv'])

    // The server's list and folders, with no folder joined (AC4).
    const sessionChannel = await transportFor(fixture!.remoteHome, 'srv_session', controlDir!).open(`sh ${join(serveRoot, 'bridge')}`)
    const session = await openServerSession(sessionChannel, { timeoutMs: 20_000 })
    expect((await session.workspaces()).map(entry => entry.folder).sort()).toStrictEqual([folderB, folderA].sort())
    expect((await session.folders(fixture!.remoteHome)).folders.map(folder => folder.name)).toStrictEqual(['quarterly-report', 'website-redesign'])

    // One sign-in for all three (AC1): the sshd accepted a single connection.
    expect(signIns() - before).toBe(1)

    session.close()
    first.rpc.dispose(); first.joined.channel.kill()
    second.rpc.dispose(); second.joined.channel.kill()
    // The shared connection is one control socket. Closing two of the three workspaces keeps it;
    // closing the last ends it, at once when CoOperate quits (GAP-008).
    const sockets = () => readdirSync(controlDir!).filter(name => name.startsWith('cm-'))
    expect(sockets()).toHaveLength(1)
    const [websiteShell, reportsShell, sessionShell] = transports.slice(-3)
    await websiteShell!.dispose()
    await reportsShell!.dispose()
    await endIdleSharedConnections()
    expect(sockets()).toHaveLength(1)
    await sessionShell!.dispose()
    await endIdleSharedConnections()
    await expect.poll(sockets, { timeout: 5_000 }).toHaveLength(0)
  }, 90_000)

  it('T-I-23.4.06 the last workspace of a server closed: its shared connection ends a moment later, with no channel left (GAP-008)', async () => {
    const controlDir = sshControlDir(join(fixture!.root, 'data-closing'))
    const sockets = () => existsSync(controlDir!) ? readdirSync(controlDir!).filter(name => name.startsWith('cm-')) : []
    const shell = transportFor(folderA, 'srv_closing', controlDir!)
    expect((await shell.exec('printf ok')).stdout).toBe('ok')
    expect(sockets()).toHaveLength(1)
    await shell.dispose()
    expect(sockets()).toHaveLength(1)
    await expect.poll(sockets, { timeout: SHARED_CONNECTION_LINGER_MS + 5_000 }).toHaveLength(0)
  }, 30_000)

  it('T-I-23.4.06 at the server\'s session limit (MaxSessions 2) a third channel opens on its own connection: all three work (GAP-009)', async () => {
    const limited = await startSshd(['MaxSessions 2'])
    try {
      const controlDir = sshControlDir(join(fixture!.root, 'data-limited'))
      const before = limited.signIns()
      const channels = []
      for (const id of ['srv_one', 'srv_two', 'srv_three']) {
        const transport = transportFor(folderA, id, controlDir!, limited.port)
        channels.push(await transport.open('cat'))
      }
      const echoes = await Promise.all(channels.map((channel, index) => new Promise<string>((resolve, reject) => {
        let text = ''
        channel.onData(chunk => { text += chunk.toString(); if (text.includes('\n')) resolve(text) })
        channel.onClose(info => reject(new Error(`channel ${index + 1} closed (${info.code})`)))
        channel.write(`channel ${index + 1}\n`)
      })))
      expect(echoes).toStrictEqual(['channel 1\n', 'channel 2\n', 'channel 3\n'])
      // The shared connection carried two; OpenSSH signed the third in on its own (no question:
      // the same key and strict host check).
      expect(limited.signIns() - before).toBe(2)
      for (const channel of channels) channel.kill()
    } finally {
      await limited.stop()
    }
  }, 60_000)

  it('T-I-23.4.06 without a control path (as on Windows) each channel signs in on its own', async () => {
    const before = signIns()
    const first = await joinFolder(transportFor(folderA, 'srv_website_solo', undefined), folderA, 'srv_website_solo')
    const second = await joinFolder(transportFor(folderB, 'srv_reports_solo', undefined), folderB, 'srv_reports_solo')
    expect(signIns() - before).toBe(2)
    first.rpc.dispose(); first.joined.channel.kill()
    second.rpc.dispose(); second.joined.channel.kill()
  }, 90_000)
})
