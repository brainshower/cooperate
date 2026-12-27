import type { ChatView } from '../../shared/types'

const em = { narrow: 30, medium: 36, wide: 44 }
export const widthChoices = ['narrow', 'medium', 'wide', 'full'] as const

// Measure the flex item after the panes have taken their space. Its bounding
// rectangle would include the canvas transform.
export function conversationWidth(area: Pick<HTMLElement, 'clientWidth'>) {
  return area.clientWidth
}

export function readingColumn(available: number, fontSize: number, width: ChatView['width']) {
  const scale = fontSize / 16
  const side = Math.min(52 * scale, Math.max(20 * scale, (available - em.narrow * fontSize) / 2))
  const fills = Math.max(0, available - 2 * side)
  const offered = widthChoices.filter(choice => {
    if (choice === 'medium') return fills > em.narrow * fontSize
    if (choice === 'wide') return fills > em.medium * fontSize
    return true
  })
  const maxComposer = Math.max(0, available - 40 * scale)
  if (width === 'full') {
    return { column: available, composer: maxComposer, fills: available, side: 0, offered }
  }
  const column = Math.min(em[width] * fontSize, fills)
  const composer = Math.max(column, Math.min(320 * scale, maxComposer))
  return { column, composer, fills, side, offered }
}
