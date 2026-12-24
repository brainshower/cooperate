// =============================================================================
// Artifacts of a joined workspace, the joining app's side (Remote Works Like
// Local REQ-003): the server's CoOperate keeps the registry and the files, so
// the list, each page and every change of the person's go to its `artifacts`
// service (artifactService.ts asks here first). What comes back is in this
// app's terms: its workspace id, the file as a locator in the joined folder,
// and `open` as this app's own panels show it.
//
// `servedArtifacts(workspaceId)`: null for a workspace whose artifacts are this
// app's own. For a joined one, its requests; each fails plainly while the server
// can't be reached, or when its CoOperate is older (INV-05) — never an empty
// list or a silent nothing (AC5, AC6).
// =============================================================================

import { ARTIFACT_CHANGED } from '../../shared/ipc-channels'
import type { ArtifactChangedPayload, ArtifactSummary, ArtifactViewResult } from '../../shared/artifacts'
import { formatLocator, parseLocator } from '../../shared/runtimeLocator'
import { SERVE_ARTIFACTS_FEATURE } from '../runtime/runtimeContract'
import { runtimes } from '../runtime/runtimeManager'
import { getWorkspaceInfo } from '../workspaceManager'
import { broadcastToAll } from '../windowRegistry'
import { getWindowPanels } from '../windowPanels'
import { SERVE_ARTIFACTS_EVENT } from './artifactsServed'
import { onServedEvent, workspaceOfRuntime } from './joinedServer'
import { asFailure, servedAsk } from './workspaceDataRoute'

export interface JoinedArtifacts {
  list(): Promise<ArtifactSummary[]>
  view(artifactId: string): Promise<ArtifactViewResult>
  /** The changes return a failure as a window's do, never thrown. */
  rename(artifactId: string, label: string): Promise<unknown>
  relocate(artifactId: string, destination: string): Promise<unknown>
  remove(artifactId: string): Promise<unknown>
  setCreatorChat(artifactId: string, actorId: string | null): Promise<unknown>
  sendChanges(artifactId: string, input: { baseline: unknown; data: unknown; note: string | null }): Promise<unknown>
  setSize(artifactId: string, size: { width: number; height: number }): Promise<void>
}

/** Shown in a panel of this app's. */
function openHere(workspaceId: string, artifactId: string): boolean {
  return getWindowPanels().some(panel => panel.workspaceId === workspaceId && panel.type === 'artifact' && panel.artifactId === artifactId)
}

/** The joined server's artifacts for `workspaceId`, or null when this app's own apply. */
export function servedArtifacts(workspaceId: string): JoinedArtifacts | null {
  const ask = servedAsk(workspaceId, SERVE_ARTIFACTS_FEATURE, 'artifacts', 'main:serve.workspaceData.artifactsNeedUpdate')
  if (!ask) return null
  const change = (method: string, args: unknown[]) => ask(method, args).catch(asFailure)
  return {
    async list() {
      const list = await ask('list', [])
      if (!Array.isArray(list)) return []
      return (list as ArtifactSummary[]).map(artifact => ({ ...artifact, open: openHere(workspaceId, artifact.id) }))
    },
    async view(artifactId) {
      const view = await ask('view', [artifactId]) as ArtifactViewResult
      const rootPath = getWorkspaceInfo(workspaceId)?.rootPath
      if (!view?.ok || !rootPath) return view
      // The file as this app opens a file of the joined folder (Open source).
      const runtimeId = parseLocator(rootPath).runtimeId
      return { ...view, artifact: { ...view.artifact, filePath: formatLocator({ runtimeId, path: parseLocator(view.artifact.filePath).path }) } }
    },
    rename: (artifactId, label) => change('rename', [artifactId, label]),
    relocate: (artifactId, destination) => change('relocate', [artifactId, destination]),
    remove: artifactId => change('delete', [artifactId]),
    setCreatorChat: (artifactId, actorId) => change('setCreatorChat', [artifactId, actorId]),
    sendChanges: (artifactId, input) => change('sendChanges', [artifactId, input]),
    async setSize(artifactId, size) { await change('setSize', [artifactId, size]) },
  }
}

/** Once, at startup. */
export function installJoinedArtifacts(): void {
  // Any change on the server, by any screen, its own window or the agent: windows ask again.
  onServedEvent(SERVE_ARTIFACTS_EVENT, (runtimeId, event) => {
    const workspace = workspaceOfRuntime(runtimeId)
    const change = event.args[0] as Partial<ArtifactChangedPayload> | undefined
    if (!workspace || !change) return
    broadcastToAll(ARTIFACT_CHANGED, { workspaceId: workspace.id, id: typeof change.id === 'string' ? change.id : '', ...(change.removed ? { removed: true } : {}) } satisfies ArtifactChangedPayload)
  })
  // A rejoin: every window reads the list again, so nothing stale stays shown.
  runtimes.onConnected(id => {
    const workspace = workspaceOfRuntime(id)
    if (workspace && servedArtifacts(workspace.id)) broadcastToAll(ARTIFACT_CHANGED, { workspaceId: workspace.id, id: '' } satisfies ArtifactChangedPayload)
  })
}
