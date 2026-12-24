// =============================================================================
// A workspace's folder on this computer, for the stores that read and write its
// data here: boards, maps, artifacts, the voice log (Remote Works Like Local
// INV-04, REQ-007). A workspace whose folder is on another computer has none:
// a joined workspace's data is the server's CoOperate's, asked before any of
// these stores is reached (serve/workspaceDataRoute.ts). This is the one place
// those data paths tell a local folder from another (the REQ-007 guard's
// exceptions list names it).
// =============================================================================

import { isLocalLocator, parseLocator } from '../shared/runtimeLocator'

/** The local folder of the workspace root `rootPath`, or undefined when it is on another computer. */
export function localFolderOf(rootPath: string | undefined): string | undefined {
  if (!rootPath || !isLocalLocator(rootPath)) return undefined
  return parseLocator(rootPath).path
}
