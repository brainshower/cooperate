import { WORLD_SETTLE_MS } from '../canvas/worldTransform'
/** A camera sample must remain unchanged for the same interval as the world layer. */
export function createCanvasSettled() {
  let sample = '', changedAt = -Infinity
  return (next: string, animating: boolean, now = performance.now()) => {
    if (sample !== next || animating) { sample = next; changedAt = now }
    return !animating && now - changedAt >= WORLD_SETTLE_MS
  }
}
