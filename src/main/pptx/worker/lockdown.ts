import { englishT } from '../../../shared/i18n'
// PPTX Presentations REQ-002, INV-03, INV-06: the deck worker gives scripts no
// file, process or network access. pptx-ts can itself read and write files
// (writeFile, addImage({ path })) and fetch URLs (addImage({ path: 'https://…' })),
// so the worker replaces those calls before it handles a request. Scripts get
// pictures with readImage, which main checks, and main writes the deck.
// Each worker thread has its own module instances, so this touches nothing
// outside the worker.
//
// One exception: reads inside the app's own code folder stay open. pptx-ts loads
// parts of itself on demand (font measuring, the video play button), and Node's
// module loader reads those files through node:fs. That folder holds only the
// app's code, never a user's files.
import nodePath from 'node:path'

export const LOCKED_MESSAGE = 'Deck scripts have no file or network access. Use readImage(path) for a workspace picture; the deck is saved for you when the script ends.'

function refusal(what: string): Error {
  return Object.assign(new Error(englishT('officeFiles:deckLockdown.unavailable', { name: String(what), detail: String(LOCKED_MESSAGE) })), { code: 'pptx/script-error' })
}

type Methods = Record<string, unknown>
type Fn = (...args: unknown[]) => unknown

/** fs functions that only read, which the module loader uses. */
const READ_ONLY = new Set([
  'readFileSync', 'readFile', 'realpathSync', 'realpath', 'statSync', 'stat', 'lstatSync', 'lstat',
  'existsSync', 'accessSync', 'access', 'readdirSync', 'readdir', 'openSync', 'open',
])

/**
 * open/openSync pass only when opening to read: no flags, 'r'/'rs', or exactly
 * O_RDONLY (0). Any other number may carry a create, truncate or write bit, whose
 * values differ by platform, so it is refused.
 */
const OPENS = new Set(['open', 'openSync'])
export function readOnlyFlags(flags: unknown): boolean {
  if (flags === undefined || flags === null) return true
  if (typeof flags === 'string') return flags === 'r' || flags === 'rs' || flags === 'sr'
  return flags === 0
}

function pathOf(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value instanceof URL) return value.protocol === 'file:' ? decodeURIComponent(value.pathname) : null
  if (value instanceof Uint8Array) return new TextDecoder().decode(value)
  return null
}

/** True when `args[0]` is a path inside `root`. */
export function insideRoot(root: string | undefined, args: unknown[]): boolean {
  if (!root) return false
  const path = pathOf(args[0])
  if (path === null) return false
  const resolved = nodePath.resolve(path)
  return resolved === root || resolved.startsWith(root.endsWith(nodePath.sep) ? root : root + nodePath.sep)
}

/**
 * Every function-valued property refuses (sync ones throw, promise ones reject),
 * except read-only fs calls on a path inside `readableRoot`.
 */
export function lockModule(target: Methods, label: string, kind: 'sync' | 'promise', readableRoot?: string): void {
  for (const key of Object.keys(target)) {
    const original = target[key]
    if (typeof original !== 'function' || /^[A-Z]/.test(key)) continue
    const what = `${label}.${key}`
    const mayRead = READ_ONLY.has(key)
    const opens = OPENS.has(key)
    const locked = function (this: unknown, ...args: unknown[]) {
      // fs.open(path, flags?, mode?, callback?): the flags decide whether it reads.
      // fs.readFile(path, { flag }?): so does an options object's `flag` ('w' would empty the file).
      const options = args[1]
      const flagsRead = opens
        ? readOnlyFlags(typeof options === 'function' ? undefined : options)
        : !(options && typeof options === 'object' && 'flag' in options) || readOnlyFlags((options as { flag?: unknown }).flag)
      if (mayRead && flagsRead && insideRoot(readableRoot, args)) return (original as Fn).apply(this, args)
      if (kind === 'promise') return Promise.reject(refusal(what))
      throw refusal(what)
    }
    // Keep properties such as realpathSync.native, locked the same way.
    for (const prop of Object.keys(original)) {
      const value = (original as unknown as Methods)[prop]
      ;(locked as unknown as Methods)[prop] = typeof value === 'function'
        ? function (this: unknown, ...args: unknown[]) { if (mayRead && insideRoot(readableRoot, args)) return (value as Fn).apply(this, args); throw refusal(`${what}.${prop}`) }
        : value
    }
    try {
      Object.defineProperty(target, key, { configurable: true, writable: true, value: locked })
    } catch { /* a non-configurable property stays; there is none on these modules today */ }
  }
}

export interface LockdownTargets {
  fs: Methods
  fsPromises: Methods
  /** child_process, net, tls, http, https, http2, dgram, dns: nothing in a deck needs them. */
  others: Record<string, Methods>
  global: { fetch?: unknown }
  /** The app's own code folder: read-only fs calls inside it stay open (module loading). */
  readableRoot?: string
}

export function lockDown(targets: LockdownTargets): void {
  // fs.promises is the same object as node:fs/promises; lock it as promises first.
  lockModule(targets.fsPromises, 'fs', 'promise', targets.readableRoot)
  lockModule(targets.fs, 'fs', 'sync', targets.readableRoot)
  for (const [name, target] of Object.entries(targets.others)) lockModule(target, name, 'sync')
  targets.global.fetch = () => Promise.reject(refusal('fetch'))
}

const OTHER_MODULES = ['child_process', 'net', 'tls', 'http', 'https', 'http2', 'dgram', 'dns']

/**
 * Locks this worker thread. Called once every module has loaded, and synced so
 * `import('node:fs/promises')`, which pptx-ts uses, sees the locked functions too.
 * `codeRoot` is the folder holding the app's built code (dist/).
 */
export function lockDownThisThread(codeRoot: string): void {
  const builtin = (process as unknown as { getBuiltinModule(name: string): unknown }).getBuiltinModule
  lockDown({
    fs: builtin('node:fs') as Methods,
    fsPromises: builtin('node:fs/promises') as Methods,
    others: Object.fromEntries(OTHER_MODULES.map(name => [name, builtin(`node:${name}`) as Methods])),
    global: globalThis as { fetch?: unknown },
    readableRoot: nodePath.resolve(codeRoot),
  })
  ;(builtin('node:module') as { syncBuiltinESMExports(): void }).syncBuiltinESMExports()
}
