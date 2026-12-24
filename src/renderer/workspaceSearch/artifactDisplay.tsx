// How an artifact search result is shown (Artifacts Build Spec C-15, REQ-027):
// the artifact glyph in its colour and the label. No path, no location and no
// snippet: an artifact is found by its label only (INV-05).
import React from 'react'
import { PANEL_ICONS } from '../panels/panelIcons'
import type { WorkspaceSearchHit } from '../../shared/workspaceSearch'

/** The `data-item-kind` an artifact row carries, beside board, map and chat kinds. */
export const ARTIFACT_ROW_KIND = 'artifact'

export function ArtifactIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  const Icon = PANEL_ICONS.artifact
  return <Icon size={size} aria-hidden="true" data-item-icon="artifact" style={{ color: 'var(--panel-artifact)' }} />
}

/** What groups hits into one result row: the file, or the artifact. An
 *  artifact hit has no path, so each is its own row, keyed by its id. */
export function hitGroupKey(hit: WorkspaceSearchHit): string {
  return hit.artifact ? `artifact:${hit.artifact.id}` : hit.path
}

/** The hits with each artifact's current label, so a rename shows in results
 *  already on screen (REQ-019.2). The same array comes back when nothing changed. */
export function withCurrentArtifactLabels(hits: WorkspaceSearchHit[], labels: Record<string, string> | undefined): WorkspaceSearchHit[] {
  if (!labels || !hits.some(hit => hit.artifact && labels[hit.artifact.id] !== undefined && labels[hit.artifact.id] !== hit.artifact.label)) return hits
  return hits.map(hit => hit.artifact && labels[hit.artifact.id] !== undefined ? { ...hit, artifact: { ...hit.artifact, label: labels[hit.artifact.id] } } : hit)
}
