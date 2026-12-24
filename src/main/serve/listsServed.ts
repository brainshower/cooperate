// =============================================================================
// The server's Extensions and External tools lists for a joined screen
// (Always-On Server REQ-026 AC1, AC6; run log Parked 30, option B): the `lists`
// service. Read only: while joined these sections are changed at the server
// itself (adding one can mean a sign-in, Google setup or an import that runs
// there, where nobody may be at the screen).
//
//   - `extensions()`: the installed extensions, ready ones: id, name, icon, when to use.
//   - `externalTools()`: the agent's tools: id, name, icon, on or off, where from.
//
// Only these fields travel: never a tool's keys, headers, environment, command
// or sign-in client (their status stays on the server).
//
// Plain node: the lists are injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import type { ServedExtension, ServedExternalTool } from '../../shared/types'

export interface ServedLists {
  extensions(): Promise<ReadonlyArray<{ id: string; name: string; icon: string | null; whenToUse: string; removed?: boolean; state?: string }>>
  externalTools(): Promise<ReadonlyArray<{ id: string; name: string; icon?: string; enabled: boolean; addedBy?: string; galleryId?: string }>>
}

export class ListsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The lists service of one screen. */
export function createListsService(lists: ServedLists) {
  return {
    async call(method: string, _args: unknown[]): Promise<unknown> {
      if (method === 'extensions') {
        return (await lists.extensions())
          .filter(extension => !extension.removed && (extension.state ?? 'ready') === 'ready')
          .map((extension): ServedExtension => ({ id: extension.id, name: extension.name, icon: extension.icon ?? null, whenToUse: extension.whenToUse }))
      }
      if (method === 'externalTools') {
        return (await lists.externalTools()).map((tool): ServedExternalTool => ({
          id: tool.id, name: tool.name, enabled: tool.enabled,
          ...(tool.icon ? { icon: tool.icon } : {}),
          ...(tool.addedBy ? { addedBy: tool.addedBy } : {}),
          ...(tool.galleryId ? { galleryId: tool.galleryId } : {}),
        }))
      }
      throw new ListsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `lists.${method}` }))
    },
  }
}
