// =============================================================================
// The maps of a joined screen's workspace (Remote Works Like Local REQ-002,
// Spec §7.2): the `maps` service. As boardsServed.ts, for maps: the server's
// CoOperate does the work with its own stores and history (INV-04), and the read
// marks are the server's, the same on every screen (AC5).
//
//   - `state(mapId?)`, `readMarks(mapId)`: read.
//   - `op(operation, args)`: a map operation, as a window's; a read operation
//     (`show`, `read`, `search`, …) reads.
//   - `open(path)`, `markRead(request)`, `dismissHandoff(request)` and every other
//     operation: change, so only from the screen in control (INV-06).
//
// Every screen of the workspace gets `SERVE_MAPS_EVENT` with each new map state
// of its workspace (a deleted map comes as `removedMapId`).
// Plain node: the map requests are injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import { hereFrom, inWorkspace } from './servedPaths'

/** The event a screen gets when one of its workspace's maps changed (args: the map state). */
export const SERVE_MAPS_EVENT = 'serve:maps'

/** Map operations that change nothing. */
export const MAP_READ_OPERATIONS: ReadonlySet<string> = new Set(['list', 'show', 'read', 'search', 'changes', 'export', 'history'])

export interface ServedMaps {
  state(workspaceId: string, mapId?: string): Promise<{ workspaceId: string }>
  operation(workspaceId: string, operation: string, args: unknown): Promise<unknown>
  open(workspaceId: string, path: string): Promise<unknown>
  readMarks(workspaceId: string, mapId: string): Promise<unknown>
  markRead(workspaceId: string, request: { mapId: string; node: string; index: number }): Promise<void>
  dismissHandoff(workspaceId: string, request: { mapId: string; cursor: string }): Promise<void>
  /** Told of each workspace's new map state, until the returned stop. */
  subscribe(listener: (state: { workspaceId: string }) => void): () => void
}

export class MapsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

interface Screen {
  maps: ServedMaps
  here(): Promise<{ id: string; rootPath: string }>
  mayChange(): boolean
  /** The folder as the screen names it. */
  screenFolder: string
}

function argsHere(args: unknown, screenFolder: string, workspace: { id: string; rootPath: string }): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const copy = inWorkspace({ ...(args as Record<string, unknown>) }, workspace.id)
  for (const key of ['path', 'at'] as const) {
    if (typeof copy[key] === 'string') copy[key] = hereFrom(screenFolder, workspace.rootPath, copy[key] as string)
  }
  return copy
}

/** The maps service of one screen. */
export function createMapsService({ maps, here, mayChange, screenFolder }: Screen) {
  const refuseUnlessInControl = () => {
    if (!mayChange()) throw new MapsRefusal('not-in-control', englishT('main:serve.notInControl'))
  }
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      const workspace = await here()
      if (method === 'state') return maps.state(workspace.id, typeof args[0] === 'string' && args[0] ? args[0] : undefined)
      if (method === 'readMarks') return maps.readMarks(workspace.id, String(args[0] ?? ''))
      if (method === 'op') {
        const operation = String(args[0] ?? '')
        if (!MAP_READ_OPERATIONS.has(operation)) refuseUnlessInControl()
        return maps.operation(workspace.id, operation, argsHere(args[1], screenFolder, workspace))
      }
      if (method === 'open') {
        refuseUnlessInControl()
        return maps.open(workspace.id, hereFrom(screenFolder, workspace.rootPath, String(args[0] ?? '')) ?? '')
      }
      if (method === 'markRead') {
        refuseUnlessInControl()
        const request = (args[0] ?? {}) as { mapId?: unknown; node?: unknown; index?: unknown }
        return maps.markRead(workspace.id, { mapId: String(request.mapId ?? ''), node: String(request.node ?? ''), index: Number(request.index) })
      }
      if (method === 'dismissHandoff') {
        refuseUnlessInControl()
        const request = (args[0] ?? {}) as { mapId?: unknown; cursor?: unknown }
        return maps.dismissHandoff(workspace.id, { mapId: String(request.mapId ?? ''), cursor: String(request.cursor ?? '') })
      }
      throw new MapsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `maps.${method}` }))
    },
    subscribe(listener: (state: unknown) => void): () => void {
      let workspaceId: string | undefined
      void here().then(workspace => { workspaceId = workspace.id }, () => {})
      return maps.subscribe(state => { if (workspaceId && state.workspaceId === workspaceId) listener(state) })
    },
  }
}
