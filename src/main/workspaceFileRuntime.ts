import { englishT } from '../shared/i18n'
import { parseLocator } from '../shared/runtimeLocator'
import { runtimes } from './runtime/runtimeManager'
import { withFileAccess } from './runtime/withFileAccess'
import { workspaceUsingRoot } from './workspaceManager'
import type { Runtime } from './runtime/types'

/** The runtime for an open workspace's root, with file access bound to that
 *  workspace's scope. Main-process stores that are keyed by root path use this
 *  instead of runtimes.resolve(), whose file ops carry no workspace scope and
 *  are refused by path validation. Throws when no open workspace has the root. */
export function workspaceFileRuntime(rootPath: string): { runtime: Runtime; path: string; workspaceId: string } {
  const workspace = workspaceUsingRoot(rootPath)
  if (!workspace) throw new Error(englishT('main:workspaceFileRuntime.workspaceRootMissing', { root: String(rootPath) }))
  const { runtimeId, path } = parseLocator(rootPath)
  return { runtime: withFileAccess(runtimes.resolve(runtimeId), { scopeId: workspace.id }), path, workspaceId: workspace.id }
}
