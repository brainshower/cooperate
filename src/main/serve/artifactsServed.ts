// =============================================================================
// The artifacts of a joined screen's workspace (Remote Works Like Local REQ-003,
// Spec §7.2): the `artifacts` service. The server's CoOperate keeps the registry
// and the files (INV-04); the screen asks.
//
//   - `list()`, `view(artifactId)`: read. A view carries the page itself (its
//     ready version's text), so the screen's viewer renders it from the server's
//     folder; its file path is given in the screen's terms (servedPaths.ts).
//   - `rename`, `relocate` (a drag to a folder), `delete`, `setCreatorChat`,
//     `sendChanges`, `setSize`: change, so only from the screen in control
//     (INV-06): another screen gets `not-in-control`.
//
// Every screen of the workspace gets `SERVE_ARTIFACTS_EVENT` with each change of
// its workspace's registry (`{ id, removed? }`, `id: ''` when it loaded), made
// from any screen, the server's own window or the agent.
// Plain node: the artifact service is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import { hereFrom, inWorkspace, thereFrom } from './servedPaths'

/** The event a screen gets when its workspace's artifacts changed (args: `{ workspaceId, id, removed? }`). */
export const SERVE_ARTIFACTS_EVENT = 'serve:artifacts'

export interface ServedArtifacts {
  list(workspaceId: string): Promise<unknown[]>
  view(workspaceId: string, artifactId: string): Promise<unknown>
  rename(workspaceId: string, artifactId: string, label: string): Promise<unknown>
  relocate(workspaceId: string, artifactId: string, destination: string): Promise<unknown>
  remove(workspaceId: string, artifactId: string): Promise<unknown>
  setCreatorChat(workspaceId: string, artifactId: string, actorId: string | null): Promise<unknown>
  sendChanges(workspaceId: string, artifactId: string, input: { baseline: unknown; data: unknown; note: string | null }): Promise<unknown>
  setSize(workspaceId: string, artifactId: string, size: { width: number; height: number }): Promise<void>
  /** Told of each change of any workspace's artifacts, until the returned stop. */
  subscribe(listener: (change: { workspaceId: string; id: string; removed?: true }) => void): () => void
}

export class ArtifactsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

interface Screen {
  artifacts: ServedArtifacts
  here(): Promise<{ id: string; rootPath: string }>
  mayChange(): boolean
  /** The folder as the screen names it. */
  screenFolder: string
}

const CHANGES = new Set(['rename', 'relocate', 'delete', 'setCreatorChat', 'sendChanges', 'setSize'])

/** The artifacts service of one screen. */
export function createArtifactsService({ artifacts, here, mayChange, screenFolder }: Screen) {
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      const workspace = await here()
      if (CHANGES.has(method) && !mayChange()) throw new ArtifactsRefusal('not-in-control', englishT('main:serve.notInControl'))
      const id = String(args[0] ?? '')
      if (method === 'list') return artifacts.list(workspace.id)
      if (method === 'view') {
        const view = await artifacts.view(workspace.id, id) as { ok?: boolean; artifact?: { filePath?: unknown } }
        if (view?.ok && view.artifact && typeof view.artifact.filePath === 'string') {
          return { ...view, artifact: { ...view.artifact, filePath: thereFrom(screenFolder, workspace.rootPath, view.artifact.filePath) } }
        }
        return view
      }
      if (method === 'rename') return artifacts.rename(workspace.id, id, typeof args[1] === 'string' ? args[1] : '')
      if (method === 'relocate') return artifacts.relocate(workspace.id, id, typeof args[1] === 'string' ? hereFrom(screenFolder, workspace.rootPath, args[1]) ?? '' : '')
      if (method === 'delete') return artifacts.remove(workspace.id, id)
      if (method === 'setCreatorChat') return artifacts.setCreatorChat(workspace.id, id, typeof args[1] === 'string' && args[1] ? inWorkspace(args[1], workspace.id) : null)
      if (method === 'sendChanges') {
        const input = (args[1] ?? {}) as { baseline?: unknown; data?: unknown; note?: unknown }
        return artifacts.sendChanges(workspace.id, id, { baseline: input.baseline, data: input.data, note: typeof input.note === 'string' ? input.note : null })
      }
      if (method === 'setSize') {
        const size = (args[1] ?? {}) as { width?: unknown; height?: unknown }
        if (typeof size.width !== 'number' || typeof size.height !== 'number' || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return null
        return artifacts.setSize(workspace.id, id, { width: size.width, height: size.height })
      }
      throw new ArtifactsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `artifacts.${method}` }))
    },
    subscribe(listener: (change: unknown) => void): () => void {
      let workspaceId: string | undefined
      void here().then(workspace => { workspaceId = workspace.id }, () => {})
      return artifacts.subscribe(change => { if (workspaceId && change.workspaceId === workspaceId) listener(change) })
    },
  }
}
