/** Traverse the display order once. Never steal another view's canvas. */
export function cycleCanvas(order: string[], current: string | undefined, direction: 1 | -1, visible: string[]): string | undefined {
  const start = current ? order.indexOf(current) : -1
  const from = start < 0 && direction < 0 ? 0 : start
  for (let i = 1; i <= order.length; i++) {
    const id = order[(from + i * direction + order.length) % order.length]
    if (id !== current && !visible.includes(id)) return id
  }
  return undefined
}
