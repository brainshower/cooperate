import { t } from '../../../shared/i18n'
// =============================================================================
// Extension identity, the open extension item, and the guest's selection.
// =============================================================================

import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { extensionsFor, useExtensionsStore } from '../../stores/extensionsStore'
import { defineContributor } from './contributor'
import { contributeGuest } from './guest'

export function extensionLevel(extensionId: string | undefined, displayName: string | undefined, title: string): ContextLevel {
  return { kind: 'extension', id: extensionId ?? null, label: displayName || title || extensionId || t('context:extensionCapture.extensionLabel') }
}

export function contributeExtension(extensionId: string | undefined, displayName: string | undefined, title: string, itemId?: string, panelElement: Element | null = null): ContextContribution {
  const levels: ContextLevel[] = [{ ...extensionLevel(extensionId, displayName, title), detail: { truncated: false } }]
  if (itemId) {
    const frame = panelElement?.querySelector('[data-extension-frame]')
    levels.push({ kind: 'item', id: itemId, label: frame?.getAttribute('aria-label') || title || itemId })
  }
  return contributeGuest(levels, panelElement, 'webview[data-extension-panel-id]')
}

function displayNameOf(extensionId: string | undefined): string | undefined {
  if (!extensionId) return undefined
  const state = useExtensionsStore.getState()
  const { entries } = state
  // The installed list carries the name the user gave it in Settings; a joined workspace's is its server's.
  const where = extensionsFor(state)
  if (where.kind !== 'local') return where.list.find((extension) => extension.id === extensionId)?.name
  return where.list.find((extension) => extension.id === extensionId)?.name ?? entries.find((entry) => entry.manifest.id === extensionId)?.manifest.name
}

export const extensionContributor = defineContributor({
  kind: 'extension',
  fallbackId: (panel) => panel.extensionId ?? null,
  identity: (panel) => extensionLevel(panel.extensionId, displayNameOf(panel.extensionId), panel.title),
  deepen: (panel, ctx) => contributeExtension(panel.extensionId, displayNameOf(panel.extensionId), panel.title, panel.extensionItemId, ctx.panelElement),
})
