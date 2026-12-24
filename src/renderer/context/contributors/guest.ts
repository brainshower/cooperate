import type { ContextContribution, ContextEnrichment, ContextLevel } from '../../../shared/contextCapture'
import { DEFAULT_CAPTURE_CONFIG } from '../../../shared/contextCapture'
import { t } from '../../../shared/i18n'

function readGuestLevels(value: unknown): ContextLevel[] {
  if (!value || typeof value !== 'object') return []
  const { items, text } = value as { items?: unknown; text?: unknown }
  const levels: ContextLevel[] = []
  if (Array.isArray(items)) {
    for (const item of items.slice(0, 6)) {
      if (typeof item?.id !== 'string' || !item.id.trim() || item.id.length > 256) continue
      if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 160) continue
      levels.push({ kind: 'item', id: item.id, label: item.label })
    }
  }
  if (typeof text === 'string' && text.trim()) {
    levels.push({
      kind: 'selection', id: null, label: t('context:readout.rows.selection'), range: null,
      detail: { text: text.slice(0, DEFAULT_CAPTURE_CONFIG.leafTextBudget * 2 + 2), truncated: false },
    })
  }
  return levels
}

type GuestElement = HTMLElement & { getWebContentsId(): number }

export function contributeGuest(levels: ContextLevel[], panelElement: Element | null, selector: string): ContextContribution {
  const guest = panelElement?.querySelector<GuestElement>(selector)
  if (!guest || typeof guest.getWebContentsId !== 'function' || !window.electronAPI?.contextReadGuest) return { levels }

  async function enrich(guest: GuestElement): Promise<ContextEnrichment> {
    let id: number
    try { id = guest.getWebContentsId() } catch { return {} }
    const version = guest.dataset.artifactFrameVersion
    const value = await window.electronAPI.contextReadGuest(id)
    if (!guest.isConnected || guest.dataset.artifactFrameVersion !== version || guest.getWebContentsId() !== id) return {}
    return { insertLevels: { afterIndex: levels.length - 1, levels: readGuestLevels(value) } }
  }

  return { levels, enrich: enrich(guest), enrichField: 'selection' }
}
