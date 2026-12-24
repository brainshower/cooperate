import type { SettingEntry } from './types'
export const globalCanvas = [
  {
    screen: 'global',
    section: 'canvas',
    kind: 'row',
    anchor: 'zoom-speed',
    labelKey: 'settings:canvas.zoomSpeed.label',
    descriptionKey: 'settings:canvas.zoomSpeed.description',
  },
  {
    screen: 'global',
    section: 'canvas',
    kind: 'row',
    anchor: 'snap-to-grid',
    labelKey: 'settings:canvas.snapToGrid.label',
    descriptionKey: 'settings:canvas.snapToGrid.description',
  },
  {
    screen: 'global',
    section: 'canvas',
    kind: 'row',
    anchor: 'auto-focus-largest-visible-panel',
    labelKey: 'settings:canvas.autoFocus.label',
    descriptionKey: 'settings:canvas.autoFocus.description',
  },
  {
    screen: 'global',
    section: 'canvas',
    kind: 'row',
    anchor: 'recommend-where-new-panels-go',
    labelKey: 'settings:canvas.placementPicker.label',
    descriptionKey: 'settings:canvas.placementPicker.description',
  },
] as const satisfies readonly SettingEntry[]
