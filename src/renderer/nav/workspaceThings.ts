// =============================================================================
// What the user made in a workspace, as Files and Changes show it: every
// artifact and every extension item, each one entry however many files it
// holds. One not yet in a workspace folder (still under .cooperate/) is unfiled;
// one in a folder is filed there, and from then on is a file like any other.
// An archived item is left out: Open… still finds it.
// =============================================================================

import { useEffect, useMemo, useState } from 'react'
import type { ArtifactSummary } from '../../shared/artifacts'
import type { ExtensionItemView } from '../../shared/extensionData'
import { useArtifacts } from '../artifacts/artifactList'
import { useExtensionItems } from '../extensions/extensionItemList'
import type { BoardListEntry } from '../../shared/boards'
import type { MapListEntry } from '../../shared/maps'
import { startResourceRequest } from '../shared/resourceRequest'

export interface Thing {
  kind: 'item' | 'artifact' | 'board' | 'map'
  id: string
  name: string
  /** Its folder, relative to the workspace. */
  folder: string
  /** In a workspace folder (kept), not under .cooperate/. */
  filed: boolean
  /** Its folder is gone. */
  missing: boolean
  /** An item's extension and its kind there. */
  extensionId?: string
  itemKind?: string
  /** The artifact itself, for its actions. */
  artifact?: ArtifactSummary
  /** A native tool's current visibility, available for registered tools. */
  visibility?: BoardListEntry['visibility']
}

export function isFolderTool(thing: Pick<Thing, 'kind'>): thing is { kind: 'map' | 'board' } {
  return thing.kind === 'map' || thing.kind === 'board'
}

export function thingsOf(items: ExtensionItemView[], artifacts: ArtifactSummary[]): Thing[] {
  return [
    ...items.filter(item => !item.archived).map((item): Thing => ({
      kind: 'item', id: item.id, name: item.name, folder: item.path, filed: item.savedIn === 'folder', missing: item.missing,
      extensionId: item.extension, itemKind: item.kind,
    })),
    ...artifacts.map((artifact): Thing => ({
      kind: 'artifact', id: artifact.id, name: artifact.label, folder: artifact.folder, filed: artifact.kept, missing: !!artifact.missing, artifact,
    })),
  ]
}

const trimSlashes = (path: string) => path.replace(/^\/+|\/+$/g, '')

/** A workspace-relative folder as the tree names it: `<root>/<folder>`. */
export function thingPath(rootPath: string, folder: string): string {
  return `${rootPath.replace(/\/+$/, '')}/${trimSlashes(folder)}`
}

export interface ThingsByPlace {
  /** Not yet in a workspace folder, by name. */
  unfiled: Thing[]
  /** Every thing, filed or not, by the tree path of its folder. */
  byPath: Map<string, Thing>
}

const byName = (a: Thing, b: Thing) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)

export function thingsByPlace(rootPath: string, things: Thing[]): ThingsByPlace {
  const byPath = new Map<string, Thing>()
  for (const thing of things) if (trimSlashes(thing.folder)) byPath.set(thingPath(rootPath, thing.folder), thing)
  return { unfiled: things.filter(thing => !thing.filed).sort(byName), byPath }
}

/** The workspace's artifacts and items, placed. */
export function useWorkspaceThings(workspaceId: string, rootPath: string): ThingsByPlace & { things: Thing[] } {
  const { items } = useExtensionItems(rootPath ? workspaceId : '')
  const { artifacts } = useArtifacts(rootPath ? workspaceId : '')
  return useMemo(() => {
    const things = thingsOf(items, artifacts)
    return { things, ...thingsByPlace(rootPath, things) }
  }, [items, artifacts, rootPath])
}

type FolderToolRecord = Pick<BoardListEntry | MapListEntry, 'id' | 'name' | 'archived_at' | 'visibility'> & {
  path?: string
  class?: 'scratch' | 'project-tree'
}

const NO_FOLDER_TOOLS: Thing[] = []

function toolThings(kind: 'board' | 'map', records: FolderToolRecord[]): Thing[] {
  return records.flatMap(record => record.path && !record.archived_at ? [{
    kind, id: record.id, name: record.name, folder: record.path, filed: record.class === 'project-tree', missing: false,
    visibility: record.visibility,
  }] : [])
}

/** Use the lightweight tool lists on entry and take updates from existing broadcasts. */
export function useWorkspaceFolderTools(workspaceId: string, enabled: boolean): Thing[] {
  const [catalog, setCatalog] = useState<{ workspaceId: string; things: Thing[] } | null>(null)
  useEffect(() => {
    const api = window.electronAPI
    if (!enabled || !api) return
    let sawBoards = false
    const changedMaps = new Set<string>()
    const update = (change: (previous: Thing[]) => Thing[]) => setCatalog(current => {
      const previous = current?.workspaceId === workspaceId ? current.things : NO_FOLDER_TOOLS
      const things = change(previous)
      if (current?.workspaceId === workspaceId && previous.length === things.length && previous.every((entry, i) => {
        const next = things[i]
        return entry.id === next.id && entry.kind === next.kind && entry.name === next.name && entry.folder === next.folder
          && entry.filed === next.filed && entry.visibility === next.visibility
      })) return current
      return { workspaceId, things }
    })
    const stopBoards = api.onBoardState?.(payload => {
      if (payload.workspaceId !== workspaceId) return
      sawBoards = true
      const boards = toolThings('board', payload.boards.map(({ board }) => board))
      update(previous => [...boards, ...previous.filter(thing => thing.kind === 'map')])
    })
    const stopMaps = api.onMapState?.(payload => {
      if (payload.workspaceId !== workspaceId) return
      const changed = new Set(Object.keys(payload.maps))
      if (payload.removedMapId) changed.add(payload.removedMapId)
      for (const id of changed) changedMaps.add(id)
      const maps = toolThings('map', Object.values(payload.maps).map(({ map }) => map))
      update(previous => [...previous.filter(thing => thing.kind !== 'map' || !changed.has(thing.id)), ...maps])
    })
    const loadBoards = typeof api.boardOp === 'function' ? startResourceRequest('board', workspaceId, async () =>
      await api.boardOp({ workspaceId, operation: 'list', args: {} }) as { boards?: BoardListEntry[] }, result => {
      if (!sawBoards && result.boards) {
        const boards = toolThings('board', result.boards)
        update(previous => [...boards, ...previous.filter(thing => thing.kind === 'map')])
      }
    }) : undefined
    const loadMaps = typeof api.mapOp === 'function' ? startResourceRequest('map', workspaceId, async () =>
      await api.mapOp({ workspaceId, operation: 'list', args: {} }) as { maps?: MapListEntry[] }, result => {
      if (result.maps) {
        const maps = toolThings('map', result.maps.filter(record => !changedMaps.has(record.id)))
        update(previous => [...previous.filter(thing => thing.kind !== 'map' || changedMaps.has(thing.id)), ...maps])
      }
    }) : undefined
    return () => { stopMaps?.(); stopBoards?.(); loadMaps?.(); loadBoards?.() }
  }, [workspaceId, enabled])
  return enabled && catalog?.workspaceId === workspaceId ? catalog.things : NO_FOLDER_TOOLS
}
