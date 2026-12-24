import type { PanelType } from '../../shared/types'
export function panelTextScale(type: PanelType, onCanvas: boolean, settings: { tabTextScale: number; canvasTextScale: number }): number {
  return ['cateAgent','document','kanban','map'].includes(type) ? onCanvas ? settings.canvasTextScale : settings.tabTextScale : 1
}
