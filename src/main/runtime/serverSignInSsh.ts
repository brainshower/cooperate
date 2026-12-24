// =============================================================================
// The connection steps' SSH work (Remote Works Like Local REQ-013 to REQ-017;
// Spec §7.4): the `SignInEffects` serverSignIn.ts drives, run with the person's
// own OpenSSH (ASSUMPTION-01), so their SSH config, agent, ProxyJump and known
// hosts all apply.
//
// Every run here:
//   - checks the server's identity strictly, against CoOperate's known hosts
//     and the person's (REQ-013 AC6); the host key is read only by a run that
//     signs in with nothing and writes to a throwaway file (REQ-013 AC1);
//   - never uses a shared connection (`ControlPath=none`): each check proves
//     its own sign-in, so "this computer's key alone works" means what it says;
//   - is key-only and asks nothing (`BatchMode=yes`, or the askpass relay
//     answering only this computer's key passphrase), except the one sign-in
//     run of `setUp`, whose questions go to the person (REQ-015 AC6).
//
// A password, code or passphrase passes only through the askpass relay
// (askpassRelay.ts), never a file, argument or environment (INV-01).
// =============================================================================

import { execFile, spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, readFile, rm, access } from 'node:fs/promises'
import { join } from 'node:path'
import { BRAND } from '../../shared/brand'
import { refOf } from '../../shared/i18n/messageError'
import { SSH_ENV_PATTERN } from '../../shared/processEnvNames'
import type { ServerSystem, SignInTarget } from '../../shared/serverSignIn'
import { markedKeyLine, KEY_MARK } from '../serve/authorizedComputers'
import { SSH_NO_ANSWER } from '../serve/joinFailure'
import { connectFailureFact, connectPlatform, networkBlockOf } from '../serve/networkBlock'
import { openAskpassRelay, type AskpassRelay } from './askpassRelay'
import { ensureComputerKey, readComputerKey, canKeepComputerKey, type ComputerKeyDeps } from './computerKey'
import { addKnownHostLines, cooperateKnownHostsPath, hostPattern, knownHostsKeys, parseSshConfigDump, removeKnownHostLines, type SshConfigDump } from './knownHosts'
import type { HostKey, RunOutcome, SetUpOutcome, SignInEffects, SignInWay } from './serverSignIn'
import { hostKeyArgs, knownHostsOption, openSshFailure, publicKeyFingerprint, signedInWithKey, withoutDebugLines, SSH_HOST_CHANGED, SSH_HOST_UNKNOWN, SSH_NOT_ACCEPTING } from './transports/sshTransport'
import { appTempFolder } from '../../shared/appTempFolder'

const P = BRAND.pinned.envPrefix
/** The set-up run prints these: signed in; the key added or there already; the server's system. */
export const SIGNED_IN_MARK = `${P}SIGNED_IN`
export const KEY_ADDED_MARK = `${P}KEY_ADDED`
export const KEY_PRESENT_MARK = `${P}KEY_PRESENT`
export const SYSTEM_MARK = `${P}SYSTEM`
/** The set-up run's exit when the key can't be added (a read-only home, REQ-017 failure modes). */
export const CANT_ADD_KEY_EXIT = 41

export interface SshSignInDeps extends Omit<ComputerKeyDeps, 'newPassphrase'> {
  target: SignInTarget
  /** The login-shell environment (its SSH_AUTH_SOCK is the person's agent). */
  env: NodeJS.ProcessEnv
  /** This computer's name, for the key's mark. */
  computerName(): Promise<string>
  /** Keep the server once its key works (its record id). */
  save(info: { target: SignInTarget; system?: ServerSystem; hostKeys: HostKey[] }): Promise<string>
  copy(text: string): void
  knownSystem?(): ServerSystem | undefined
  /** Runs `ssh` (tests add their own `-F` config). */
  spawn?: typeof nodeSpawn
  /** Runs `ssh-keygen` for the known-hosts work (`-F`, `-R`). */
  sshKeygen?: (args: string[]) => Promise<{ code: number; stdout: string }>
  now?(): Date
  /** The executable the askpass helper runs with (this app, or Node in tests). */
  execPath?: string
}

interface RunResult { code: number; stdout: string; stderr: string; elapsedMs: number }

const runSshKeygen = (args: string[]): Promise<{ code: number; stdout: string }> => new Promise(resolve => {
  execFile('ssh-keygen', args, { timeout: 20_000 }, (error, stdout) => {
    const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0
    resolve({ code, stdout: String(stdout ?? '') })
  })
})

/** The ways the server said it takes, from OpenSSH's "Permission denied (…)". */
export function refusedMethods(stderr: string): string[] {
  const matches = [...stderr.matchAll(/permission denied \(([^)]*)\)/gi)]
  const list = matches.at(-1)?.[1] ?? /server sent: ([^)]*)\)/i.exec(stderr)?.[1] ?? ''
  return list.split(',').map(method => method.trim()).filter(Boolean)
}

/** OpenSSH's failure as a run outcome. */
export function runOutcomeOf(target: string, stderr: string, address: string, elapsedMs?: number): Exclude<RunOutcome, { ok: true }> {
  const error = openSshFailure('ssh', target, stderr, undefined, { address, ...(elapsedMs !== undefined ? { elapsedMs } : {}) })
  const code = (error as { code?: unknown }).code
  if (code === 'ssh-auth-failed') return { ok: false, failure: 'refused', methods: refusedMethods(stderr) }
  if (code === SSH_HOST_UNKNOWN) return { ok: false, failure: 'host-unknown' }
  if (code === SSH_HOST_CHANGED) return { ok: false, failure: 'host-changed' }
  if (code === SSH_NOT_ACCEPTING) return { ok: false, failure: 'not-accepting' }
  const ref = refOf(error)
  if (code === 'ssh-unresolved') return { ok: false, failure: 'failed', kind: 'unresolved', ...(ref ? { error: ref } : {}) }
  const networkBlock = networkBlockOf(connectPlatform(), connectFailureFact(error))
  if (networkBlock) return { ok: false, failure: 'failed', kind: 'network-blocked', networkBlock, ...(ref ? { error: ref } : {}) }
  if (code === SSH_NO_ANSWER) return { ok: false, failure: 'failed', kind: 'no-answer', ...(ref ? { error: ref } : {}) }
  return { ok: false, failure: 'failed', kind: 'other', ...(ref ? { error: ref } : {}) }
}

/** The longest key path OpenSSH puts in its passphrase question (`'%.100s'`): a longer one is cut there. */
export const PROMPT_KEY_PATH_MAX = 100

/** Whether OpenSSH's passphrase question is for the key at `keyPath` (its path quoted, cut at 100 characters). */
export function promptNamesKey(prompt: string, keyPath: string): boolean {
  const quoted = /'(.*)'/.exec(prompt)?.[1]
  if (!quoted) return false
  if (quoted === keyPath) return true
  return quoted.length === PROMPT_KEY_PATH_MAX && keyPath.length > PROMPT_KEY_PATH_MAX && keyPath.startsWith(quoted)
}

/** The set-up run's script (POSIX `sh`): adds the marked line once, making `~/.ssh` (700) and the file (600) if needed. */
export function setUpScript(line: string): string {
  const blob = line.split(/\s+/)[1] ?? ''
  const q = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`
  return [
    `echo ${SIGNED_IN_MARK}`,
    'umask 077',
    'd="$HOME/.ssh"; f="$d/authorized_keys"',
    `[ -d "$d" ] || mkdir -m 700 "$d" || exit ${CANT_ADD_KEY_EXIT}`,
    `[ -f "$f" ] || { : > "$f" && chmod 600 "$f"; } || exit ${CANT_ADD_KEY_EXIT}`,
    `if grep -q -F -- ${q(`${blob} ${KEY_MARK} `)} "$f" 2>/dev/null; then echo ${KEY_PRESENT_MARK}; else`,
    `  if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then printf '\\n' >> "$f" || exit ${CANT_ADD_KEY_EXIT}; fi`,
    `  printf '%s\\n' ${q(line)} >> "$f" || exit ${CANT_ADD_KEY_EXIT}`,
    `  echo ${KEY_ADDED_MARK}`,
    'fi',
    `echo "${SYSTEM_MARK} $(uname -s)"`,
  ].join('\n')
}

const systemOf = (stdout: string): ServerSystem | undefined => {
  const name = new RegExp(`${SYSTEM_MARK} (\\S+)`).exec(stdout)?.[1] ?? ''
  return /darwin/i.test(name) ? 'darwin' : /linux/i.test(name) ? 'linux' : undefined
}

/** The real OpenSSH effects of one attempt at `deps.target`. */
export function sshSignInEffects(deps: SshSignInDeps): SignInEffects {
  const ours = cooperateKnownHostsPath(deps.dataDir)
  const spawn = deps.spawn ?? nodeSpawn
  const keygen = deps.sshKeygen ?? runSshKeygen
  const children = new Set<ChildProcessWithoutNullStreams>()
  const relays = new Set<AskpassRelay>()
  const destination = deps.target.user ? `${deps.target.user}@${deps.target.host}` : deps.target.host
  const label = deps.target.port && deps.target.port !== 22 ? `${destination}:${deps.target.port}` : destination
  let config: SshConfigDump | null = null
  let scanned: { pattern: string; key: HostKey } | null = null
  let stopped = false

  const run = (args: string[], opts: { relay?: AskpassRelay; onStdout?(text: string): void } = {}): Promise<RunResult> => new Promise(resolve => {
    const started = Date.now()
    if (stopped) { resolve({ code: 255, stdout: '', stderr: '', elapsedMs: 0 }); return }
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn('ssh', args, {
        env: { ...deps.env, ...(opts.relay?.env ?? {}) },
        ...(opts.relay ? { cwd: opts.relay.cwd } : {}),
        stdio: 'pipe', windowsHide: true,
      }) as unknown as ChildProcessWithoutNullStreams
    } catch (error) {
      resolve({ code: 255, stdout: '', stderr: (error as Error).message, elapsedMs: 0 })
      return
    }
    children.add(child)
    child.stdin.end()
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); opts.onStdout?.(stdout) })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.once('error', (error: Error) => { stderr += error.message })
    child.once('close', code => { children.delete(child); resolve({ code: code ?? 255, stdout, stderr, elapsedMs: Date.now() - started }) })
  })

  const resolveConfig = async (): Promise<SshConfigDump> => {
    if (config) return config
    const result = await run(['-G', ...(deps.target.port ? ['-p', String(deps.target.port)] : []), destination])
    const dump = parseSshConfigDump(result.code === 0 ? result.stdout : '')
    config = {
      user: dump.user || deps.target.user,
      hostname: dump.hostname || deps.target.host,
      port: deps.target.port ?? dump.port,
      ...(dump.hostKeyAlias ? { hostKeyAlias: dump.hostKeyAlias } : {}),
      userKnownHostsFiles: dump.userKnownHostsFiles.filter(file => file !== ours),
    }
    return config
  }

  const files = async () => [ours, ...(await resolveConfig()).userKnownHostsFiles]

  /** The options every run shares. */
  const base = async (): Promise<string[]> => [
    '-T',
    '-o', 'ControlPath=none', '-o', 'ControlMaster=no',
    '-o', 'ConnectTimeout=20',
    ...hostKeyArgs({ files: await files() }),
    ...(deps.target.port ? ['-p', String(deps.target.port)] : []),
    // The relay's socket and its helper's switches never go to the server.
    '-o', `SendEnv=-${SSH_ENV_PATTERN}`, '-o', 'SendEnv=-NODE_OPTIONS', '-o', 'SendEnv=-ELECTRON_RUN_AS_NODE',
  ]

  const keyOnly = (keyPath: string) => ['-o', 'BatchMode=no', '-o', 'PreferredAuthentications=publickey', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-i', keyPath]

  /** A relay that answers only the passphrase of `keyPath` (and passes other questions to `other`). */
  const relayFor = async (answers: { keyPath?: string; passphrase?: string; other?: (prompt: { prompt: string; kind: '' | 'confirm' | 'none' }) => Promise<string | null> }): Promise<AskpassRelay> => {
    const relay = await openAskpassRelay(async question => {
      if (/passphrase/i.test(question.prompt)) {
        return answers.keyPath && answers.passphrase !== undefined && promptNamesKey(question.prompt, answers.keyPath) ? answers.passphrase : null
      }
      return answers.other ? answers.other(question) : null
    }, deps.execPath ? { execPath: deps.execPath } : {})
    relays.add(relay)
    return relay
  }

  const closeRelay = async (relay: AskpassRelay | undefined) => {
    if (!relay) return
    relays.delete(relay)
    await relay.close()
  }

  const outcome = (result: RunResult): RunOutcome =>
    result.code === 0 ? { ok: true } : runOutcomeOf(label, withoutDebugLines(result.stderr), deps.target.host, result.elapsedMs)

  const keyDeps: ComputerKeyDeps = { dataDir: deps.dataDir, safeStorage: deps.safeStorage, ...(deps.keygen ? { keygen: deps.keygen } : {}) }

  return {
    async resolve() {
      const config = await resolveConfig()
      return { account: config.user, hostname: config.hostname }
    },
    canKeepKey: () => canKeepComputerKey(deps),
    hasComputerKey: async () => (await readComputerKey(keyDeps)) !== null,
    async markedLine() {
      const key = await ensureComputerKey(keyDeps)
      return markedKeyLine(key.publicKey, await deps.computerName(), deps.now?.() ?? new Date())
    },
    async probe(way) {
      if (way === 'own') return outcome(await run([...await base(), '-o', 'BatchMode=yes', destination, 'true']))
      const key = await readComputerKey(keyDeps)
      if (!key) return { ok: false, failure: 'refused', methods: [] }
      const relay = await relayFor({ keyPath: key.keyPath, passphrase: key.passphrase })
      try {
        // `-v`: which key the server took. Only this computer's counts: a key of the
        // person's own (an IdentityFile in their config) is not "this key alone" (REQ-017 AC4, GAP-004).
        const result = await run([...await base(), '-v', ...keyOnly(key.keyPath), destination, 'true'], { relay })
        const checked = outcome(result)
        if (!checked.ok) return checked
        const fingerprint = await publicKeyFingerprint(key.keyPath)
        return fingerprint && signedInWithKey(result.stderr, fingerprint) ? checked : { ok: false, failure: 'refused', methods: refusedMethods('') }
      } finally {
        await closeRelay(relay)
      }
    },
    async scanHostKey() {
      const dir = await mkdtemp(join(appTempFolder(), 'host-key-'))
      const file = join(dir, 'known_hosts')
      try {
        // Signs in with nothing at all: OpenSSH reads the key, writes it to the
        // throwaway file, and stops at the sign-in. Nothing is sent but the hello.
        const result = await run([
          '-T', '-o', 'ControlPath=none', '-o', 'ControlMaster=no', '-o', 'ConnectTimeout=20',
          '-o', 'StrictHostKeyChecking=accept-new', '-o', knownHostsOption([file]),
          '-o', 'CheckHostIP=no', '-o', 'HashKnownHosts=no', '-o', 'UpdateHostKeys=no', '-o', 'BatchMode=yes',
          '-o', 'PubkeyAuthentication=no', '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
          '-o', 'HostbasedAuthentication=no', '-o', 'IdentityAgent=none',
          ...(deps.target.port ? ['-p', String(deps.target.port)] : []),
          destination, 'true',
        ])
        const [first] = knownHostsKeys(await readFile(file, 'utf8').catch(() => ''))
        if (first) {
          scanned = { pattern: first.pattern, key: { type: first.type, blob: first.blob } }
          return { ok: true, key: scanned.key }
        }
        const failed = outcome(result)
        return failed.ok ? { ok: false, failure: 'failed', kind: 'other' } : failed
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    },
    async trustHostKey(key) {
      const config = await resolveConfig()
      const pattern = scanned && scanned.key.blob === key.blob ? scanned.pattern : hostPattern(config.hostKeyAlias ?? config.hostname, config.port)
      await addKnownHostLines(ours, [{ pattern, key }])
    },
    async forgetHostKey(key) {
      const config = await resolveConfig()
      const pattern = scanned && scanned.key.blob === key.blob ? scanned.pattern : hostPattern(config.hostKeyAlias ?? config.hostname, config.port)
      await removeKnownHostLines(ours, [{ pattern, key }])
    },
    async clearIdentity() {
      const config = await resolveConfig()
      const pattern = hostPattern(config.hostKeyAlias ?? config.hostname, config.port)
      for (const file of await files()) {
        if (!(await access(file).then(() => true, () => false))) continue
        await keygen(['-R', pattern, '-f', file])
        // CoOperate's own file keeps no backup; the person's gets OpenSSH's usual `.old`.
        if (file === ours) await rm(`${ours}.old`, { force: true }).catch(() => {})
      }
    },
    async setUp(way: SignInWay, line, questions, secrets): Promise<SetUpOutcome> {
      const command = `sh -c '${setUpScript(line).replace(/'/g, `'\\''`)}'`
      let relay: AskpassRelay | undefined
      let args: string[]
      if (way.kind === 'own') {
        args = ['-o', 'BatchMode=yes']
      } else if (way.kind === 'computer-key') {
        const key = await ensureComputerKey(keyDeps)
        relay = await relayFor({ keyPath: key.keyPath, passphrase: key.passphrase })
        args = keyOnly(key.keyPath)
      } else if (way.kind === 'key-file') {
        relay = await relayFor({ keyPath: way.path, ...(secrets.passphrase !== undefined ? { passphrase: secrets.passphrase } : {}) })
        args = keyOnly(way.path)
      } else {
        relay = await relayFor({ other: question => questions.ask(question) })
        args = ['-o', 'BatchMode=no', '-o', 'PreferredAuthentications=keyboard-interactive,password', '-o', 'PubkeyAuthentication=no', '-o', 'NumberOfPasswordPrompts=3']
      }
      let result: RunResult
      try {
        result = await run([...await base(), ...args, destination, command], {
          ...(relay ? { relay } : {}),
          onStdout: text => { if (text.includes(SIGNED_IN_MARK)) questions.signedIn() },
        })
      } finally {
        await closeRelay(relay)
      }
      if (result.code === 0 && (result.stdout.includes(KEY_ADDED_MARK) || result.stdout.includes(KEY_PRESENT_MARK))) {
        const system = systemOf(result.stdout)
        return { ok: true, ...(system ? { system } : {}) }
      }
      if (result.code === 255) {
        const failed = outcome(result)
        return failed.ok ? { ok: false, failure: 'cant-add-key' } : failed
      }
      return { ok: false, failure: 'cant-add-key' }
    },
    async save(info) {
      const config = await resolveConfig()
      const pattern = hostPattern(config.hostKeyAlias ?? config.hostname, config.port)
      const hostKeys: HostKey[] = []
      for (const file of await files()) {
        const found = await keygen(['-F', pattern, '-f', file]).catch(() => ({ code: 1, stdout: '' }))
        for (const key of knownHostsKeys(found.stdout)) {
          if (!hostKeys.some(known => known.blob === key.blob)) hostKeys.push({ type: key.type, blob: key.blob })
        }
      }
      return deps.save({
        target: { user: info.account || deps.target.user, host: deps.target.host, ...(deps.target.port ? { port: deps.target.port } : {}) },
        ...(info.system ? { system: info.system } : {}),
        hostKeys,
      })
    },
    copy: text => deps.copy(text),
    knownSystem: () => deps.knownSystem?.(),
    stop() {
      stopped = true
      for (const child of children) { try { child.kill() } catch { /* gone */ } }
      children.clear()
      for (const relay of relays) void relay.close()
      relays.clear()
    },
  }
}
