// =============================================================================
// What a joined screen's extension panel shows (Always-On Server REQ-030, run
// log "Mirroring step 3"): no window of the server app reports a panel only a
// screen shows, so its record in the workspace's live layout says which item
// and record it shows. The layout is shared (REQ-019): the screen's panel id is
// that record's key. A panel with no such record, or one of another extension,
// shows no item.
// =============================================================================

import type { ShownOnScreen } from '../extensionData/extensionDataService'

/** The part of the live layout read here. */
export interface ShownLayout {
  snapshot(rootPath: string): Promise<{ layout?: { panels?: Record<string, { type?: string; extensionId?: string; extensionItemId?: string; extensionRecordId?: string } | undefined> } | null }>
}

/** How long `cate.panel.attach` waits for the screen's layout change to land, in tries of 100 ms. */
const ATTACH_TRIES = 20

export async function shownOnScreen(layout: ShownLayout, call: { extensionId: string; panelId: string; rootPath?: string; method: string }): Promise<ShownOnScreen> {
  const none = { itemId: null, recordId: null }
  if (!call.rootPath) return none
  const rootPath = call.rootPath
  const read = async () => {
    const ref = (await layout.snapshot(rootPath)).layout?.panels?.[call.panelId]
    return ref?.type === 'extension' && ref.extensionId === call.extensionId ? { itemId: ref.extensionItemId ?? null, recordId: ref.extensionRecordId ?? null } : null
  }
  try {
    // The screen's layout change can trail the page's first call: `attach` waits for it briefly,
    // as it waits for a window's report here (extensionDataService's waitForPanelItem).
    for (let attempt = 0; ; attempt++) {
      const shown = await read()
      if (shown || call.method !== 'cate.panel.attach' || attempt >= ATTACH_TRIES) return shown ?? none
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  } catch { return none }
}

/** The part of the live layout a title change goes through. */
export interface TitledLayout {
  snapshot(rootPath: string): Promise<{ layout?: { panels?: Record<string, ({ type?: string; title?: string } & Record<string, unknown>) | undefined> } | null }>
  apply(folder: string, intents: ReadonlyArray<{ op: 'panel.put'; panelId: string; ref: never }>, origin: string): Promise<number | null>
}

/** `cate.panel.setTitle` from a joined screen's panel (build step 6): a change to the panel's record
 *  in the workspace's shared layout, sent to every screen and window as any layout change is. The
 *  screen's control was judged before (extensionsServed.ts). False: no such panel in the layout. */
export async function setScreenPanelTitle(layout: TitledLayout, rootPath: string | undefined, panelId: string, title: string): Promise<boolean> {
  if (!rootPath) return false
  const ref = (await layout.snapshot(rootPath)).layout?.panels?.[panelId]
  if (!ref || typeof ref.type !== 'string') return false
  if (ref.title === title) return true
  const next = { ...ref, title, titleIsDefault: false }
  return await layout.apply(rootPath, [{ op: 'panel.put', panelId, ref: next as never }], 'server') !== null
}

/** The item a panel shows by its layout record, for a workspace of this app (the data service's
 *  `data.change` to a panel only a screen shows: run log "Mirroring step 5"). */
export function screenPanelItemReader(layout: ShownLayout, rootOf: (workspaceId: string) => string | undefined) {
  return async (workspaceId: string, panel: { extensionId: string; panelId: string }): Promise<string | null> => {
    const rootPath = rootOf(workspaceId)
    return (await shownOnScreen(layout, { ...panel, ...(rootPath ? { rootPath } : {}), method: 'data.change' })).itemId
  }
}

/** The part of the live layout `cate.panel.list` reads. */
export interface ListedLayout {
  snapshot(rootPath: string): Promise<{ layout?: { panels?: Record<string, ({ type?: unknown; title?: unknown; name?: unknown; owner?: unknown; creatorActorId?: unknown; filePath?: unknown; browserJar?: unknown; tabs?: unknown; activeTabId?: unknown; extensionId?: unknown; extensionItemId?: unknown } & Record<string, unknown>) | undefined> } | null }>
}

/** `cate.panel.list` from a joined screen's panel (GAP-065): the workspace's panels as its shared
 *  layout has them (REQ-019), the rows a window's list gives. Which panel a screen has focused isn't
 *  known here, so none is focused. */
export async function screenPanelList(layout: ListedLayout, rootPath: string | undefined): Promise<Array<Record<string, unknown>>> {
  if (!rootPath) return []
  const panels = (await layout.snapshot(rootPath)).layout?.panels ?? {}
  return Object.entries(panels).flatMap(([panelId, ref]) => {
    if (!ref || typeof ref.type !== 'string') return []
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
    const tabs = Array.isArray(ref.tabs) ? ref.tabs as Array<{ id?: unknown; url?: unknown }> : []
    const active = tabs.find(tab => tab?.id === ref.activeTabId) ?? tabs[0]
    const name = text(ref.name)
    const creatorActorId = text(ref.creatorActorId)
    const filePath = text(ref.filePath)
    const extensionId = text(ref.extensionId)
    const extensionItemId = text(ref.extensionItemId)
    return [{
      panelId,
      type: ref.type,
      title: text(ref.title) ?? '',
      ...(name ? { name } : {}),
      owner: text(ref.owner) ?? null,
      ...(creatorActorId ? { creatorActorId } : {}),
      ...(ref.browserJar !== undefined ? { browserJar: ref.browserJar } : {}),
      focused: false,
      ...(filePath ? { filePath } : {}),
      ...(ref.type === 'browser' ? { url: text(active?.url) ?? '' } : {}),
      // An extension panel's extension and item: cate.panel.list names the item (addExtensionPanelItems).
      ...(ref.type === 'extension' && extensionId ? { extensionId } : {}),
      ...(ref.type === 'extension' && extensionItemId ? { extensionItemId } : {}),
    }]
  })
}
