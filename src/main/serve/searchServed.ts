// =============================================================================
// Search of a joined screen's workspace (Remote Works Like Local REQ-004): the
// `search` service. The workspace's files are searched by the server's back end
// already (the screen's runtime is the server's); what only the server's
// CoOperate knows is which folders are boards, maps and extension items, which
// artifacts there are, and the names to put on the hits. The screen asks for
// them here and never reads the workspace's files itself (INV-04). Read only.
//
//   - `boardMapFolders()`, `extensionFolders(options)`, `artifacts()`: the scopes,
//     for the person (as the server's own window searches).
//   - `enrich(result)`: the hits named as the server's own window names them
//     (comment authors, extensions and their kinds).
// Plain node: the scopes are injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'

export interface ServedSearch {
  boardMapFolders(workspaceId: string): Promise<unknown[]>
  extensionFolders(workspaceId: string, options: { includeArchived?: boolean }): Promise<unknown[]>
  artifacts(workspaceId: string): Promise<unknown[]>
  enrich(result: unknown): Promise<unknown>
}

export class SearchRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The search service of one screen: its own workspace only. */
export function createSearchService({ search, here }: { search: ServedSearch; here(): Promise<{ id: string; rootPath: string }> }) {
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'enrich') return search.enrich(args[0])
      const { id } = await here()
      if (method === 'boardMapFolders') return search.boardMapFolders(id)
      if (method === 'extensionFolders') {
        const options = (args[0] ?? {}) as { includeArchived?: unknown }
        return search.extensionFolders(id, options.includeArchived === true ? { includeArchived: true } : {})
      }
      if (method === 'artifacts') return search.artifacts(id)
      throw new SearchRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `search.${method}` }))
    },
  }
}
