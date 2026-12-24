// =============================================================================
// Opening an extension's item (REQ-014, Build Spec C-18). An item already open
// is revealed, never opened twice. Otherwise its panel opens beside whoever
// asked: the chat (or terminal, or extension panel) it was asked from; with a
// canvas, beside that window's node; without one, in a split beside its tab.
// Ordinary agent opens do not take focus; explicit show requests and user clicks do.
// A new panel is a change to the workspace: from a screen not in control of a
// joined workspace it isn't made, and the strip nudges (Always-On Server REQ-020,
// REQ-030 AC9). Bringing an open one forward is each screen's own.
// =============================================================================

import type { ExtensionItemView, ExtensionOpenReply, ExtensionOpenRequest } from '../../shared/extensionData'
import type { Point } from '../../shared/types'
import type { PanelPlacement } from '../stores/appStore/types'
import { isRefusal } from '../../shared/extensionData'
import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { ensureExtensionsStarted, extensionsFor, useExtensionsStore } from '../stores/extensionsStore'
import { refuseWhileWatching } from '../lib/workspace/workspaceControl'
import { getActivePanelId } from '../lib/activePanel'
import { resolvePanelLocation, revealPanel } from '../lib/workspace/panelReveal'
import { placementBesideOrigin, resolveOriginPanel } from '../lib/workspace/besideOrigin'
import { pulseResourcePanel } from '../lib/workspace/resourceOpen'
import { fitShownPanel } from '../lib/workspace/fitShownPanel'
import { frameShownRect } from '../lib/workspace/showItem'
import { fitExtensionPanel } from './fitExtensionPanel'

const panelsOf = (workspaceId: string) => useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.panels

/** A panel of this window showing the item; one with a place wins over a record left without one. */
export function findExtensionItemPanel(workspaceId: string, itemId: string): string | undefined {
  const showing = Object.values(panelsOf(workspaceId) ?? {}).filter(panel => panel.type === 'extension' && panel.extensionItemId === itemId)
  return (showing.find(panel => resolvePanelLocation(workspaceId, panel.id)) ?? showing[0])?.id
}

/** A panel of another window showing the item (or, with no item, any panel of the extension). */
function findInOtherWindows(workspaceId: string, match: { itemId?: string; extensionId?: string }): string | undefined {
  let own: number | undefined
  try { own = window.electronAPI.contextWindowId() } catch { own = undefined }
  return useWindowPanelStore.getState().panels.find(panel => panel.workspaceId === workspaceId && panel.type === 'extension'
    && (match.itemId ? panel.extensionItemId === match.itemId : panel.extensionId === match.extensionId)
    && (own === undefined || panel.ownerWindowId !== own))?.panelId
}

/** A panel of another window showing the item. */
export function findExtensionItemPanelElsewhere(workspaceId: string, itemId: string): string | undefined {
  return findInOtherWindows(workspaceId, { itemId })
}

/** The window to open beside: the caller's own panel, else the window its
 *  placement group names (a terminal's), else the chat the agent works in. */
async function originOf(request: Pick<ExtensionOpenRequest, 'workspaceId' | 'originPanelId' | 'placementGroupId' | 'actorId'>): Promise<string | undefined> {
  const { workspaceId } = request
  const own = await resolveOriginPanel(workspaceId, request.originPanelId)
  if (own) return own
  if (request.placementGroupId) {
    const grouped = Object.values(panelsOf(workspaceId) ?? {})
      .find(panel => (panel.id === request.placementGroupId || panel.placementGroupId === request.placementGroupId) && resolvePanelLocation(workspaceId, panel.id))
    if (grouped) return grouped.id
  }
  return resolveOriginPanel(workspaceId, undefined, request.actorId)
}

/** Reveals the item's panel when this window has one, else opens one. */
export async function openExtensionItemPanel(request: ExtensionOpenRequest): Promise<ExtensionOpenReply> {
  const { requestId, workspaceId, itemId, recordId } = request
  // Fitting a background item can move it to a free spot. Only an explicit
  // show that brought the panel forward should follow it there.
  const fitItem = (panelId: string, originPanelId: string | undefined, focused: boolean) => {
    if (!request.fit) return undefined
    return focused
      ? fitExtensionPanel(workspaceId, panelId, originPanelId, true)
      : fitExtensionPanel(workspaceId, panelId, originPanelId)
  }
  try {
    if (!panelsOf(workspaceId)) return { requestId, panelId: null, alreadyOpen: false, error: 'no-workspace' }
    const existing = findExtensionItemPanel(workspaceId, itemId)
    if (existing) {
      // An open the host asked for with no record forgets the record the panel was last opened at, as the
      // host does, so it does not come back after a restart (REQ-015.6). The user's own click on an item
      // (no request id) names no record and changes none.
      if (recordId || requestId) useAppStore.getState().setPanelExtensionRecord(workspaceId, existing, recordId ?? null)
      // A background open only draws the eye to the tab; explicit show takes focus.
      const focused = request.focus ? await revealPanel(workspaceId, existing).catch(() => false) : false
      const fit = await fitItem(existing, request.originPanelId, focused)
      if (focused && (!fit || fit.status === 'unavailable')) fitShownPanel(workspaceId, existing)
      if (!request.focus) pulseResourcePanel(existing)
      return { requestId, panelId: existing, alreadyOpen: true, ...(request.focus ? { focused } : {}), ...(fit ? { fit } : {}) }
    }
    const originPanelId = await originOf(request)
    if (findExtensionItemPanel(workspaceId, itemId)) return openExtensionItemPanel(request)
    // The agent's open isn't a person's change: it is drawn as the agent's work (registerExtensionOpenRequests).
    if (!request.byAgent && refuseWhileWatching(workspaceId)) return { requestId, panelId: null, alreadyOpen: false, error: 'not-in-control' }
    const placement = placementBesideOrigin(workspaceId, originPanelId, 'extension')
    const panelId = useAppStore.getState().createExtensionPanel(workspaceId, request.extensionId, request.extensionPanelId, undefined, placement,
      request.itemName, { itemId, recordId })
    if (!panelId) return { requestId, panelId: null, alreadyOpen: false, error: 'not-opened' }
    const focused = request.focus ? await revealPanel(workspaceId, panelId, { retry: true }).catch(() => false) : false
    const fit = await fitItem(panelId, originPanelId, focused)
    if (focused && (!fit || fit.status === 'unavailable')) fitShownPanel(workspaceId, panelId)
    return { requestId, panelId, alreadyOpen: false, ...(request.focus ? { focused } : {}), ...(fit ? { fit } : {}) }
  } catch (error) {
    return { requestId, panelId: null, alreadyOpen: false, error: error instanceof Error ? error.message : String(error) }
  }
}

let registered: (() => void) | null = null

/** Answers the main process's requests to open an item in this window. Once per window.
 *  `drawAgentWork` (liveLayout's `drawAgentCommand`) draws the agent's or the CLI's open as its
 *  work, so it reaches the shared layout while a joined screen is in control (Always-On Server
 *  REQ-020 AC4); main takes this window's drawing as the agent's until the reply. */
export function registerExtensionOpenRequests(drawAgentWork?: (workspaceId: string) => () => void): () => void {
  if (registered) return registered
  const off = window.electronAPI.onExtensionOpenRequest?.(request => {
    const drawn = request.byAgent ? drawAgentWork?.(request.workspaceId) : undefined
    void openExtensionItemPanel(request).then(reply => { window.electronAPI.extensionOpenReply(reply) }).finally(() => drawn?.())
  })
  const offFrame = window.electronAPI.onExtensionFrameTarget?.(({ workspaceId, panelId, bounds }) => {
    const webview = [...document.querySelectorAll<HTMLElement>('[data-extension-panel-id]')].find(element => element.dataset.extensionPanelId === panelId)
    if (!webview) return
    const rect = webview.getBoundingClientRect()
    const sx = rect.width / bounds.viewportWidth, sy = rect.height / bounds.viewportHeight
    frameShownRect(workspaceId, panelId, webview, { left: rect.left + bounds.x * sx, top: rect.top + bounds.y * sy, width: bounds.width * sx, height: bounds.height * sy })
  })
  registered = () => { off?.(); offFrame?.(); registered = null }
  return registered
}

/** The chat the user is in, when the active panel is one: an item opened from a list lands beside it. */
function currentChatPanel(workspaceId: string): string | undefined {
  const active = getActivePanelId()
  const panel = active ? panelsOf(workspaceId)?.[active] : undefined
  return panel?.type === 'cateAgent' ? panel.id : undefined
}

/** The panel of an extension's manifest that shows its items: the first it declares. In a joined
 *  workspace, the server's manifest's (REQ-030): this computer's may lack the extension. */
async function panelOfExtension(extensionId: string, workspaceId?: string): Promise<string | undefined> {
  ensureExtensionsStarted()
  const where = extensionsFor(useExtensionsStore.getState(), workspaceId)
  if (where.kind === 'served') return where.served.find(view => view.id === extensionId && !view.removed)?.panel
  if (where.kind === 'waiting') return undefined
  const declared = () => useExtensionsStore.getState().entries.find(entry => entry.manifest.id === extensionId)?.manifest.panels[0]?.id
  if (!declared()) await useExtensionsStore.getState().refresh()
  return declared()
}

/** The user clicked a link to an item: its panel is brought forward, or opened
 *  beside where they clicked, and takes focus. Nothing opens for an item that
 *  is gone and has no panel. */
export async function openExtensionItemAsUser(workspaceId: string, itemId: string, options: { originPanelId?: string; record?: string } = {}): Promise<void> {
  const recordId = options.record ?? null
  const local = findExtensionItemPanel(workspaceId, itemId)
  const elsewhere = local ? undefined : findInOtherWindows(workspaceId, { itemId })
  if (!local && elsewhere && await revealPanel(workspaceId, elsewhere).catch(() => false)) return
  let item: ExtensionItemView | null = null
  try { item = await window.electronAPI.extensionItem(workspaceId, itemId) } catch { item = null }
  if (!item && !local) return
  const extensionPanelId = item ? await panelOfExtension(item.extension, workspaceId) : undefined
  if (!local && !extensionPanelId) return
  await openExtensionItemPanel({
    requestId: '', workspaceId, itemId, recordId, focus: true,
    extensionId: item?.extension ?? '', extensionPanelId: extensionPanelId ?? '', itemName: item?.name ?? '',
    originPanelId: options.originPanelId ?? currentChatPanel(workspaceId),
  })
}

/** Show me, on the card of an extension that is ready: a panel of it that is
 *  open is brought forward; else its one item opens (a single kind's, made if
 *  need be); else the first of its items that is not archived. */
export async function showExtension(workspaceId: string, extensionId: string, originPanelId?: string): Promise<void> {
  const open = Object.values(panelsOf(workspaceId) ?? {}).find(panel => panel.type === 'extension' && panel.extensionId === extensionId && resolvePanelLocation(workspaceId, panel.id))?.id
    ?? findInOtherWindows(workspaceId, { extensionId })
  if (open && await revealPanel(workspaceId, open).catch(() => false)) return
  let single: unknown = null
  try { single = await window.electronAPI.extensionItemAction({ action: 'single', workspaceId, extensionId }) } catch { single = null }
  let itemId = single && typeof single === 'object' && !isRefusal(single) && typeof (single as ExtensionItemView).id === 'string' ? (single as ExtensionItemView).id : undefined
  if (!itemId) {
    const items = await window.electronAPI.extensionItems(workspaceId, extensionId).catch(() => [] as ExtensionItemView[])
    itemId = items.find(item => !item.archived && !item.missing)?.id
  }
  if (itemId) await openExtensionItemAsUser(workspaceId, itemId, { originPanelId })
}

/** Where a menu was used, so what it opens lands there (REQ-051.5): a canvas
 *  and a point on it, a dock stack (`placed` puts the new panel in it), or
 *  nothing, for the place a new panel takes by itself. */
export interface ItemPlace {
  placement?: PanelPlacement
  position?: Point
  placed?: (panelId: string) => void
}

/** A new panel of an extension, where the menu was used, with focus. */
export function createExtensionPanelAt(workspaceId: string, extensionId: string, extensionPanelId: string, place: ItemPlace, title?: string, itemId?: string): string | null {
  if (refuseWhileWatching(workspaceId)) return null
  const panelId = useAppStore.getState().createExtensionPanel(workspaceId, extensionId, extensionPanelId, place.position, place.placement, title,
    itemId ? { itemId, recordId: null } : undefined)
  if (!panelId) return null
  place.placed?.(panelId)
  // The canvas focuses a new window where it is put (after the spot is picked,
  // when no point was given); a new tab is brought forward here.
  if (resolvePanelLocation(workspaceId, panelId)?.kind === 'dock') void revealPanel(workspaceId, panelId, { retry: true }).catch(() => false)
  return panelId
}

/** The user chose an item in a menu or in Open… (REQ-051.5, REQ-052.2): its
 *  panel is brought forward when it has one, in this window or another; else
 *  one opens where the menu was used. Either way it takes focus. */
export async function openExtensionItemAt(workspaceId: string, item: Pick<ExtensionItemView, 'id' | 'extension' | 'name'>, place: ItemPlace = {}): Promise<string | null> {
  const local = findExtensionItemPanel(workspaceId, item.id)
  if (local) { await revealPanel(workspaceId, local).catch(() => false); return local }
  const elsewhere = findInOtherWindows(workspaceId, { itemId: item.id })
  if (elsewhere && await revealPanel(workspaceId, elsewhere).catch(() => false)) return elsewhere
  const extensionPanelId = await panelOfExtension(item.extension, workspaceId)
  if (!extensionPanelId) return null
  return createExtensionPanelAt(workspaceId, item.extension, extensionPanelId, place, item.name, item.id)
}
