import { creationAction } from '../lib/menuKeys'
import { resolveScope } from '../../shared/arrangeScope'
import { fitTarget } from '../../shared/canvasSections'
import type { NativeContextMenuItem as Item } from '../../shared/electron-api'
import { t } from '../../shared/i18n'
import { shortcutLabel } from '../../shared/i18n/labels'
import { ACTIVE_TOOLS } from '../../shared/toolManifest'
import type { CanvasStore } from '../stores/canvasStore'
import { accelerator, arrangementItems, canCreate, label, observing } from './sectionCommands'

function groups(...parts: Item[][]): Item[] {
  const items: Item[] = []
  for (const part of parts) {
    if (!part.length) continue
    if (items.length) items.push({ type: 'separator' })
    items.push(...part)
  }
  return items
}

export function canvasMenuItems(
  state: CanvasStore,
  selectionOnly: boolean,
  pointer: string | null,
  panels: Item[],
  tools: Item[],
): Item[] {
  const multiple = state.selection.length > 1
  const selection: Item[] = []
  const canvas: Item[] = []
  const zoom: Item[] = []
  if (canCreate(state)) selection.push({ id: 'create-section', label: label('create') })
  // Selecting every window across sections can resolve to a whole-canvas
  // arrangement. Only the background menu may offer that confirmation flow.
  const scope = resolveScope(state, { pointer })
  if (scope.selection) selection.push(...arrangementItems(state, { pointer }))
  if (state.selection.length) zoom.push({ id: 'zoom-selection', label: label('zoomSelection') })
  if (selectionOnly) return groups(selection, zoom)

  if (!scope.selection) canvas.push(...arrangementItems(state, { pointer }))
  if (fitTarget(state)) {
    canvas.push({ id: 'fit-section', label: shortcutLabel('fitToContents'), accelerator: accelerator('fitToContents'), enabled: !observing() })
  }
  if (pointer) canvas.push({ id: 'zoom-section', label: label('zoom') })
  canvas.push({ id: 'zoom-to-fit', label: shortcutLabel('zoomToFit'), accelerator: accelerator('zoomToFit') })

  const newToolLabels = new Map([
    ['tool:board:new', t('common:commandPalette.newBoard')],
    ['tool:map:new', t('common:commandPalette.newMap')],
  ])
  const creation = panels.map(item => {
    const action = item.id?.startsWith('new-') && creationAction(item.id.slice(4))
    return action ? { ...item, accelerator: accelerator(action) } : item
  })
  const builtInTools: Item[] = []
  // ToolCreation lists the built-in tools first, followed by ready extensions.
  for (const tool of tools.slice(0, ACTIVE_TOOLS.length)) {
    const remaining = tool.submenu?.filter(item => {
      const label = item.id && newToolLabels.get(item.id)
      if (!label) return true
      creation.push({ ...item, label })
      return false
    })
    if (remaining?.length) builtInTools.push({ ...tool, submenu: remaining })
  }
  const submenu = groups(builtInTools, tools.slice(ACTIVE_TOOLS.length))
  const apps = submenu.length ? [{ label: t('canvas:contextMenu.appsAndExtensions'), submenu }] : []
  return multiple
    ? groups([...selection, ...zoom], canvas, creation, apps)
    : groups(creation, apps, [...selection, ...zoom], canvas)
}
