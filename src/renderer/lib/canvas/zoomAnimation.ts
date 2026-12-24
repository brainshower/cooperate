const FRAME_MS_60HZ = 1000 / 60
const ZOOM_EASE_PER_60HZ_FRAME = 0.15

/** The Cmd+Arrow glide's per-60Hz-frame fraction of the remaining distance
 *  (animateViewportTo). The Phase 13 camera move uses the same number so the
 *  two glides feel alike (REQ-014.2). */
export const CAMERA_EASE_PER_60HZ_FRAME = 0.18

/** Time-correct equivalent of applying `perFrame` of the remaining distance
 *  once per 60 Hz frame, for a frame that took `elapsedMs`. */
export function easeForElapsed(perFrame: number, elapsedMs: number): number {
  return 1 - Math.pow(1 - perFrame, Math.max(0, elapsedMs) / FRAME_MS_60HZ)
}

/** Time-correct equivalent of applying a 0.15 lerp once per 60 Hz frame. */
export function zoomEaseForElapsed(elapsedMs: number): number {
  return easeForElapsed(ZOOM_EASE_PER_60HZ_FRAME, elapsedMs)
}

/** Time-correct equivalent of the camera move's 0.18 lerp per 60 Hz frame. */
export function cameraEaseForElapsed(elapsedMs: number): number {
  return easeForElapsed(CAMERA_EASE_PER_60HZ_FRAME, elapsedMs)
}
