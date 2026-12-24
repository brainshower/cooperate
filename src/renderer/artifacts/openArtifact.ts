// =============================================================================
// Opening a viewer (Requirements REQ-008, REQ-009, REQ-010.6). An agent opens
// beside its chat or terminal, or reuses an existing viewer, while preserving
// the user's focus. The user's own open brings the viewer forward.
// =============================================================================

import type { ArtifactOpenedPayload } from '../../shared/artifacts'
import { useAppStore } from '../stores/appStore'
import { getActivePanelId } from '../lib/activePanel'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { resolvePanelLocation, revealPanel } from '../lib/workspace/panelReveal'
import { placementBesideOrigin, resolveOriginPanel } from '../lib/workspace/besideOrigin'
import { useArtifactListStore } from './artifactList'

/** A panel showing this artifact, in this window or another. */
export function findArtifactPanel(workspaceId: string, artifactId: string): string | undefined {
  const workspace = useAppStore.getState().workspaces.find(item => item.id === workspaceId)
  const local = Object.values(workspace?.panels ?? {}).filter(panel => panel.type === 'artifact' && panel.artifactId === artifactId)
  // A viewer placed on a canvas or in a tab wins over a record left without a place.
  const placed = local.find(panel => resolvePanelLocation(workspaceId, panel.id))
  if (placed) return placed.id
  // The cross-window list also holds this window's own panels, a moment
  // behind; only another window's viewer counts here.
  let own: number | undefined
  try { own = window.electronAPI.contextWindowId() } catch { own = undefined }
  return useWindowPanelStore.getState().panels.find(panel => panel.workspaceId === workspaceId && panel.type === 'artifact'
    && panel.artifactId === artifactId && (own === undefined || panel.ownerWindowId !== own))?.panelId
}

export async function openArtifactPanel(payload: ArtifactOpenedPayload, background = false): Promise<string | null> {
  const { workspaceId, artifactId } = payload
  const existing = findArtifactPanel(workspaceId, artifactId)
  // A record of a viewer that has just closed may linger; then open a new one.
  if (existing && (background || await revealPanel(workspaceId, existing).catch(() => false))) return existing
  const origin = await resolveOriginPanel(workspaceId, payload.panelId ?? payload.placementGroupId, payload.actorId)
    ?? await resolveOriginPanel(workspaceId, payload.placementGroupId)
  const placement = placementBesideOrigin(workspaceId, origin, 'artifact', payload.size)
  return useAppStore.getState().createArtifact(workspaceId, artifactId, undefined, placement) || null
}

/** The user opens an artifact (a chat card, Resources, the Navigator, search):
 *  focused if a viewer already shows it, otherwise opened beside `originPanelId`
 *  (the chat it was clicked in, or the chat in use) at the size the user last
 *  gave it (REQ-007.4). A deleted artifact opens too: its viewer says so. */
export async function openArtifact(workspaceId: string, artifactId: string, originPanelId?: string): Promise<string | null> {
  const view = await window.electronAPI.artifactView({ workspaceId, artifactId }).catch(() => null)
  const already = findArtifactPanel(workspaceId, artifactId)
  const panelId = await openArtifactPanel({ workspaceId, artifactId, panelId: originPanelId ?? currentChatPanel(workspaceId), size: view?.ok ? view.artifact.size : null })
  // A deleted artifact's viewer has nothing to read its name from: it takes the
  // last label this window saw, so the header and tab say which one is gone.
  const lastLabel = view?.ok ? undefined : useArtifactListStore.getState().labels[workspaceId]?.[artifactId]
  if (panelId && lastLabel && panelId !== already) useAppStore.getState().updatePanelTitle(workspaceId, panelId, lastLabel)
  // An agent's open never takes focus; the user's own click shows what it opened.
  if (panelId) await revealPanel(workspaceId, panelId, { retry: true }).catch(() => false)
  return panelId
}

/** The chat the user is in, when the active panel is one: an artifact opened
 *  from a list lands beside it. Anything else leaves the usual placement
 *  (the canvas in view, or a tab when there is none). */
function currentChatPanel(workspaceId: string): string | undefined {
  const active = getActivePanelId()
  const panel = active ? useAppStore.getState().workspaces.find(item => item.id === workspaceId)?.panels[active] : undefined
  return panel?.type === 'cateAgent' ? panel.id : undefined
}
