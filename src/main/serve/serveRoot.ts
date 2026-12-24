// =============================================================================
// The serve folder: where the server app keeps what a joining app looks for —
// the join socket, the info file beside it (socket path, pid, server identity,
// release, join contract) and the server identity (Always-On Server
// Requirements §7.2, "Where it lives").
//
// It is `~/<HOME_DIR>/serve` by default and `CATE_SERVE_ROOT` when set. Tests
// set it per app copy and never use the real one (INV-13): under the e2e switch
// or Vitest an unset root is an error, not a fall-back to the home folder.
//
// Pure path arithmetic: nothing here creates a folder or a socket.
// =============================================================================

import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { HOME_DIR } from '../../shared/brandFolders'
import { BRAND } from '../../shared/brand'
import { englishT } from '../../shared/i18n'

/** The variable that moves the serve folder (tests, app-driver copies): a developer
 *  and test switch, so it keeps the old prefix (brand-residue-allow.json). */
export const SERVE_ROOT_VARIABLE = 'CATE_SERVE_ROOT'

/** The longest Unix-domain socket path, in bytes, that works on macOS
 *  (`sun_path` is 104 bytes with the terminating NUL) and so on Linux (108). */
export const SOCKET_PATH_MAX_BYTES = 103

type Env = Record<string, string | undefined>

/** True in a test process: the app under e2e (`CATE_E2E=1`) or a Vitest worker. */
function underTest(env: Env): boolean {
  return env.CATE_E2E === '1' || !!env.VITEST
}

/** The serve folder for this app copy. Throws under test when `CATE_SERVE_ROOT`
 *  is unset, so no test can reach the real `~/<HOME_DIR>/serve`. */
export function serveRoot(env: Env = process.env, homedir: string = os.homedir()): string {
  const configured = env[SERVE_ROOT_VARIABLE]
  if (configured) return path.resolve(configured)
  if (underTest(env)) throw new Error(englishT('main:serve.testRootUnset', { variable: SERVE_ROOT_VARIABLE }))
  return path.join(homedir, HOME_DIR, 'serve')
}

/** A server id becomes a file name: no separators, no dot-only names. */
const SERVER_ID = /^(?!\.+$)[A-Za-z0-9._-]+$/

/** The folder outside the serve root that holds a socket whose path would be too
 *  long inside it: named from a hash of the root, so the same root always maps to
 *  the same folder (and a test can find and remove it). */
export function shortSocketDir(root: string, base: string): string {
  const hash = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 12)
  return path.join(base, `${BRAND.pinned.cliCommand}-serve-${hash}`)
}

/**
 * Where the server with `serverId` listens: `<root>/<id>.sock` when that path fits
 * the Unix socket limit, else `<tmp>/<brand>-serve-<hash of root>/<id>.sock` (the
 * temp folder first, then `/tmp`, which is shorter than macOS's per-user temp
 * folder). The socket can therefore live outside the serve root; the info file in
 * the serve root is always the pointer a joining app reads to find it.
 */
export function serveSocketPath(serverId: string, opts: {
  root?: string
  tmpdir?: string
  platform?: NodeJS.Platform
} = {}): string {
  if (!SERVER_ID.test(serverId)) throw new Error(englishT('main:serve.badServerId', { id: serverId }))
  const root = opts.root ?? serveRoot()
  const file = `${serverId}.sock`
  const fits = (candidate: string) => Buffer.byteLength(candidate) <= SOCKET_PATH_MAX_BYTES
  const inRoot = path.join(root, file)
  if (fits(inRoot)) return inRoot
  const bases = [opts.tmpdir ?? os.tmpdir()]
  if ((opts.platform ?? process.platform) !== 'win32' && !bases.includes('/tmp')) bases.push('/tmp')
  for (const base of bases) {
    const candidate = path.join(shortSocketDir(root, base), file)
    if (fits(candidate)) return candidate
  }
  throw new Error(englishT('main:serve.socketPathTooLong', { id: serverId, limit: SOCKET_PATH_MAX_BYTES }))
}
