// =============================================================================
// An old back end for the same folder (Always-On Server REQ-016 AC4). Before
// this release a connecting computer started its own back end on the server
// over SSH: `<home>/<HOME_DIR>/runtime/<release>/<processor>/runtime/bin/node
// …/runtime.cjs --root <folder> --id srv_…`. Such a back end may still be
// running when the server app opens that folder for a join; two back ends on
// one folder would each run their own terminals and agents on it (INV-01), so
// the server app ends the old one first.
//
// Those back ends wrote no record of their own pid, so they are found in the
// process list, and only by all of: the program is a `runtime.cjs` under the
// given program root, its `--root` is the folder, and its `--id` is a
// connecting computer's (`srv_…`). Never by a process name: the app's own back
// end, another folder's back end and anything outside the root are left alone.
// Under test the root is the test's own temporary folder, or nothing is looked
// at at all (`staleBackEndRoot`).
// =============================================================================

import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { HOME_DIR } from '../../shared/brandFolders'

const execFileP = promisify(execFile)

/** E2E: the program root an app copy may end old back ends under (a test's own
 *  temporary folder). Unset under test: nothing is ended. */
export const STALE_BACK_END_ROOT_VARIABLE = 'CATE_E2E_STALE_BACK_END_ROOT'

/** The id prefix a connecting computer gave the back end it started (sub-phase 1
 *  `mintRuntimeId`). */
const CONNECTING_ID = /^srv_[A-Za-z0-9]+$/

type Env = Record<string, string | undefined>

/** Where old back ends ran from: `~/<HOME_DIR>/runtime`. Under the e2e switch or
 *  Vitest only the test's own root, else null (look at nothing). */
export function staleBackEndRoot(env: Env = process.env, homedir: string = os.homedir()): string | null {
  if (env.CATE_E2E === '1' || env.VITEST) return env[STALE_BACK_END_ROOT_VARIABLE] ? path.resolve(env[STALE_BACK_END_ROOT_VARIABLE]!) : null
  return path.join(homedir, HOME_DIR, 'runtime')
}

export interface ListedProcess {
  pid: number
  /** The full command line, as `ps` shows it. */
  args: string
}

export interface BackEndArgs {
  /** The `runtime.cjs` it runs. */
  program: string
  root: string
  id: string
}

/** A back end's program, folder and id from its command line; null when the
 *  line isn't a back end's. Paths may contain spaces, so the line is cut at the
 *  flags, not split into words. */
export function parseBackEndArgs(args: string): BackEndArgs | null {
  const rootAt = args.indexOf(' --root ')
  if (rootAt < 0) return null
  const idAt = args.indexOf(' --id ', rootAt)
  if (idAt < 0) return null
  const head = args.slice(0, rootAt)
  const programAt = head.lastIndexOf(' /')
  if (programAt < 0) return null
  const program = head.slice(programAt + 1)
  if (path.basename(program) !== 'runtime.cjs') return null
  const root = args.slice(rootAt + ' --root '.length, idAt)
  const id = args.slice(idAt + ' --id '.length).split(' ')[0] ?? ''
  if (!root || !id) return null
  return { program, root, id }
}

function real(p: string): string {
  try { return realpathSync(p) } catch { return path.resolve(p) }
}

function inside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child)
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
}

export interface StaleScope {
  /** The folder the server app is opening. */
  folder: string
  /** Where old back ends ran from (`staleBackEndRoot`). */
  programRoot: string
  /** Never ended: this app and its own back end. */
  ownPids?: readonly number[]
}

/** The pids of old back ends for `folder` under `programRoot`. Pure. */
export function findStaleBackEnds(processes: readonly ListedProcess[], scope: StaleScope): number[] {
  const own = new Set([process.pid, ...(scope.ownPids ?? [])])
  const folders = new Set([path.resolve(scope.folder), real(scope.folder)])
  const roots = [path.resolve(scope.programRoot), real(scope.programRoot)]
  const found: number[] = []
  for (const listed of processes) {
    if (!Number.isInteger(listed.pid) || listed.pid <= 1 || own.has(listed.pid)) continue
    const parsed = parseBackEndArgs(listed.args)
    if (!parsed || !CONNECTING_ID.test(parsed.id)) continue
    if (!roots.some(root => inside(parsed.program, root))) continue
    if (!folders.has(path.resolve(parsed.root)) && !folders.has(real(parsed.root))) continue
    found.push(listed.pid)
  }
  return found
}

/** Every process's pid and command line (macOS and Linux `ps`). */
export async function listProcesses(): Promise<ListedProcess[]> {
  const { stdout } = await execFileP('ps', ['-A', '-ww', '-o', 'pid=,args='], { maxBuffer: 16 * 1024 * 1024 })
  const out: ListedProcess[] = []
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (match) out.push({ pid: Number(match[1]), args: match[2]! })
  }
  return out
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

export interface EndStaleOptions extends StaleScope {
  list?: () => Promise<ListedProcess[]>
  kill?: (pid: number, signal: NodeJS.Signals) => void
  isAlive?: (pid: number) => boolean
  /** How long an old back end has to end its terminals after SIGTERM. */
  graceMs?: number
}

/** End the old back ends for the folder: SIGTERM (it ends its terminals and
 *  servers itself), SIGKILL after the grace. Returns the pids it ended. */
export async function endStaleBackEnds(opts: EndStaleOptions): Promise<number[]> {
  const pids = findStaleBackEnds(await (opts.list ?? listProcesses)(), opts)
  if (pids.length === 0) return []
  const kill = opts.kill ?? ((pid, signal) => process.kill(pid, signal))
  const isAlive = opts.isAlive ?? alive
  for (const pid of pids) {
    try { kill(pid, 'SIGTERM') } catch { /* already gone */ }
  }
  const deadline = Date.now() + (opts.graceMs ?? 3_000)
  while (Date.now() < deadline && pids.some(isAlive)) await new Promise(resolve => setTimeout(resolve, 50))
  for (const pid of pids) {
    if (!isAlive(pid)) continue
    try { kill(pid, 'SIGKILL') } catch { /* already gone */ }
  }
  return pids
}
