import { clampScale } from './scale'
export function effectivePanelZoom(zoom: number | undefined, onCanvas: boolean): number {
  return onCanvas ? 1 : clampScale(zoom ?? 1)
}
