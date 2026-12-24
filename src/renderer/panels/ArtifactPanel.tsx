import type { PanelProps } from './types'
import { ArtifactViewer } from '../artifacts/ArtifactViewer'

export default function ArtifactPanel({ workspaceId, panelId, nodeId, artifactId }: PanelProps & { artifactId?: string }) {
  return <ArtifactViewer workspaceId={workspaceId} panelId={panelId} nodeId={nodeId} artifactId={artifactId} />
}
