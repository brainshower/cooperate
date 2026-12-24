// =============================================================================
// Resource locator — encodes WHICH runtime an operation targets inside the
// path/cwd string the renderer already passes around.
//
// A workspace is identified by a single string. For the local machine it stays
// a bare absolute path (e.g. "/Users/anton/proj" or "C:\\proj"), so every
// existing persisted path, test, and default code path keeps meaning exactly
// what it does today. For a non-local runtime the string becomes an opaque
// URI:
//
//     <runtimeLocatorScheme>://<runtimeId>/<absolute-posix-path>
//
// (the scheme is the brand registry's `pinned.runtimeLocatorScheme`)
//
// This is the compact local-path form that lets us route fs/git/terminal operations
// to a remote or WSL runtime WITHOUT threading a new `runtimeId` argument
// through the ~217 preload methods and every renderer call site: the runtime
// rides inside the string, and only a single decode hop at the IPC boundary
// (plus the leaf op) has to care.
// =============================================================================

import { pathKey, toAbsolutePath, toRelativePath } from './pathUtils'
import { BRAND } from './brand'
import { MessageError } from './i18n/messageError'

const SCHEME = `${BRAND.pinned.runtimeLocatorScheme}://`

/** Opaque routing key for a runtime: 'local', 'srv_<id>', 'wsl_<distro>'. */
export type RuntimeId = string

/** The id of the always-present in-process runtime (the local machine). */
export const LOCAL_RUNTIME_ID = 'local'

/** `code` of the error `assertAbsoluteRuntimePath` throws. Its wording is the
 *  resource `common:remoteConnect.pathError`, the same message the connect form
 *  shows under the path field. */
export const ABSOLUTE_RUNTIME_PATH = 'absolute-runtime-path'

export interface ResourceLocator {
  /** Routing key. `LOCAL_RUNTIME_ID` for bare paths. */
  runtimeId: string
  /** Runtime-absolute path. Bare (OS-native) for local; POSIX for remote. */
  path: string
}

// Path components are percent-encoded per segment so spaces / reserved chars
// survive the URI form. `/` separators are preserved (we encode each segment,
// not the whole string).
function encodePath(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/')
}

function decodePath(p: string): string {
  return p.split('/').map(decodeURIComponent).join('/')
}

/** Runtime hosts are POSIX; their workspace roots must be absolute. */
export function isAbsoluteRuntimePath(path: string): boolean {
  return path.startsWith('/')
}

export function assertAbsoluteRuntimePath(path: string): void {
  if (!isAbsoluteRuntimePath(path)) throw new MessageError({ key: 'common:remoteConnect.pathError' }, ABSOLUTE_RUNTIME_PATH)
}

/**
 * Decode a path/cwd string into its runtime + path. A string with no
 * locator scheme is treated as a local path verbatim — this is the
 * implicit-local rule used by every local workspace path.
 */
export function parseLocator(raw: string): ResourceLocator {
  if (typeof raw === 'string' && raw.startsWith(SCHEME)) {
    const rest = raw.slice(SCHEME.length)
    const slash = rest.indexOf('/')
    if (slash === -1) {
      // Authority only, no path component (rare; real locators carry an
      // absolute path). Keep it lossless so it still round-trips.
      return { runtimeId: rest, path: '' }
    }
    return {
      runtimeId: rest.slice(0, slash),
      path: decodePath(rest.slice(slash)),
    }
  }
  return { runtimeId: LOCAL_RUNTIME_ID, path: raw }
}

/**
 * Encode a runtime + path back into a single string. Local runtimes yield
 * the bare path (no scheme), so callers that never touch a remote see exactly
 * the strings they always did.
 */
export function formatLocator(loc: ResourceLocator): string {
  if (loc.runtimeId === LOCAL_RUNTIME_ID) {
    return loc.path
  }
  // An empty path is the existing authority-only representation. Real remote
  // workspace locators carry a path and must keep the absolute-path invariant.
  if (loc.path) assertAbsoluteRuntimePath(loc.path)
  return SCHEME + loc.runtimeId + encodePath(loc.path)
}

/** True iff `raw` addresses the local machine (bare path / local runtime). */
export function isLocalLocator(raw: string): boolean {
  return parseLocator(raw).runtimeId === LOCAL_RUNTIME_ID
}

/** True when a value is explicitly encoded as a non-local runtime locator. */
export function isRuntimeLocator(raw: unknown): boolean {
  return typeof raw === 'string' && raw.startsWith(SCHEME)
}

/** A drive letter or an escaped remote segment should not change workspace membership. */
export function isLocatorUnderRoot(locator: string, root: string | undefined): boolean {
  if (!root) return false
  const candidate = parseLocator(locator)
  const parent = parseLocator(root)
  if (candidate.runtimeId !== parent.runtimeId) return false
  const key = (path: string) => candidate.runtimeId === LOCAL_RUNTIME_ID ? pathKey(path) : path.replace(/\/+$/, '')
  const rootKey = key(parent.path)
  const candidateKey = key(candidate.path)
  return candidateKey === rootKey || candidateKey.startsWith(rootKey + '/')
}

/** Whether two strings name the same file: bare paths compared as written (either
 *  slash), locators by runtime and decoded path, so a segment escaped another way still
 *  matches and a malformed escape matches nothing. */
export function sameLocatedFile(a: string, b: string): boolean {
  if (!isRuntimeLocator(a) && !isRuntimeLocator(b)) return a.replace(/\\/g, '/') === b.replace(/\\/g, '/')
  try {
    const left = parseLocator(a)
    const right = parseLocator(b)
    return left.runtimeId === right.runtimeId && left.path === right.path
  } catch {
    return false
  }
}

/** A panel's file as the workspace's layout names it: relative to the folder when it is
 *  under it. A locator under a locator folder (a joined or remote workspace) is made
 *  relative by its decoded path, so the name holds no escapes and a window on the bare
 *  folder (the server's) opens the same file. Anything else is kept as given. */
export function layoutFilePath(filePath: string, rootPath: string): string {
  if (!isRuntimeLocator(rootPath) || !isRuntimeLocator(filePath)) return toRelativePath(filePath, rootPath)
  try {
    const root = parseLocator(rootPath)
    const file = parseLocator(filePath)
    if (file.runtimeId !== root.runtimeId) return filePath
    const relative = toRelativePath(file.path, root.path)
    return relative === file.path ? filePath : relative
  } catch {
    return filePath
  }
}

/** A panel's file, named for its workspace (Always-On Server Fixes REQ-009 AC3, §7.5):
 *  in a joined or remote workspace, a locator on the workspace's server however the
 *  path came (relative to the root, a bare path on the server, or a locator already),
 *  so every reader reads it there and never from this computer's disk. A local
 *  workspace's path is kept as it is given. */
export function panelFilePath(rootPath: string | undefined, filePath: string): string {
  if (!rootPath || !filePath || isLocalLocator(rootPath) || isRuntimeLocator(filePath)) return filePath
  const { runtimeId, path: bareRoot } = parseLocator(rootPath)
  return formatLocator({ runtimeId, path: toAbsolutePath(filePath, bareRoot) })
}

/** A path as a saved layout keeps it (S2 REQ-022 with Always-On Server Fixes REQ-009):
 *  the server's own name for it. A joined or remote screen's locator on the workspace's
 *  server is kept as its bare path there, the form the server's own window saves, so the
 *  one list every screen of the workspace shares names the file the same way for each of
 *  them. Anything else, every local workspace's path among them, is kept as given. */
export function savedLayoutPath(path: string, rootPath: string | undefined): string {
  if (!path || !rootPath || !isRuntimeLocator(rootPath) || !isRuntimeLocator(path)) return path
  try {
    const root = parseLocator(rootPath)
    const file = parseLocator(path)
    return file.runtimeId === root.runtimeId ? file.path : path
  } catch {
    return path
  }
}

/** A saved layout's path, named for the workspace it loads into. A locator another
 *  screen kept (its own name for the server, as layouts saved before paths were kept bare
 *  hold) is taken as its bare path when that is under the workspace's folder; then a
 *  joined or remote workspace names the file as a locator on its server (panelFilePath),
 *  and a local one keeps the bare path. */
export function loadedLayoutPath(path: string, rootPath: string | undefined): string {
  if (!path || !rootPath) return path
  let bare = path
  if (isRuntimeLocator(path)) {
    try {
      const root = parseLocator(rootPath)
      const file = parseLocator(path)
      if (file.runtimeId === root.runtimeId) return path
      if (!isLocatorUnderRoot(formatLocator({ runtimeId: root.runtimeId, path: file.path }), rootPath)) return path
      bare = file.path
    } catch {
      return path
    }
  }
  return panelFilePath(rootPath, bare)
}
