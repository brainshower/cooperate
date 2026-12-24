import type { PanelType } from '../../../shared/types'

/** Outline panels are inseparable companions of their editor. This deliberate
 * exception to uniform panel dragging prevents a cross-window orphan state. */
export function canDetachPanel(type: PanelType): boolean {
  return type !== 'outline'
}
