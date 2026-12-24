import type { ChatView } from '../../shared/types'

const em = { narrow: 30, medium: 36, wide: 44 }
const choices = ['narrow', 'medium', 'wide'] as const

// Measure the flex item after the panes have taken their space. Its bounding
// rectangle would include the canvas transform.
export function conversationWidth(area: Pick<HTMLElement, 'clientWidth'>) {
  return area.clientWidth
}

export function readingColumn(available: number, fontSize: number, width: ChatView['width']) {
  const scale = fontSize / 16
  const side = Math.min(52 * scale, Math.max(20 * scale, (available - em.narrow * fontSize) / 2))
  const fills = Math.max(0, available - 2 * side)
  const column = Math.min(em[width] * fontSize, fills)
  const composer = Math.max(column, Math.min(320 * scale, Math.max(0, available - 40 * scale)))
  const offered = fills <= em.narrow * fontSize ? [] : fills <= em.medium * fontSize ? choices.slice(0, 2) : choices
  return { column, composer, fills, side, offered }
}
