// =============================================================================
// The E2E loopback "server" (CATE_E2E=1, host `cate-e2e-loopback`). Its server
// program runs as a second daemon on this machine, but finding, setting up and
// removing copies go through the SAME shell commands and decision an SSH or WSL
// server gets (serverProgramSetup.ts), run with local `sh` against a home of its
// own inside the test's app data — never the real `~/.cooperate` (INV-10).
//
// Copies in that home are stand-ins (markers, manifest, empty files): the daemon
// launched is always the one this app extracted for itself. That keeps E2E fast
// while Remove, "not set up", "doesn't work with this computer" and Set up are
// all reachable.
//
// The E2E hook (RUNTIME_E2E_FAULT) makes attempts fail as an SSH server would,
// makes them slow, answers the look as another processor's server, or reports
// another release in the handshake, so every card and dot state can be rendered.
//
// A joining copy (Always-On Server; `CATE_E2E_JOIN_SERVE_ROOT` names the server
// copy's serve folder) reaches the loopback through `LoopbackShell` instead: the
// joining transport (joinTransport.ts) runs the server copy's bridge launcher
// and start command with local `sh`, as it runs them over SSH, and starts no
// back end here. The same faults and slowness apply to each attempt.
// =============================================================================

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { existsSync } from 'fs'
import { chmod, mkdir, writeFile } from 'fs/promises'
import path from 'path'
import { app } from 'electron'
import { MessageError } from '../../../shared/i18n/messageError'
import { HOME_DIR } from '../../../shared/brandFolders'
import { RUNTIME_VERSION } from '../../../runtime/version'
import { RUNTIME_FEATURES, RUNTIME_PROTOCOL_VERSION } from '../../../runtime/protocol'
import { hostRuntimeTarget, type RuntimeTarget } from '../runtimeArtifacts'
import { findServerProgramShared, removeSetUpCopiesShared, type RemoteExecResult, type RuntimeChannel, type RuntimeTransport } from './transport'
import type { LocalSubprocessTransport } from './localTransport'
import type { ServerProgramProbe } from './serverProgramSetup'
import { CONTRACT_MANIFEST } from './serverProgramSetup'
import { openSshFailure } from './sshTransport'
import type { RemoteShell } from './joinTransport'

type Fault = { as: 'unreachable' | 'authFailed' | 'hostChanged' | 'noAnswer' | 'noRoute'; remaining: number; delayMs: number; address?: string }
const faults = new Map<string, Fault>()

/** Keyed by runtime id, or ANY_RUNTIME for every loopback runtime (a connect
 *  from the form has no id until it runs). */
const ANY_RUNTIME = '*'
/** The probe answers as a server on another processor and/or one this computer
 *  can't copy to (the "update needed" states). */
const probeAs = new Map<string, { processor: string; canSupply: boolean }>()
/** The connected server program reports another release in its handshake (the
 *  server note and Update). Cleared by a Set up: the server then runs ours. */
const fakeRelease = new Map<string, string>()
/** Each look and Set up takes this long (the busy states, "Trying now…"). */
const slow = new Map<string, { ms: number; remaining: number }>()
/** A joining copy's link to the server carries server-to-screen data at this many
 *  bytes per second (a slow network, read as each piece arrives). */
const linkRate = new Map<string, number>()
/** A joining copy's link takes this long each way (half its round trip). */
const linkDelay = new Map<string, number>()

const forRuntime = <T>(map: Map<string, T>, runtimeId: string): T | undefined => map.get(runtimeId) ?? map.get(ANY_RUNTIME)

/** Make the next `count` attempts for `runtimeId` fail (default: until cleared),
 *  each after `delayMs`. */
export function setLoopbackFault(runtimeId: string, as: Fault['as'], count?: number, delayMs = 0, address?: string): void {
  faults.set(runtimeId, { as, remaining: count ?? Number.POSITIVE_INFINITY, delayMs, ...(address ? { address } : {}) })
}

export function setLoopbackProbeAs(opts: { runtimeId?: string; processor?: string; canSupply?: boolean }): void {
  probeAs.set(opts.runtimeId ?? ANY_RUNTIME, { processor: opts.processor ?? hostRuntimeTarget() ?? 'linux-x64', canSupply: opts.canSupply ?? false })
}

export function setLoopbackRelease(opts: { runtimeId?: string; release: string }): void {
  fakeRelease.set(opts.runtimeId ?? ANY_RUNTIME, opts.release)
}

export function setLoopbackSlow(opts: { runtimeId?: string; ms: number; count?: number }): void {
  slow.set(opts.runtimeId ?? ANY_RUNTIME, { ms: opts.ms, remaining: opts.count ?? Number.POSITIVE_INFINITY })
}

export function setLoopbackLink(opts: { runtimeId?: string; bytesPerSecond: number | null; delayMs?: number }): void {
  const key = opts.runtimeId ?? ANY_RUNTIME
  if (opts.bytesPerSecond && opts.bytesPerSecond > 0) linkRate.set(key, opts.bytesPerSecond)
  else linkRate.delete(key)
  if (opts.delayMs && opts.delayMs > 0) linkDelay.set(key, opts.delayMs)
  else linkDelay.delete(key)
}

export function clearLoopbackFaults(runtimeId?: string): void {
  for (const map of [faults, probeAs, fakeRelease, slow, linkRate, linkDelay] as Map<string, unknown>[]) {
    if (runtimeId) map.delete(runtimeId)
    else map.clear()
  }
}

async function takeSlow(runtimeId: string): Promise<void> {
  const key = slow.has(runtimeId) ? runtimeId : ANY_RUNTIME
  const entry = slow.get(key)
  if (!entry) return
  entry.remaining -= 1
  if (entry.remaining <= 0) slow.delete(key)
  await new Promise((resolve) => setTimeout(resolve, entry.ms))
}

/** The first hello line, with the release swapped (the frame is one JSON line). */
function withRelease(channel: RuntimeChannel, release: string): RuntimeChannel {
  let pending = ''
  let done = false
  return {
    write: (line) => channel.write(line),
    onStderr: channel.onStderr ? (cb) => channel.onStderr!(cb) : undefined,
    onClose: (cb) => channel.onClose(cb),
    kill: () => channel.kill(),
    onData(cb) {
      channel.onData((chunk) => {
        if (done) { cb(chunk); return }
        pending += chunk.toString()
        const nl = pending.indexOf('\n')
        if (nl === -1) return
        const line = pending.slice(0, nl)
        const rest = pending.slice(nl)
        done = true
        pending = ''
        try {
          const frame = JSON.parse(line) as { t?: string; runtimeVersion?: string }
          cb((frame.t === 'hello' ? JSON.stringify({ ...frame, runtimeVersion: release }) : line) + rest)
        } catch {
          cb(line + rest)
        }
      })
    },
  }
}

/** The failure an OpenSSH client reports, as sshTransport classifies it. */
function takeFault(runtimeId: string, target: string): Error | null {
  const key = faults.has(runtimeId) ? runtimeId : ANY_RUNTIME
  const fault = faults.get(key)
  if (!fault) return null
  fault.remaining -= 1
  if (fault.remaining <= 0) faults.delete(key)
  // The details are what an OpenSSH client prints, not text of ours.
  if (fault.as === 'noRoute') {
    // OpenSSH's "No route to host" to the declared address, after the fault's
    // delay: the same fact a real SSH failure carries, read by the real
    // classification (Always-On Server Fixes REQ-008).
    const address = fault.address ?? target
    // eslint-disable-next-line messages/no-hardcoded-message -- simulated OpenSSH client output, never product text
    return openSshFailure('ssh', target, `ssh: connect to host ${address} port 22: No route to host`, undefined, { address, elapsedMs: fault.delayMs })
  }
  if (fault.as === 'hostChanged') {
    // What OpenSSH prints when the server's key isn't the saved one (Remote Works Like Local REQ-013 AC4).
    // eslint-disable-next-line messages/no-hardcoded-message -- simulated OpenSSH client output, never product text
    return openSshFailure('ssh', target, '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nHost key verification failed.')
  }
  if (fault.as === 'noAnswer') {
    // What OpenSSH prints when nothing answers: classified as SSH output is.
    // eslint-disable-next-line messages/no-hardcoded-message -- simulated OpenSSH client output, never product text
    return openSshFailure('ssh', target, `ssh: connect to host ${target} port 22: Operation timed out`)
  }
  return fault.as === 'authFailed'
    // eslint-disable-next-line messages/no-hardcoded-message -- simulated OpenSSH client output, never product text
    ? new MessageError({ key: 'workspace:runtime.errors.ssh.authFailed', params: { target, detail: `${target}: Permission denied (publickey).` } }, 'ssh-auth-failed')
    // A refusal is classified as real SSH output is: not accepting connections (REQ-014).
    // eslint-disable-next-line messages/no-hardcoded-message -- simulated OpenSSH client output, never product text
    : openSshFailure('ssh', target, `ssh: connect to host ${target} port 22: Connection refused`)
}

/** The loopback server's home (inside this app's data folder, per test). */
export function loopbackHome(): string {
  return path.join(app.getPath('userData'), 'e2e-loopback-home')
}

/** Place a stand-in copy in the loopback home: `own` makes the server's own
 *  `<processor>-<hash>` copy, otherwise a set-up `<processor>` copy. */
export async function seedLoopbackCopy(opts: { release: string; contract: number; own: boolean; processor?: string; home?: string }): Promise<string> {
  const processor = opts.processor ?? hostRuntimeTarget() ?? 'linux-x64'
  const folder = opts.own ? `${processor}-0123456789abcdef` : processor
  const dir = path.join(opts.home ?? loopbackHome(), HOME_DIR, 'runtime', opts.release, folder)
  await mkdir(path.join(dir, 'runtime', 'bin'), { recursive: true })
  await writeFile(path.join(dir, 'runtime', 'bin', 'node'), '')
  await chmod(path.join(dir, 'runtime', 'bin', 'node'), 0o755)
  await writeFile(path.join(dir, 'runtime.cjs'), '')
  await writeFile(path.join(dir, CONTRACT_MANIFEST), JSON.stringify({ release: opts.release, contract: opts.contract, features: [...RUNTIME_FEATURES], processor }))
  await writeFile(path.join(dir, '.ok'), opts.release)
  return dir
}

export class E2eLoopbackTransport implements RuntimeTransport {
  readonly kind = 'server'
  private readonly processor: RuntimeTarget | null = hostRuntimeTarget()

  constructor(
    private readonly inner: LocalSubprocessTransport,
    private readonly opts: { runtimeId: string; host: string; home?: string },
  ) {}

  private get home(): string {
    return this.opts.home ?? loopbackHome()
  }

  private exec(cmd: string): Promise<RemoteExecResult> {
    return new Promise((resolve) => {
      const child = spawn('sh', ['-c', cmd], { env: { ...process.env, HOME: this.home }, stdio: 'pipe' })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
      child.once('error', (err) => resolve({ code: 127, stdout, stderr: String(err) }))
      child.once('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    })
  }

  /** A fresh loopback server already has this computer's copy set up, so specs
   *  that just connect need no Set up. */
  private async seedOnce(): Promise<void> {
    if (existsSync(path.join(this.home, HOME_DIR, 'runtime'))) return
    await seedLoopbackCopy({ release: RUNTIME_VERSION, contract: RUNTIME_PROTOCOL_VERSION, own: false, home: this.home })
  }

  async findServerProgram(): Promise<ServerProgramProbe> {
    await takeSlow(this.opts.runtimeId)
    const delayMs = faults.get(this.opts.runtimeId)?.delayMs ?? 0
    const fault = takeFault(this.opts.runtimeId, this.opts.host)
    if (fault) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
      throw fault
    }
    if (!this.processor) throw new MessageError({ key: 'workspace:runtime.errors.install.noBuildForTarget', params: { target: process.platform } })
    await mkdir(this.home, { recursive: true })
    await this.seedOnce()
    const as = forRuntime(probeAs, this.opts.runtimeId)
    const probe = as
      ? await findServerProgramShared(RUNTIME_VERSION, as.processor as RuntimeTarget, (cmd) => this.exec(cmd), { canSupply: as.canSupply, localProcessor: this.processor })
      : await findServerProgramShared(RUNTIME_VERSION, this.processor, (cmd) => this.exec(cmd))
    return { decision: probe.decision, server: probe.server }
  }

  /** Set up: the stand-in set-up copy of this release (the daemon itself is this
   *  app's own extraction). */
  async bootstrap(version: string): Promise<void> {
    await takeSlow(this.opts.runtimeId)
    // The server runs this app's release from now on.
    fakeRelease.delete(this.opts.runtimeId)
    fakeRelease.delete(ANY_RUNTIME)
    // Never a forced re-extract: this app's own daemon runs from that copy.
    await this.inner.bootstrap(version)
    await seedLoopbackCopy({ release: version, contract: RUNTIME_PROTOCOL_VERSION, own: false, home: this.home })
  }

  async uninstall(): Promise<void> {
    const fault = takeFault(this.opts.runtimeId, this.opts.host)
    if (fault) throw fault
    await removeSetUpCopiesShared((cmd) => this.exec(cmd))
  }

  async launch(): Promise<RuntimeChannel> {
    await this.inner.bootstrap(RUNTIME_VERSION)
    const channel = await this.inner.launch()
    const release = forRuntime(fakeRelease, this.opts.runtimeId)
    return release ? withRelease(channel, release) : channel
  }

  dispose(): Promise<void> {
    return this.inner.dispose()
  }
}

/** A slowed link delivers data in pieces this big. */
const LINK_PIECE = 16 * 1024

/** Hands each item on `delayMs()` after it was put in, in order (a link's travel
 *  time: items in flight don't wait for each other). `idle` is true when none waits. */
function delayedQueue<T>(delayMs: () => number, handOn: (item: T) => void, onIdle: () => void): { put(item: T): void; idle(): boolean } {
  const due: Array<{ at: number; item: T }> = []
  let timer: ReturnType<typeof setTimeout> | null = null
  const arm = () => {
    if (timer || due.length === 0) return
    timer = setTimeout(() => {
      timer = null
      const now = Date.now()
      while (due.length > 0 && due[0].at <= now) handOn(due.shift()!.item)
      if (due.length === 0) onIdle()
      arm()
    }, Math.max(0, due[0].at - Date.now()))
  }
  return {
    put(item) {
      const delay = delayMs()
      if (delay <= 0 && due.length === 0) { handOn(item); return }
      due.push({ at: Date.now() + delay, item })
      arm()
    },
    idle: () => due.length === 0,
  }
}

/** The loopback "server" as a joining copy reaches it: local `sh` in place of
 *  SSH, with this runtime's faults and slowness applied when an attempt starts
 *  (its first `open`). */

/** `exec <cmd>` as SSH's remote shell runs it: the channel is the program itself
 *  (killing it ends the program), and a program that isn't there exits 127, as
 *  `sh -c <cmd>` gives. A bare `exec` of a missing file exits 126 in some shells
 *  (macOS's bash 3.2 as `sh`), which would read as a broken launcher instead of
 *  "nobody serves there". */
export function execLikeSsh(cmd: string): string {
  return `set -- ${cmd}; command -v "$1" >/dev/null 2>&1 || { echo "sh: $1: not found" >&2; exit 127; }; exec "$@"`
}

export class LoopbackShell implements RemoteShell {
  private readonly children = new Set<ChildProcessWithoutNullStreams>()

  constructor(private readonly opts: { runtimeId: string; host: string }) {}

  get label(): string {
    return this.opts.host
  }

  private spawnSh(cmd: string): ChildProcessWithoutNullStreams {
    const child = spawn('sh', ['-c', cmd], { env: process.env, stdio: 'pipe' })
    this.children.add(child)
    child.once('close', () => this.children.delete(child))
    return child
  }

  exec(cmd: string): Promise<RemoteExecResult> {
    return new Promise((resolve) => {
      const child = this.spawnSh(cmd)
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
      child.once('error', (err) => resolve({ code: 127, stdout, stderr: String(err) }))
      child.once('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    })
  }

  async open(cmd: string): Promise<RuntimeChannel> {
    await takeSlow(this.opts.runtimeId)
    const delayMs = faults.get(this.opts.runtimeId)?.delayMs ?? 0
    const fault = takeFault(this.opts.runtimeId, this.opts.host)
    if (fault) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
      throw fault
    }
    // exec: the channel is the command itself (the bridge), so killing it ends the bridge.
    const child = this.spawnSh(execLikeSsh(cmd))
    const dataQueue: Buffer[] = []
    const stderrQueue: Buffer[] = []
    let dataListener: ((chunk: Buffer) => void) | null = null
    let stderrListener: ((chunk: Buffer) => void) | null = null
    let closeListener: ((info: { code: number | null }) => void) | null = null
    let closed: { code: number | null } | null = null
    // Server-to-screen data passes through the link: at its rate when slowed, in order,
    // and the close only after the last piece has arrived.
    const link: Buffer[] = []
    let pumping = false
    let exited: { code: number | null } | null = null
    const deliver = (chunk: Buffer) => dataListener ? dataListener(chunk) : dataQueue.push(chunk)
    const finish = () => {
      closed = exited
      closeListener?.(closed!)
    }
    const delay = () => forRuntime(linkDelay, this.opts.runtimeId) ?? 0
    const settled = () => { if (exited && !closed && !pumping && link.length === 0 && arriving.idle()) finish() }
    // Data on its way: it arrives `delay` after it was sent, in order.
    const arriving = delayedQueue<Buffer>(delay, deliver, settled)
    // When the next piece may go: each piece takes its size over the rate, counted
    // from when the one before went, so timer lateness doesn't lower the rate.
    let nextSend = 0
    const pump = async () => {
      if (pumping) return
      pumping = true
      // A link that sat idle starts counting from now; while it pumps, each piece
      // counts from the one before (not from when its timer woke, which is late).
      nextSend = Math.max(Date.now(), nextSend)
      while (link.length > 0) {
        const rate = forRuntime(linkRate, this.opts.runtimeId)
        const chunk = link.shift()!
        if (!rate) { arriving.put(chunk); continue }
        const piece = chunk.subarray(0, LINK_PIECE)
        if (chunk.length > LINK_PIECE) link.unshift(chunk.subarray(LINK_PIECE))
        nextSend += (piece.length / rate) * 1000
        const wait = nextSend - Date.now()
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
        arriving.put(piece)
      }
      pumping = false
      settled()
    }
    child.stdout.on('data', (chunk: Buffer) => {
      if (!pumping && link.length === 0 && !forRuntime(linkRate, this.opts.runtimeId)) { arriving.put(chunk); return }
      link.push(chunk)
      void pump()
    })
    child.stderr.on('data', (chunk: Buffer) => stderrListener ? stderrListener(chunk) : stderrQueue.push(chunk))
    child.once('close', (code) => {
      exited = { code }
      settled()
    })
    child.stdin.on('error', () => { /* the bridge ended first */ })
    // Screen-to-server data takes the same time each way.
    const sending = delayedQueue<string>(delay, (line) => { if (!child.stdin.destroyed) child.stdin.write(line) }, () => {})
    return {
      write: (line) => sending.put(line),
      onData: (cb) => {
        dataListener = cb
        for (const chunk of dataQueue.splice(0)) cb(chunk)
      },
      onStderr: (cb) => {
        stderrListener = cb
        for (const chunk of stderrQueue.splice(0)) cb(chunk)
      },
      onClose: (cb) => {
        closeListener = cb
        if (closed) queueMicrotask(() => cb(closed!))
      },
      kill: () => { try { child.kill() } catch { /* already exited */ } },
    }
  }

  failure(stderr: string): Error {
    return openSshFailure('ssh', this.opts.host, stderr)
  }

  async dispose(): Promise<void> {
    for (const child of this.children) {
      try { child.kill() } catch { /* already exited */ }
    }
    this.children.clear()
  }
}
