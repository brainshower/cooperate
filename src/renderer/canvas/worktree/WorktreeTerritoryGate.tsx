// =============================================================================
// WorktreeTerritoryGate — mounts the terrace layer only when it has something
// to draw (REQ-018, Research §6.4). With the setting on but fewer than two live
// worktrees (or no node tagged into one) the layer used to mount anyway: it
// held a WebGL2 context, subscribed to three stores and, on every pan frame,
// rebuilt empty groups and cleared a full-screen canvas for nothing. The gate
// reads the same membership the layer reads, so the two can never disagree:
// no groups → no layer, no context, `territoryBackend()` = 'none'.
// =============================================================================

import React, { useSyncExternalStore } from 'react'
import WorktreeTerritoryLayer from './WorktreeTerritoryLayer'
import { useWorktreeMembership } from './useWorktreeMembership'
import { subscribeWebGL2, webgl2Available } from './territoryCapability'

interface Props {
  containerWidth: number
  containerHeight: number
}

const WorktreeTerritoryGate: React.FC<Props> = ({ containerWidth, containerHeight }) => {
  const { groups } = useWorktreeMembership()
  // REQ-033: a change in WebGL2 availability (only the test hook can flip it
  // within a window) remounts the layer so it re-picks its backend.
  const webgl2 = useSyncExternalStore(subscribeWebGL2, webgl2Available, webgl2Available)
  if (groups.length === 0) return null
  return <WorktreeTerritoryLayer key={webgl2 ? 'gl' : 'cpu'} containerWidth={containerWidth} containerHeight={containerHeight} />
}

// Not memoized: the membership hook is what re-renders the gate, and the
// props are two numbers.
export default WorktreeTerritoryGate
