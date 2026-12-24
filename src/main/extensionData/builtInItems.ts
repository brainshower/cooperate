// =============================================================================
// Boards, maps and artifacts for `data list` (Extensions REQ-037.3).
//
// `data list` shows everything in a workspace an agent can work with. The data
// layer knows extension items only; this module reads the board and map
// registries and the artifact registry and hands it one row each, as the caller
// may see it: a private board or map the caller cannot read is found (its id
// and name, as `board list` and `map list` give them) but its folder, what it
// holds and when its cards or nodes last changed are not. `updated` is then the
// board's or map's own time, and `open` only says a panel shows it, which
// `panel list` tells every agent already.
// They are worked on with their own tools, as before (INV-10): nothing here
// changes one.
// =============================================================================

import path from 'path'
import type { BoardConfig } from '../../shared/boards'
import type { MapConfig } from '../../shared/maps'
import type { ArtifactSummary } from '../../shared/artifacts'
import type { BuiltInItem, DataCaller } from './types'

interface Dated { updated_at: string; archived_at: string | null }

export interface BuiltInSources {
  /** The workspace folder, or undefined where there are no boards, maps or artifacts (a remote workspace). */
  workspaceRoot(): string | undefined
  boards(): Promise<Array<{ folder: string; storedIn: 'scratch' | 'project-tree'; board: BoardConfig; cards: Dated[] }>>
  maps(): Promise<Array<{ folder: string; storedIn: 'scratch' | 'project-tree'; map: MapConfig; nodes: Dated[] }>>
  artifacts(): Promise<ArtifactSummary[]>
  /** The id of the board or map a panel shows, or of the artifact. */
  isOpen(kind: BuiltInItem['kind'], id: string): boolean
  warn(message: string, error: unknown): void
}

const count = (number: number, one: string, many: string): string => `${number} ${number === 1 ? one : many}`
const newest = (own: string, parts: Dated[]): string => parts.reduce((latest, part) => (part.updated_at > latest ? part.updated_at : latest), own)

/** Whether this caller reads a private board or map, and whether it may change it. The user does both. */
function access(caller: DataCaller, config: Pick<BoardConfig, 'visibility' | 'owner' | 'created_by' | 'participants'>): { readable: boolean; inControl: boolean } {
  if (caller.kind !== 'agent') return { readable: true, inControl: true }
  const member = config.owner === caller.id || config.participants.includes(caller.id)
  return { readable: member || config.visibility === 'workspace' || config.created_by === caller.id, inControl: member }
}

export async function builtInItems(caller: DataCaller, sources: BuiltInSources): Promise<BuiltInItem[]> {
  const root = sources.workspaceRoot()
  if (!root) return []
  const items: BuiltInItem[] = []
  const savedIn = (storedIn: 'scratch' | 'project-tree'): BuiltInItem['savedIn'] => (storedIn === 'scratch' ? 'workspace' : 'folder')
  try {
    for (const { folder, storedIn, board, cards } of await sources.boards()) {
      const { readable, inControl } = access(caller, board)
      items.push({
        id: board.id, name: board.name, kind: 'board', savedIn: savedIn(storedIn), ...(readable ? { path: path.relative(root, folder) } : {}),
        open: sources.isOpen('board', board.id), archived: board.archived_at !== null, inControl, updated: readable ? newest(board.updated_at, cards) : board.updated_at,
        ...(readable ? { holds: count(cards.filter(card => !card.archived_at).length, 'card', 'cards') } : {}),
      })
    }
  } catch (error) { sources.warn('[extension data] boards unavailable for data list', error) }
  try {
    for (const { folder, storedIn, map, nodes } of await sources.maps()) {
      const { readable, inControl } = access(caller, map)
      items.push({
        id: map.id, name: map.name, kind: 'map', savedIn: savedIn(storedIn), ...(readable ? { path: path.relative(root, folder) } : {}),
        open: sources.isOpen('map', map.id), archived: map.archived_at !== null, inControl, updated: readable ? newest(map.updated_at, nodes) : map.updated_at,
        ...(readable ? { holds: count(nodes.filter(node => !node.archived_at).length, 'node', 'nodes') } : {}),
      })
    }
  } catch (error) { sources.warn('[extension data] maps unavailable for data list', error) }
  try {
    for (const artifact of await sources.artifacts()) {
      items.push({
        id: artifact.id, name: artifact.label, kind: 'artifact', savedIn: artifact.kept ? 'folder' : 'workspace', path: artifact.folder,
        open: sources.isOpen('artifact', artifact.id), archived: false,
        // Artifacts have no control to ask for: any agent changes one with the artifact tools.
        inControl: true, updated: artifact.updatedAt,
      })
    }
  } catch (error) { sources.warn('[extension data] artifacts unavailable for data list', error) }
  return items
}
