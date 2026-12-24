import type { Point } from '../../../shared/types'
import type { RouteCandidate } from '../../lib/canvas/relations/relationGeometry'

/** What the overlay decided for each pulse on screen: the route it chose at launch
 *  (Amendment A1, REQ-022 c3), the windows under a crossing scrim this frame
 *  (REQ-023) and the route's end points this frame (item 2): world units for a
 *  canvas pulse, screen pixels for a voice pulse (`space`). Written by the pulse
 *  layers, read by `relationsSnapshot()` (§7.5). */
export interface PulseFrame { candidate: RouteCandidate; masked: boolean; crossing: string[]; ends?: { from: Point; to: Point }; space?: 'world' | 'screen' }
export const pulseFrames = new Map<string, PulseFrame>()
