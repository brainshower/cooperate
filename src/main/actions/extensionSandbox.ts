// Where extension code runs: action modules, rule hooks, file hooks (document
// parsers and custom connectors) and data upgrades. Node's vm is not a security
// boundary, so the vm context is only the inner wall. The real one is the process:
// each sandbox is a separate Node (Electron run as Node) started with
//   --permission                    no filesystem, child process, worker, addon,
//                                   WASI or inspector access (no --allow-* grant);
//   --disallow-code-generation-from-strings
//                                   the host realm has no eval / new Function, so
//                                   the usual escapes (constructor.constructor) fail;
//   an empty environment and cwd "/";
// and on macOS inside a Seatbelt profile that also denies the network, every file
// write, forking and signals to other processes. Module text, source reads and
// results all pass as messages; the host checks every module path against the
// installed extension and every read against the granted sources.
//
// Starting one costs about 50-60 ms, so a sandbox is kept warm for its extension
// (one job at a time each) and reused only for the same key, never across
// extensions. A sandbox that runs past its time limit is killed.
//
// Memory: what a job leaves behind in a warm sandbox is never all given back, so a
// sandbox is retired once it has grown past RETIRE_MB. A running job is ended by
// the host when its process passes MEMORY_MB: the engine's own limit aborts the
// process, which macOS shows the user as "CoOperate quit unexpectedly", and does
// not count binary buffers. So the engine's limit is only the backstop, set well
// above, except on Windows, where the host can't cheaply measure the process.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, promises as fsp } from 'node:fs'
import path from 'node:path'
import { SANDBOX_PROGRAM } from './sandboxProgram'
import { sourceText } from '../sources/fileSafety'

const SEATBELT = '/usr/bin/sandbox-exec'
const SEATBELT_PROFILE = '(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)(deny signal)'
const IDLE_MS = 20_000
const START_MS = 15_000
const IDLE_PER_KEY = 2
const MEASURED = process.platform !== 'win32'
const MEMORY_MB = 600
const RETIRE_MB = 160
const HEAP_MB = MEASURED ? 2048 : 256
const MEASURE_EVERY_MS = 50

/** The command that starts a sandbox process running `program`. */
export function sandboxLaunch(program: string = SANDBOX_PROGRAM, heapMb = HEAP_MB): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const node = ['--permission', '--disallow-code-generation-from-strings', '--experimental-vm-modules', '--no-warnings', `--max-old-space-size=${heapMb}`, '-e', program]
  const env: NodeJS.ProcessEnv = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}
  if (process.platform === 'darwin' && existsSync(SEATBELT)) return { command: SEATBELT, args: ['-p', SEATBELT_PROFILE, process.execPath, ...node], env }
  return { command: process.execPath, args: node, env }
}

/** A module the job may import, or why not. Checked here, never in the sandbox. */
export interface ImportRules { bareImport: string; outside: string }

export interface SandboxRequest {
  /** Sandboxes are reused only for the same key: the extension's folder, or the upgrade's source. */
  key: string
  /** The job the sandbox program runs (kind 'module' or 'script'). */
  job: Record<string, unknown>
  timeoutMs: number
  /** What is running, for the log: never the user's data. */
  label: string
  /** For module jobs: the extension's real folder and the import messages. */
  root?: string
  imports?: ImportRules
  /** A read the action asked for; answer with reply, or end the job with fail. */
  onRead?: (wire: string, reply: (message: unknown) => void, fail: (error: Error) => void) => void
  errors: { timeout: () => Error; stopped: () => Error; outOfMemory: () => Error }
}

/** What the sandbox program returns: the export's value, or the message it threw. */
export type SandboxResult = { ok: true; value: unknown } | { ok: false; message: string }

interface Sandbox { child: ChildProcess; key: string; idle?: NodeJS.Timeout; ready: Promise<void>; dead: boolean }

const idle = new Map<string, Sandbox[]>()
const live = new Set<Sandbox>()
const exits: Array<NodeJS.Signals | number | null> = []

/** Resident memory of a process in MB, or 0 when it can't be read. */
function memoryOf(pid: number): Promise<number> {
  return new Promise(resolve => execFile('/bin/ps', ['-o', 'rss=', '-p', String(pid)], (error, out) => resolve(error ? 0 : Number(out) / 1024 || 0)))
}

function kill(box: Sandbox): void {
  box.dead = true
  if (box.idle) clearTimeout(box.idle)
  live.delete(box)
  const list = idle.get(box.key)
  if (list) { const at = list.indexOf(box); if (at >= 0) list.splice(at, 1); if (!list.length) idle.delete(box.key) }
  try { box.child.kill('SIGKILL') } catch { /* already gone */ }
}

function start(key: string): Sandbox {
  const { command, args, env } = sandboxLaunch()
  const child = spawn(command, args, { env, cwd: '/', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', windowsHide: true })
  const box: Sandbox = { child, key, dead: false, ready: Promise.resolve() }
  live.add(box)
  box.ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { kill(box); reject(new Error(sourceText({ key: 'sources:sandbox.didNotStart' }))) }, START_MS)
    const onMessage = (message: unknown) => {
      if ((message as { t?: unknown })?.t !== 'ready') return
      clearTimeout(timer); child.off('message', onMessage); resolve()
    }
    child.on('message', onMessage)
    child.once('error', error => { clearTimeout(timer); kill(box); reject(error) })
    child.once('exit', (code, signal) => { exits.push(signal ?? code); if (exits.length > 1000) exits.shift(); clearTimeout(timer); box.dead = true; kill(box); reject(new Error(sourceText({ key: 'sources:sandbox.stoppedWhileStarting' }))) })
  })
  box.ready.catch(() => {})
  return box
}

function acquire(key: string): Sandbox {
  const list = idle.get(key)
  while (list?.length) {
    const box = list.pop()!
    if (!list.length) idle.delete(key)
    if (box.dead) continue
    if (box.idle) clearTimeout(box.idle)
    box.child.ref(); (box.child.channel as { ref?: () => void } | undefined)?.ref?.()
    return box
  }
  return start(key)
}

function release(box: Sandbox): void {
  if (box.dead) return
  const list = idle.get(box.key) ?? []
  if (list.length >= IDLE_PER_KEY) { kill(box); return }
  list.push(box); idle.set(box.key, list)
  box.idle = setTimeout(() => kill(box), IDLE_MS)
  box.idle.unref()
  box.child.unref(); (box.child.channel as { unref?: () => void } | undefined)?.unref?.()
}

async function resolveModule(root: string, rules: ImportRules, spec: unknown, from: unknown): Promise<{ identifier: string; source: string }> {
  if (typeof spec !== 'string' || typeof from !== 'string') throw new Error(rules.outside)
  if (!spec.startsWith('./') && !spec.startsWith('../')) throw new Error(rules.bareImport)
  const file = await fsp.realpath(path.resolve(path.dirname(from), spec))
  const rel = path.relative(root, file)
  if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel) || !/\.m?js$/.test(file)) throw new Error(rules.outside)
  return { identifier: file, source: await fsp.readFile(file, 'utf8') }
}

// The worker threads load this module too, and the log needs Electron, which they don't have:
// the app says where to report.
let reportEnded: (label: string, reason: string) => void = () => {}
/** Where to report a sandbox that was ended early. */
export function reportSandboxEnded(report: typeof reportEnded): void { reportEnded = report }

/** Run one job in a sandbox for its key. Rejects with the request's errors on a timeout or a stop. */
export async function runInSandbox(request: SandboxRequest): Promise<SandboxResult> {
  const box = acquire(request.key)
  try { await box.ready } catch { throw request.errors.stopped() }
  const { child } = box
  return new Promise<SandboxResult>((resolve, reject) => {
    let settled = false
    const settle = (outcome: () => void, keep: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(measuring)
      child.off('message', onMessage)
      child.off('exit', onExit)
      if (keep) release(box); else kill(box)
      outcome()
    }
    const fail = (error: Error) => settle(() => reject(error), false)
    const end = (reason: string, error: () => Error) => {
      if (settled) return
      reportEnded(request.label, reason)
      fail(error())
    }
    let measuring: NodeJS.Timeout | undefined
    const measure = () => {
      measuring = setTimeout(() => {
        if (child.pid === undefined) return
        void memoryOf(child.pid).then(mb => {
          if (settled) return
          if (mb > MEMORY_MB) end(`used ${Math.round(mb)} MB of memory`, request.errors.outOfMemory)
          else measure()
        })
      }, MEASURE_EVERY_MS)
    }
    const post = (message: unknown) => { if (!settled && child.connected) child.send(message as object, error => { if (error) fail(request.errors.stopped()) }) }
    const timer = setTimeout(() => end(`took more than ${request.timeoutMs} ms`, request.errors.timeout), request.timeoutMs)
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      // The engine aborts when its own limit is reached.
      if (signal === 'SIGABRT' || code === 134) end('ran out of memory', request.errors.outOfMemory)
      else end(`its process exited (${signal ?? code})`, request.errors.stopped)
    }
    const onMessage = (message: { t?: unknown; id?: unknown; spec?: unknown; from?: unknown; wire?: unknown; value?: unknown; memoryMb?: unknown }) => {
      if (!message || typeof message !== 'object') return
      if (message.t === 'done') {
        const value = message.value as SandboxResult | undefined
        const keep = typeof message.memoryMb === 'number' && message.memoryMb <= RETIRE_MB
        if (value && value.ok === true) settle(() => resolve({ ok: true, value: value.value }), keep)
        else if (value && value.ok === false && typeof value.message === 'string') settle(() => resolve({ ok: false, message: value.message }), keep)
        else fail(request.errors.stopped())
      } else if (message.t === 'module') {
        const id = message.id
        if (!request.root || !request.imports) { post({ t: 'module', id, error: sourceText({ key: 'sources:sandbox.noImports' }) }); return }
        resolveModule(request.root, request.imports, message.spec, message.from)
          .then(found => post({ t: 'module', id, ...found }), (error: Error) => post({ t: 'module', id, error: String(error.message) }))
      } else if (message.t === 'read') {
        if (!request.onRead || typeof message.wire !== 'string') return
        request.onRead(message.wire, reply => post({ t: 'read', reply }), fail)
      }
    }
    child.on('message', onMessage)
    child.once('exit', onExit)
    post({ t: 'job', job: request.job })
    if (MEASURED) measure()
  })
}

/** How many sandboxes are running for a key (for tests). */
export function liveSandboxes(key: string): number {
  return [...live].filter(box => box.key === key && !box.dead).length
}

/** How each ended sandbox process ended, oldest first (for tests). */
export function sandboxExits(): ReadonlyArray<NodeJS.Signals | number | null> {
  return [...exits]
}

/** Stop every sandbox (tests, and app shutdown). */
export function stopSandboxes(): void {
  for (const box of [...live]) kill(box)
}
