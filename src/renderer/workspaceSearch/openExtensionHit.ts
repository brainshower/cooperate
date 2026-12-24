// =============================================================================
// Open a search result in an extension's item at its record (Extensions
// REQ-053.3, REQ-014.3), or the item itself when it was found by its name.
//
// An item whose panel is already open — in this window or another — is brought
// forward. Otherwise it opens where search opens files: on the current canvas,
// or as a tab when there is no canvas or the user chose "Open in new tab".
// Either way the extension is told which record to land on (an item found by
// its name has none: it just opens, or comes forward, with focus). A result
// whose item or record was deleted after the search opens nothing and returns
// a notice for the search to show.
// =============================================================================

import type { PanelPlacement } from '../stores/appStore'
import { useAppStore } from '../stores/appStore'
import { isRefusal, type ExtensionOpenTarget } from '../../shared/extensionData'
import { extensionItem, type WorkspaceSearchHit } from '../../shared/workspaceSearch'
import { t } from '../../shared/i18n'
import { findExtensionItemPanel, findExtensionItemPanelElsewhere } from '../extensions/openExtensionItem'
import { revealPanel } from '../lib/workspace/panelReveal'
import { searchHitPlacement } from './pinnedPlacement'

export interface OpenExtensionHitContext {
  workspaceId: string
  target?: 'canvas' | 'tab'
}

export interface OpenExtensionHitDependencies {
  /** The item, the record and the panel that shows it; null when the item or the record is gone.
   *  With no record id the item itself is the target. */
  target: (workspaceId: string, itemId: string, recordId?: string) => Promise<ExtensionOpenTarget | null>
  /** A panel showing the item, in this window or another. */
  findPanel: (workspaceId: string, itemId: string) => string | undefined
  reveal: (workspaceId: string, panelId: string) => Promise<boolean>
  create: (workspaceId: string, target: ExtensionOpenTarget, placement: PanelPlacement) => string | null
  /** Tell the extension which record to land on. */
  landOn: (workspaceId: string, itemId: string, panelId: string, recordId: string) => Promise<unknown>
  canvasPlacement: (workspaceId: string) => PanelPlacement | undefined
}

/** A new tab beside the canvas: the centre dock. */
const NEW_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

function defaultDependencies(): OpenExtensionHitDependencies {
  return {
    target: async (workspaceId, itemId, recordId) => {
      try {
        const found = await window.electronAPI.extensionItemAction({ action: 'openTarget', workspaceId, itemId, ...(recordId ? { recordId } : {}) })
        return found && typeof found === 'object' && !isRefusal(found) ? found as ExtensionOpenTarget : null
      } catch { return null }
    },
    findPanel: (workspaceId, itemId) => findExtensionItemPanel(workspaceId, itemId) ?? findExtensionItemPanelElsewhere(workspaceId, itemId),
    reveal: (workspaceId, panelId) => revealPanel(workspaceId, panelId, { retry: true }).catch(() => false),
    create: (workspaceId, target, placement) => useAppStore.getState().createExtensionPanel(workspaceId, target.item.extension, target.extensionPanelId, undefined, placement,
      target.item.name, { itemId: target.item.id, recordId: target.record }),
    landOn: (workspaceId, itemId, panelId, recordId) => window.electronAPI.extensionItemAction({ action: 'landOn', workspaceId, itemId, panelId, recordId }),
    canvasPlacement: workspaceId => searchHitPlacement(workspaceId, 'extension'),
  }
}

/** Open an extension hit. Resolves to a notice when the item or its record is gone. */
export async function openSearchRecord(hit: WorkspaceSearchHit, context: OpenExtensionHitContext, dependencies?: OpenExtensionHitDependencies): Promise<{ notice?: string }> {
  const item = extensionItem(hit)
  // A record hit names its record; the item's own hit has no record kind and none to name.
  const ofItem = !!item && item.recordKind === undefined
  if (!item || (!hit.record && !ofItem)) return {}
  const opened = await openRecordAt(context, item.id, ofItem ? undefined : hit.record, dependencies)
  return opened !== null ? {} : { notice: t('workspace:search.record.gone', { kind: ofItem ? item.kindLabel ?? item.kind : item.recordLabel ?? item.recordKind }) }
}

export async function openRecordAt(context: OpenExtensionHitContext, itemId: string, record?: string, dependencies?: OpenExtensionHitDependencies) {
  const deps = dependencies ?? defaultDependencies()
  const target = await deps.target(context.workspaceId, itemId, record)
  if (!target) return null
  let panelId = deps.findPanel(context.workspaceId, itemId) ?? null
  if (panelId) await deps.reveal(context.workspaceId, panelId)
  else {
    const placement = (context.target === 'tab' ? undefined : deps.canvasPlacement(context.workspaceId)) ?? NEW_TAB
    panelId = deps.create(context.workspaceId, target, placement)
    if (panelId) await deps.reveal(context.workspaceId, panelId)
  }
  if (panelId && target.record) await Promise.resolve(deps.landOn(context.workspaceId, itemId, panelId, target.record)).catch(() => undefined)
  return !!panelId
}
