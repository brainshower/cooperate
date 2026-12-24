/** Settings and panel zoom share a 50–200% range in ten-percent steps. */
export function clampScale(value:number):number {
  return Math.round(Math.min(2,Math.max(.5,Number.isFinite(value)?value:1))*10)/10
}
export function stepScale(value:number,direction:1|-1):number {
  return clampScale(value+direction*.1)
}
/** How a scale reads on screen: 1.2 → "120%". */
export function scalePercent(value:number):string {
  return `${Math.round(value*100)}%`
}
