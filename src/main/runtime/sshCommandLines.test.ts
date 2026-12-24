// =============================================================================
// Every OpenSSH command line the app builds is read by the real OpenSSH client
// (Remote Works Like Local Test Plan T-I-23.4.33; REQ-011, REQ-013 AC6, §7.3).
// Docs: remote-works-like-local
//
// A fake `spawn` records each run's arguments as the app builds them, for a
// profile, known-hosts files and a key whose folders hold a space, a double
// quote and a backslash (as `~/Library/Application Support/CoOperate` has a
// space). Then `ssh -G -F /dev/null` parses each one offline, as OpenSSH would
// before connecting: it must accept the line and settle on the paths meant.
// An unquoted `ControlPath=` once failed here on every real install
// ("keyword controlpath extra arguments at end of line").
// =============================================================================

import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams, spawn as nodeSpawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./runtimeArtifacts', () => ({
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

import { endIdleSharedConnections, SshTransport } from './transports/sshTransport'
import { sshSignInEffects } from './serverSignInSsh'
import { cooperateKnownHostsPath } from './knownHosts'
import { openSshAvailable, parseWithOpenSsh } from './test-support/openSshParse'
import type { RunQuestions } from './serverSignIn'

/** A folder name with everything OpenSSH's config parser treats specially in a path. */
const AWKWARD = String.raw`Application Support "quoted" back\slash`

class FakePipe extends EventEmitter { write = vi.fn(); end = vi.fn() }
class FakeChild extends EventEmitter {
  stdin = new FakePipe()
  stdout = new FakePipe()
  stderr = new FakePipe()
  kill = vi.fn()
}

interface Run { binary: 'ssh' | 'scp'; args: string[] }

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ssh-lines-')) })
afterEach(async () => {
  await endIdleSharedConnections()
  await rm(root, { recursive: true, force: true })
})

/** A folder under the test's own, named with every awkward character. */
async function awkwardFolder(...parts: string[]): Promise<string> {
  const folder = join(root, ...parts, AWKWARD)
  await mkdir(folder, { recursive: true })
  return folder
}

/** What OpenSSH settled on for one option. */
const settled = (parse: ReturnType<typeof parseWithOpenSsh>, name: string) => parse.options.get(name) ?? []

describe.skipIf(!openSshAvailable())('T-I-23.4.33 OpenSSH reads every command line the app builds (skipped where there is no ssh client)', () => {
  // -------------------------------------------------------------------------
  // The workspace connection: shared-connection check, start and end, the key
  // check, channels and file copies.
  // -------------------------------------------------------------------------

  /** The key the server takes in the `-v` check: this computer's key. */
  const BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIGZha2UtY29tcHV0ZXIta2V5LWZvci1hLXRlc3QtMTIz'
  const FINGERPRINT = `SHA256:${createHash('sha256').update(Buffer.from(BLOB, 'base64')).digest('base64').replace(/=+$/, '')}`

  /** A fake OpenSSH: the shared connection isn't up yet (`-O check` fails), so it starts. */
  function recordingSpawn(runs: Run[], keyPath: string): typeof nodeSpawn {
    return ((binary: 'ssh' | 'scp', args: string[]) => {
      const child = new FakeChild()
      runs.push({ binary, args: [...args] })
      queueMicrotask(() => {
        child.emit('spawn')
        const command = args.at(-1) ?? ''
        let code = 0
        if (args[0] === '-O' && args[1] === 'check') code = 255
        else if (args[0] === '-v') child.stderr.emit('data', Buffer.from(`debug1: Server accepts key: ${keyPath} ED25519 ${FINGERPRINT} explicit\n`))
        else if (command.startsWith('uname -s')) child.stdout.emit('data', Buffer.from('Linux\nx86_64\nglibc 2.37\n'))
        else if (command === 'printf %s "$HOME"') child.stdout.emit('data', Buffer.from('/home/tester'))
        // The shared connection's start resolves on `exit` (its output goes to a file).
        child.emit('exit', code)
        child.emit('close', code)
      })
      return child as unknown as ChildProcessWithoutNullStreams
    }) as unknown as typeof nodeSpawn
  }

  interface Setup { controlDir: string; files: string[]; keyPath: string }

  async function setup(): Promise<Setup> {
    const controlDir = join(await awkwardFolder('profile'), 'ssh')
    const files = [join(await awkwardFolder('ours'), 'known_hosts'), join(await awkwardFolder('theirs'), 'known hosts')]
    const keyPath = join(await awkwardFolder('key'), 'cooperate_ed25519')
    // OpenSSH drops an `-i` file that isn't there, so the key exists.
    await writeFile(keyPath, 'not a real key\n', { mode: 0o600 })
    await writeFile(`${keyPath}.pub`, `ssh-ed25519 ${BLOB} cooperate\n`)
    return { controlDir, files, keyPath }
  }

  /** Every command line one transport builds, from its first command to the end of its shared connection. */
  async function commandLines(paths: Setup, opts: { port?: number; passphrase?: string; onlyThisKey?: boolean; useAgent?: boolean }): Promise<Run[]> {
    const runs: Run[] = []
    const transport = new SshTransport({
      host: 'home-mac.local', user: 'sam', root: '/home/sam/site', id: 'srv-lines',
      keyPath: paths.keyPath, knownHosts: { files: paths.files }, controlDir: paths.controlDir,
      env: { PATH: '/usr/bin:/bin' }, spawn: recordingSpawn(runs, paths.keyPath),
      ...opts,
    })
    try {
      await transport.isInstalled('3.0.0')
      await (transport as unknown as { upload(local: string, remote: string): Promise<void> }).upload(join(root, 'pkg.tgz'), '/home/sam/pkg.tgz')
      const channel = await transport.open('sh bridge')
      channel.kill()
    } finally {
      await transport.dispose()
      await endIdleSharedConnections()
    }
    return runs
  }

  const kindOf = (run: Run): string => {
    if (run.binary === 'scp') return 'scp'
    if (run.args[0] === '-O') return `-O ${run.args[1]}`
    if (run.args[0] === '-M') return 'start'
    if (run.args[0] === '-v') return 'key check'
    return 'channel'
  }

  const variants = [
    { name: 'a passphrase, a port, this computer\'s key alone', opts: { passphrase: 'correct horse battery staple', port: 2222, onlyThisKey: true, useAgent: false } },
    { name: 'no passphrase, the usual port, the person\'s agent', opts: { useAgent: true } },
  ]

  for (const variant of variants) {
    it(`with ${variant.name}: every run parses, with the control socket, known-hosts files and key meant`, async () => {
      const paths = await setup()
      const runs = await commandLines(paths, variant.opts)
      const kinds = runs.map(kindOf)
      // Every kind of run the connection makes was built (the key check only for this computer's key).
      expect(new Set(kinds)).toStrictEqual(new Set(['-O check', ...(variant.opts.onlyThisKey ? ['key check'] : []), 'start', 'channel', 'scp', '-O exit']))

      for (const run of runs) {
        const label = `${kindOf(run)}: ${run.binary} ${run.args.join(' ')}`
        const parse = parseWithOpenSsh(run.binary, run.args)
        expect(parse.code, `${label}\n${parse.stderr}`).toBe(0)
        // The control socket: the server's own, in the control folder; none for the key check
        // (OpenSSH prints no control path for `none`).
        const [controlPath] = settled(parse, 'controlpath')
        if (kindOf(run) === 'key check') expect(settled(parse, 'controlpath'), label).toStrictEqual([])
        else {
          expect(dirname(controlPath ?? ''), label).toBe(paths.controlDir)
          expect(basename(controlPath ?? ''), label).toMatch(/^cm-[0-9a-f]{12}$/)
        }
        if (variant.opts.port) expect(settled(parse, 'port'), label).toStrictEqual([String(variant.opts.port)])
        // `-O check` and `-O exit` carry only the socket; every connecting run carries the rest.
        if (run.args[0] === '-O') continue
        // OpenSSH prints the files on one line, space-separated, unquoted.
        expect(settled(parse, 'userknownhostsfile'), label).toStrictEqual([paths.files.join(' ')])
        expect(settled(parse, 'identityfile'), label).toStrictEqual([paths.keyPath])
      }
      // One server, one socket: every run names the same one.
      const sockets = new Set(runs.filter(run => kindOf(run) !== 'key check').map(run => settled(parseWithOpenSsh(run.binary, run.args), 'controlpath')[0]))
      expect(sockets.size).toBe(1)
    }, 30_000)
  }

  // -------------------------------------------------------------------------
  // The connection steps (sign-in, the host key read, setting up the key).
  // -------------------------------------------------------------------------

  it('the connection steps\' runs parse, with CoOperate\'s known-hosts file and this computer\'s key in a profile path with a space', async () => {
    const dataDir = await awkwardFolder('sign-in')
    // The person's own file, as their SSH config names it.
    const personal = '/home/sam/.ssh/known_hosts'
    const runs: Run[] = []
    const fakeSpawn = ((binary: 'ssh', args: string[]) => {
      const child = new FakeChild()
      runs.push({ binary, args: [...args] })
      queueMicrotask(() => {
        if (args[0] === '-G') child.stdout.emit('data', Buffer.from(`user sam\nhostname home-mac.local\nport 2222\nuserknownhostsfile ${personal}\n`))
        if ((args.at(-1) ?? '').startsWith('sh -c')) child.stdout.emit('data', Buffer.from('COOPERATE_SIGNED_IN\nCOOPERATE_KEY_ADDED\nCOOPERATE_SYSTEM Darwin\n'))
        child.emit('close', 0)
      })
      return child as unknown as ChildProcessWithoutNullStreams
    }) as unknown as typeof nodeSpawn
    const effects = sshSignInEffects({
      target: { host: 'home-mac.local', user: 'sam', port: 2222 }, dataDir, env: { PATH: '/usr/bin:/bin' },
      safeStorage: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString() },
      computerName: async () => 'Sam’s laptop', save: async () => 'record', copy: () => {}, spawn: fakeSpawn,
    })
    const questions: RunQuestions = { ask: async () => null, signedIn: () => {} }
    const keyFile = join(await awkwardFolder('own key'), 'id_ed25519')
    await writeFile(keyFile, 'not a real key\n', { mode: 0o600 })

    await effects.resolve()
    await effects.probe('own')
    await effects.markedLine() // makes this computer's key (real ssh-keygen) in the profile
    await effects.probe('computer-key')
    await effects.scanHostKey()
    await effects.setUp({ kind: 'key-file', path: keyFile }, 'ssh-ed25519 AAAA cooperate: x, added 2026-12-16', questions, {})
    await effects.setUp({ kind: 'password' }, 'ssh-ed25519 AAAA cooperate: x, added 2026-12-16', questions, {})
    effects.stop()

    const [config, own, computer, scan, keyFileRun, password] = runs
    expect(config!.args[0]).toBe('-G')
    const ours = cooperateKnownHostsPath(dataDir)
    const computerKey = join(dataDir, 'ssh', 'cooperate_ed25519')
    const expected: Array<[Run | undefined, { knownHosts: string; identity?: string }]> = [
      [own, { knownHosts: `${ours} ${personal}` }],
      [computer, { knownHosts: `${ours} ${personal}`, identity: computerKey }],
      [scan, { knownHosts: expect.stringMatching(/\/known_hosts$/) as unknown as string }],
      [keyFileRun, { knownHosts: `${ours} ${personal}`, identity: keyFile }],
      [password, { knownHosts: `${ours} ${personal}` }],
    ]
    for (const [run, want] of expected) {
      const label = run!.args.join(' ')
      const parse = parseWithOpenSsh('ssh', run!.args)
      expect(parse.code, `${label}\n${parse.stderr}`).toBe(0)
      // `ControlPath=none`: OpenSSH prints no control path.
      expect(settled(parse, 'controlpath'), label).toStrictEqual([])
      expect(settled(parse, 'port'), label).toStrictEqual(['2222'])
      expect(settled(parse, 'userknownhostsfile'), label).toStrictEqual([want.knownHosts])
      if (want.identity) expect(settled(parse, 'identityfile'), label).toStrictEqual([want.identity])
    }
  }, 60_000)
})
