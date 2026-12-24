// Opening an artifact or an extension item the way Files opens a file: one that
// is already open is brought forward; otherwise it opens where it was asked
// for (the canvas in view or a tab; or a point on a canvas it was dropped on).
import { refuseWhileWatching } from '../lib/workspace/workspaceControl'
import type { Point } from '../../shared/types'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { findArtifactPanel } from '../artifacts/openArtifact'
import { openExtensionItemAt } from '../extensions/openExtensionItem'
import { placementForOpen, type OpenWhere } from '../lib/workspace/openPlacement'
import { revealPanel } from '../lib/workspace/panelReveal'
import { findResourcePanel } from '../lib/workspace/panelNavigation'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import type { PanelPlacement } from '../stores/appStore/types'
import { failureText } from '../shared/operationError'

export interface ThingToOpen {
  kind: 'item' | 'artifact' | 'board' | 'map'
  id: string
  name: string
  extensionId?: string
  folder?: string
}

async function openFolderTool(workspaceId: string, kind: 'board' | 'map', thing: ThingToOpen, placement?: PanelPlacement): Promise<string | null> {
  if (!thing.folder) return null
  const find = (id: string) => findResourcePanel(workspaceId, kind, id)
  const reveal = async (id: string) => {
    await revealPanel(workspaceId, id, { retry: true })
    return id
  }
  const request = { workspaceId, path: thing.folder }
  try {
    const known = find(thing.id)
    if (known) return await reveal(known)
    if (refuseWhileWatching(workspaceId)) return null
    let id: string
    if (kind === 'map') {
      const result = await window.electronAPI.mapOpen(request)
      if (!result) return null
      if (!('mapId' in result)) throw new Error(failureText(result, t('boards:map.operationFailed')))
      id = result.mapId
    } else {
      const result = await window.electronAPI.boardOpen(request)
      if (!result) return null
      id = result.boardId
    }
    const existing = find(id)
    if (existing) return await reveal(existing)
    if (placement?.target === 'canvas') {
      if (!placement.canvasPanelId || !await revealPanel(workspaceId, placement.canvasPanelId)) return null
    }
    // A click can finish opening the same tool while its canvas is coming into view.
    const opened = find(id)
    if (opened) return await reveal(opened)
    const store = useAppStore.getState()
    return kind === 'map'
      ? store.createMap(workspaceId, id, undefined, placement)
      : store.createKanban(workspaceId, id, undefined, placement)
  } catch (error) {
    useUIStore.getState().setToolCreationError(shownText(String(error instanceof Error ? error.message : error)))
    return null
  }
}

/** Opens it at a placement (and a point on a canvas, for a drop). */
export async function openThingAt(workspaceId: string, thing: ThingToOpen, place: { placement?: PanelPlacement; position?: Point }): Promise<string | null> {
  if (thing.kind === 'map' || thing.kind === 'board') return openFolderTool(workspaceId, thing.kind, thing, place.placement)
  if (thing.kind === 'item') {
    if (!thing.extensionId || refuseWhileWatching(workspaceId)) return null
    return openExtensionItemAt(workspaceId, { id: thing.id, extension: thing.extensionId, name: thing.name }, place)
  }
  const existing = findArtifactPanel(workspaceId, thing.id)
  if (existing && await revealPanel(workspaceId, existing).catch(() => false)) return existing
  // Always-On Server REQ-020 AC2: nothing new opens while another screen is in control (the strip nudges).
  if (refuseWhileWatching(workspaceId)) return null
  const panelId = useAppStore.getState().createArtifact(workspaceId, thing.id, place.position, place.placement)
  if (panelId) await revealPanel(workspaceId, panelId, { retry: true }).catch(() => false)
  return panelId || null
}

/** Opens it as a file from Files opens: `auto` the canvas in view, else a tab; `tab`; `canvas`. */
export async function openThing(workspaceId: string, thing: ThingToOpen, where: OpenWhere): Promise<string | null> {
  const placement = placementForOpen(workspaceId, where)
  if (thing.kind === 'map' || thing.kind === 'board') return openFolderTool(workspaceId, thing.kind, thing, placement)
  if (placement.target === 'canvas' && placement.canvasPanelId && !await revealPanel(workspaceId, placement.canvasPanelId).catch(() => false)) return null
  return openThingAt(workspaceId, thing, { placement })
}
