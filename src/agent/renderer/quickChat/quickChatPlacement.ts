export interface Frame {
  left: number
  top: number
  width: number
  height: number
  manual?: boolean
}

export function placeQuickChat(previous: Frame[], area: { width:number; height:number; right:number; buttonY:number }): Frame[] {
  const bottom = area.height - 24
  const width = Math.max(300, Math.min(420, area.width - 48))
  const height = Math.max(280, Math.min(600, bottom - 12))
  const clampLeft = (x:number) => Math.max(12, Math.min(x, area.width - width - 24))
  const last = previous.at(-1)
  const left = clampLeft(last?.left ?? area.right + 40)
  const top = last ? last.top + last.height + 30 : Math.max(12, Math.min(area.buttonY - 23, bottom - height))
  const next = { left, top, width, height }
  if (!last || top + height <= bottom) return [...previous, next]

  // A manually positioned panel is an anchor. Only redistribute the automatic
  // stack after it, without growing previously compressed panels.
  const fixed = previous.map(frame => !!frame.manual).lastIndexOf(true)
  const start = fixed < 0 ? 12 : previous[fixed].top + previous[fixed].height + 30
  const stack = [...previous.slice(fixed + 1), next]
  const share = Math.floor((bottom - start - 30 * (stack.length - 1)) / stack.length)
  if (share >= 280) {
    let y = start
    return [...previous.slice(0, fixed + 1), ...stack.map(frame => {
      const h = Math.min(share, frame.height)
      const placed = { ...frame, top:y, height:h }
      y += h + 30
      return placed
    })]
  }
  const y = Math.max(12, Math.min(last.top + 24, bottom - 280))
  return [...previous, { ...next, left:clampLeft(left + 24), top:y, height:Math.max(280, Math.min(height, bottom - y)) }]
}

export function canDrag(target: Element, offsetX: number) {
  if (target.closest('button,input,textarea,select,a,[contenteditable=true],[role=button],[data-resize]')) return false
  if (target.closest('[data-quick-floating] header')) return true
  if (target instanceof HTMLElement && target.offsetWidth > target.clientWidth + 2 && offsetX >= target.clientWidth) return false
  return !Array.from(target.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
}

export function dragCursor(target:Element,offsetX:number,dragging:boolean) {
  const edge = target.closest('[data-resize]')?.getAttribute('data-resize')
  if (edge === 'left' || edge === 'right') return 'ew-resize'
  if (edge === 'top' || edge === 'bottom') return 'ns-resize'
  if (edge === 'corner') return 'nwse-resize'
  return dragging ? 'grabbing' : canDrag(target,offsetX) ? 'grab' : ''
}

/** REQ-034 AC9: a quick chat opened from the key while its window's title bar is
 *  off screen opens at the pointer (16px right of and below it), within the
 *  screen. With the title bar on screen, or the pointer off the canvas area, the
 *  frame is kept. Coordinates are the canvas area's. */
export function openAtPointer(frame: Frame, area: { width:number; height:number; buttonX:number; buttonY:number }, pointer?: { x:number; y:number }): Frame {
  const inside = (x:number, y:number) => x >= 0 && y >= 0 && x <= area.width && y <= area.height
  if (!pointer || inside(area.buttonX, area.buttonY) || !inside(pointer.x, pointer.y)) return frame
  const left = Math.max(12, Math.min(pointer.x + 16, area.width - frame.width - 24))
  const top = Math.max(12, Math.min(pointer.y + 16, area.height - 24 - frame.height))
  return { ...frame, left, top }
}
