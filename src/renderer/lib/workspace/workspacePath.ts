// Confining a host-API path to its workspace. Moved out of
// useCateHostActionResponder so the media host methods (Video Support REQ-017
// AC6) resolve paths the same way cate.editor.openFile does.
import { useAppStore } from '../../stores/appStore'
import { toAbsolutePath, pathKey } from '../../../shared/pathUtils'
import { parseLocator, formatLocator, panelFilePath } from '../../../shared/runtimeLocator'

// The one helper that names a panel's file for its workspace (REQ-009; Spec §7.5).
export { panelFilePath }

// Extensions address files by a path relative to the workspace root (e.g.
// `cate.editor.openFile('package.json')`). The panel-open path expects an
// ABSOLUTE path — a relative one creates an editor that resolves to nothing and
// renders blank. Resolve against the workspace root (no-op for an already
// absolute path) so the reverse API reuses the exact open behavior the file
// explorer gets.
//
// SECURITY: confine the resolved path to the workspace root. An extension must
// not be able to open arbitrary files on disk (e.g. /etc/hosts, ../../secrets)
// via the reverse API — neither by passing an absolute path that escapes the
// root nor by a relative path that traverses out of it. Returns null when the
// resolved path falls outside the verified root (caller rejects the request).
export function resolveWorkspacePath(workspaceId: string, filePath: string): string | null {
  const rootPath = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)?.rootPath
  if (!rootPath) return null
  // A REMOTE workspace stores rootPath as a locator URI
  // (cate-runtime://<id>/<path>), but cate.workspace.get hands the extension the
  // BARE path. So an extension that round-trips workspace.get and passes back an
  // absolute path lands us here with a bare path to compare against a locator
  // root — the containment check would wrongly reject it. Normalize BOTH sides to
  // the same bare-path form (the runtime-native path) before comparing, then
  // re-attach the locator scheme on the way out so downstream open code still
  // routes to the correct runtime. Local roots have no scheme, so this is a no-op
  // for them (bareRoot === rootPath, runtimeId === 'local').
  const { runtimeId, path: bareRoot } = parseLocator(rootPath)
  // Collapse `.`/`..` segments before checking containment so a traversal like
  // `../../etc/passwd` can't slip past a naive prefix match.
  const normalized = normalizeSegments(toAbsolutePath(filePath, bareRoot))
  const rootKey = pathKey(bareRoot)
  const key = pathKey(normalized)
  if (key !== rootKey && !key.startsWith(rootKey + '/')) return null
  return formatLocator({ runtimeId, path: normalized })
}

/** Resolve `.` / `..` segments in an absolute path WITHOUT touching the fs (this
 *  runs in the renderer, where there's no Node `path`). Mirrors the slash
 *  normalization in shared/pathUtils so the result is comparable via pathKey. */
function normalizeSegments(absPath: string): string {
  const isWindows = /^[A-Za-z]:/.test(absPath) || absPath.includes('\\')
  const norm = absPath.replace(/\\/g, '/')
  const driveMatch = /^([A-Za-z]:)(.*)$/.exec(norm)
  const prefix = driveMatch ? driveMatch[1] : ''
  const body = driveMatch ? driveMatch[2] : norm
  const leadingSlash = body.startsWith('/')
  const out: string[] = []
  for (const seg of body.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') { out.pop(); continue }
    out.push(seg)
  }
  const joined = prefix + (leadingSlash ? '/' : '') + out.join('/')
  return isWindows ? joined.replace(/\//g, '\\') : joined
}
