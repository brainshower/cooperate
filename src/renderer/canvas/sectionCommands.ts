import { planLayout, layouts, type Layout } from '../../shared/arrangeLayout'
import { resolveScope, type Context } from '../../shared/arrangeScope'
import { containsRect, rectsOverlap, restingRect, sameRect } from '../../shared/canvasGeometry'
import { accelerator } from '../lib/menuKeys'
import { relatedEdges } from './smartArrange'
import type { StoreApi } from 'zustand'
import type { CanvasStore } from '../stores/canvasStore'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { CanvasSection, Rect } from '../../shared/types'
import {
  type Scene,
  translated,
  SECTION_COLORS,
  fitTarget,
  limitSectionName,
  owner,
  paddedBounds,
  replaceSection,
  restoreSections,
  sectionRect,
  sectionInterior,
  memberOverflow,
  SECTION_EPSILON,
} from '../../shared/canvasSections'
import { t } from '../../shared/i18n'
import { shortcutLabel } from '../../shared/i18n/labels'
import { thisWindowWorkspaceId, watchingWorkspace } from '../lib/workspace/workspaceControl'
import { CANVAS_WARNING_HOLD_MS, showTransientNotice } from '../ui/transientNoticeStore'
import { frameTarget } from '../stores/canvas/focusFraming'
import { recordContextMenu } from '../lib/contextMenuDiagnostics'
import { getDefaultSession } from '../drag/session'
import { logSectionRefusal } from '../lib/workspace/liveLayoutState'
import { windowTitle } from './windowTitles'

export type CanvasApi = StoreApi<CanvasStore>
type SectionKey = keyof (typeof import('../../shared/i18n/locales/en/canvas.json'))['section']
export const label = (key: SectionKey) => t(`canvas:section.${key}` as const)
/** A canvas warning; a window name in its text gives way first. */
export function notice(lead: string, leadName?: string) {
  showTransientNotice({ state: 'warning', lead, text: lead, holdMs: CANVAS_WARNING_HOLD_MS, ...(leadName ? { leadName } : {}) })
}
export const observing = () => watchingWorkspace(thisWindowWorkspaceId())

export function commitSectionDrag(api: CanvasApi, start: CanvasStore, next: Scene, section: CanvasSection) {
  const now = api.getState()
  const target = next.sections.find(s => s.id === section.id)
  if (!target || JSON.stringify(target.bounds) === JSON.stringify(section.bounds)) return false
  const stale = () => {
    reportRefusal(api, target, section, { reason: 'layout-changed', startRevision: start.sharedRevision })
    notice(t('canvas:layoutConflict'))
    return false
  }
  if (now.sections !== start.sections || now.sharedRevision !== start.sharedRevision) return stale()
  if (now.nodes === start.nodes) return applySectionEdit(api, next.sections, next.nodes)

  // A focus or tab change replaces the node map without moving any windows.
  // Keep the live records, but never apply a preview over a changed layout.
  if (Object.keys(start.nodes).length !== Object.keys(now.nodes).length) return stale()
  for (const [id, before] of Object.entries(start.nodes)) {
    const current = now.nodes[id]
    if (!current || current.isPinned !== before.isPinned ||
      (current.animationState === 'exiting') !== (before.animationState === 'exiting') ||
      !sameRect(restingRect(before), restingRect(current))) return stale()
  }
  // Resizing only changes the frame. A move carries each member by the
  // actual preview delta, including any correction for a nearby obstacle.
  if (next.nodes === start.nodes) return applySectionEdit(api, next.sections, now.nodes)
  const nodes = { ...now.nodes }
  const dx = target.bounds.x - section.bounds.x
  const dy = target.bounds.y - section.bounds.y
  for (const id of section.memberNodeIds) nodes[id] = translated(nodes[id], dx, dy)
  return applySectionEdit(api, next.sections, nodes)
}

export function applySectionEdit(
  api: CanvasApi,
  sections: CanvasSection[],
  nodes = api.getState().nodes,
  activeSectionId = api.getState().activeSectionId,
) {
  const s = api.getState()
  if (observing()) return false
  // The proposal must already be valid as it stands: any section dropped or
  // normalized (a duplicate owner, an intruding window) refuses the edit (INV-02).
  if (JSON.stringify(restoreSections(sections, nodes)) !== JSON.stringify(sections)) {
    const { section, name, ...details } = sectionConflict(sections, nodes, s.sections)
    reportRefusal(api, section, s.sections.find(c => c.id === section.id), details)
    notice(name ? t('canvas:section.blockedBy', { name }) : label(details.reason === 'padding' ? 'padding' : 'invalid'), name)
    return false
  }
  if (JSON.stringify(s.sections) === JSON.stringify(sections) && nodes === s.nodes) return true
  s.pushHistory()
  api.setState({ nodes, sections, activeSectionId })
  return true
}
function reportRefusal(api: CanvasApi, section: CanvasSection, before: CanvasSection | undefined, details: object) {
  const { zoomLevel, sharedRevision } = api.getState()
  logSectionRefusal(thisWindowWorkspaceId(), getDefaultSession().getPanelIdForCanvasStore(api), {
    sectionId: section.id, original: before?.bounds, proposed: section.bounds,
    zoom: zoomLevel, revision: sharedRevision, ...details,
  })
}

/** Diagnose only a refused commit. Look from the edited frame first so
 * an actual collision names the obstacle, not the section being moved. */
function sectionConflict(sections: CanvasSection[], nodes: CanvasStore['nodes'], current: CanvasSection[]) {
  const unchanged = (x: CanvasSection) => current.some((c) => JSON.stringify(c) === JSON.stringify(x))
  const ordered = [...sections.filter((x) => !unchanged(x)), ...sections.filter(unchanged)]
  for (const section of ordered) {
    const rect = sectionRect(section)
    const window = Object.values(nodes).find(
      (n) => !section.memberNodeIds.includes(n.id) && rectsOverlap(rect, restingRect(n)),
    )
    if (window) {
      const { origin, size } = restingRect(window)
      return { section, reason: 'window', name: windowTitle(window), conflictId: window.id, conflict: { origin, size } }
    }
    const other = sections.find((o) => o !== section && rectsOverlap(rect, sectionRect(o)))
    if (other) return { section, reason: 'section', name: other.name, conflictId: other.id, conflict: other.bounds }
    const area = sectionInterior(section)
    for (const id of section.memberNodeIds) {
      if (!nodes[id] || sections.some(s => s !== section && s.memberNodeIds.includes(id)))
        return { section, reason: 'membership', conflictId: id }
      const { origin, size } = restingRect(nodes[id])
      const overflow = memberOverflow(area, { origin, size })
      if (overflow > SECTION_EPSILON)
        return { section, reason: 'padding', conflictId: id, conflict: { origin, size }, overflow }
    }
  }
  return { section: ordered[0], reason: 'invalid' }
}
export function canCreate(s: CanvasStore, ids = s.selection) {
  return !!ids.length && ids.every((id) => s.nodes[id] && !owner(s.sections, id)) && !observing()
}
export function saveName(api: CanvasApi, name: string) {
  const s = api.getState(),
    prompt = s.sectionPrompt
  if (!prompt || !name.trim()) return false
  const { ids, section } = prompt
  if (section)
    return (
      s.sections.includes(section) && applySectionEdit(api, replaceSection(s, { ...section, name: limitSectionName(name.trim()) }))
    )
  if (!canCreate(s, ids)) return false
  const order: CanvasSection['colorKey'][] = [
    'teal',
    'purple',
    ...SECTION_COLORS.filter((c) => c !== 'teal' && c !== 'purple'),
  ]
  const colorKey =
    order.find((key) => !s.sections.some((o) => o.colorKey === key)) ?? order[s.sections.length % order.length]
  const id = crypto.randomUUID()
  return applySectionEdit(
    api,
    [
      ...s.sections,
      {
        id,
        name: limitSectionName(name.trim()),
        colorKey,
        appearance: 'outline',
        bounds: paddedBounds(
          ids.map((id) => s.nodes[id]),
          true,
        ),
        memberNodeIds: ids,
      },
    ],
    s.nodes,
    id,
  )
}
export function fitSection(api: CanvasApi, id?: string) {
  const s = api.getState(),
    section = fitTarget(s, id)
  if (section)
    applySectionEdit(
      api,
      replaceSection(s, { ...section, bounds: paddedBounds(section.memberNodeIds.map((key) => s.nodes[key])) }),
    )
}
export function frame(api: CanvasApi, rect: Rect, heading = false) {
  const s = api.getState()
  const camera = frameTarget(rect, s.containerSize, heading)
  s.setZoomAndOffset(camera.zoom, camera.offset)
}
export async function sectionMenu(api: CanvasApi, section: CanvasSection, workspaceId?: string, canvasId?: string) {
  const { canvasMoveMenu, runCanvasMoveChoice } = await import('../lib/workspace/canvasMove')
  const moveSource = workspaceId && canvasId ? { workspaceId, canvasId, sectionId: section.id } : undefined
  const edit = !observing()
  const items: NativeContextMenuItem[] = [
    { label: label('rename'), id: 'rename', enabled: edit },
    {
      label: label('color'),
      enabled: edit,
      submenu: SECTION_COLORS.map((key) => ({
        id: key,
        label: label(key),
        type: 'checkbox',
        sectionColor: key,
        checked: key === section.colorKey,
      })),
    },
    {
      label: label('appearance'),
      enabled: edit,
      submenu: (['outline', 'tinted'] as const).map((key) => ({
        id: key,
        label: label(key),
        type: 'checkbox',
        checked: key === section.appearance,
      })),
    },
    ...arrangementItems(api.getState(), { heading: section.id }),
    { label: label('zoom'), id: 'zoom' },
    {
      label: shortcutLabel('fitToContents'),
      id: 'fit',
      accelerator: accelerator('fitToContents'),
      enabled: edit && !!section.memberNodeIds.length,
    },
    ...canvasMoveMenu(moveSource),
    { type: 'separator' },
    { label: label('dissolve'), id: 'dissolve', enabled: edit },
  ]
  recordContextMenu(items)
  const id = await window.electronAPI.showContextMenu(items)
  if (runCanvasMoveChoice(moveSource, id)) return
  const s = api.getState()
  if (!id || !s.sections.includes(section)) return
  if (id === 'zoom') return frame(api, sectionRect(section), true)
  if (observing()) return
  if (dispatchArrangement(api, id, { heading: section.id })) return
  if (id === 'rename') return api.setState({ sectionPrompt: { section, ids: [] } })
  if (id === 'fit') return fitSection(api, section.id)
  if (id === 'dissolve')
    return applySectionEdit(
      api,
      s.sections.filter((o) => o !== section),
      s.nodes,
      null,
    )
  const colorKey = SECTION_COLORS.find((key) => key === id)
  const appearance = id === 'outline' || id === 'tinted' ? id : section.appearance
  applySectionEdit(api, replaceSection(s, { ...section, appearance, colorKey: colorKey ?? section.colorKey }))
}

export { accelerator } from '../lib/menuKeys'
export function arrangementItems(s: CanvasStore, context: Context): NativeContextMenuItem[] {
  const scope = resolveScope(s, context)
  const entire = scope.global && !!s.sections.length
  const title = scope.selection ? label('selection') : (scope.parent?.name ?? label('canvas'))
  const modes = entire ? layouts : layouts.slice(0, 3)
  const enabled = !observing() && !scope.reason
  return [
    {
      label: label(entire ? 'entire' : 'arrange'),
      submenu: [
        { label: title, enabled: false },
        ...(scope.reason ? [{ label: label(scope.reason), enabled: false }] : []),
        { type: 'separator' },
        ...modes.map((mode) => ({
          id: (entire ? 'entire-' : 'arrange-') + mode,
          label: label(mode),
          enabled,
          accelerator: !entire && enabled && mode === 'tidy' ? accelerator('tidyUp') : undefined,
        })),
      ],
    },
  ]
}
export function dispatchArrangement(api: CanvasApi, id: string, context: Context, panelId?: string | null) {
  const entire = id.startsWith('entire-')
  const mode = layouts.find((m) => id === (entire ? 'entire-' : 'arrange-') + m)
  if (!mode) return false
  arrange(api, mode, { ...context, entire }, panelId)
  return true
}

export function arrange(api: CanvasApi, mode: Layout, context: Context = {}, panelId?: string | null) {
  if (observing()) return
  const s = api.getState(),
    scope = resolveScope(s, context)
  const protectedScope = scope.global && s.sections.length > 0
  if (protectedScope && !context.entire) return notice(label('protected'))
  if (scope.reason) return notice(label(scope.reason))
  const plan = planLayout(s, scope, mode, mode === 'related' ? relatedEdges(api, panelId) : [])
  if (!plan) return notice(label('arrangeBlocked'))
  const { areas, windows, rect, sections, nodes } = plan
  if (!areas && !windows && sections === s.sections) return
  function accept() {
    const now = api.getState()
    if (
      now.nodes !== s.nodes ||
      now.sections !== s.sections ||
      now.sharedRevision !== s.sharedRevision ||
      now.selection !== s.selection
    )
      return notice(t('canvas:layoutConflict'))
    if (!applySectionEdit(api, sections, nodes)) return
    const z = now.zoomLevel,
      o = now.viewportOffset
    const view = {
      origin: { x: -o.x / z, y: -o.y / z },
      size: { width: now.containerSize.width / z, height: now.containerSize.height / z },
    }
    const heading = areas > 0
    if (!containsRect(view, rect) || (heading && z < 0.5 && rect.origin.y - view.origin.y < 38 / z))
      frame(api, rect, heading)
  }
  if (!protectedScope) return accept()
  const counts = [
    areas ? t('canvas:section.areas', { count: areas }) : '',
    windows ? t('canvas:section.windows', { count: windows }) : '',
  ].filter(Boolean)
  api.setState({
    arrangePrompt: {
      title: t('canvas:section.confirmTitle', { layout: label(mode) }),
      body: t('canvas:section.confirmBody', { items: counts.join(', ') }),
      accept,
    },
  })
}
