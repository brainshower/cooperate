// =============================================================================
// browser contributor — page › selection (REQ-015, REQ-039). Only ever
// consulted when the browser panel is the focused surface (INV-05). The page
// level is read from the tab record; the user's own selection — and nothing
// else inside the page — is read from the guest, as enrichment, only when a
// capture asks (INV-14). The reader hands the text over whole; bounding it is
// the assembler's job (REQ-039 AC3).
// =============================================================================

import { activeBrowserTab, isStartPageUrl, type PanelState } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import type { ContextContribution, ContextEnrichment, ContextLevel } from '../../../shared/contextCapture'
import { portalRegistry } from '../../lib/portalRegistry'
import { defineContributor } from './contributor'

export type SelectionRead = () => Promise<string | null>

function hostOf(url: string): string {
  try { return new URL(url).host || url } catch { return url }
}

export function pageLevel(panel: Pick<PanelState, 'tabs' | 'activeTabId' | 'title'>): ContextLevel {
  const tab = activeBrowserTab(panel)
  if (!tab || isStartPageUrl(tab.url)) {
    return { kind: 'page', id: null, label: t('panels:browser.tabStrip.untitled'), detail: { truncated: false, url: null } }
  }
  const label = tab.title?.trim() || hostOf(tab.url)
  return { kind: 'page', id: tab.url, label, detail: { truncated: false, url: tab.url } }
}

function selectionLevel(text: string): ContextLevel {
  return {
    kind: 'selection',
    id: null,
    label: t('context:browserCapture.pageSelection'),
    range: null,
    rangeUnavailable: 'browser page: no source range',
    detail: { truncated: false, text },
  }
}

/** The enrichment: a `selection` leaf under `page` when the read finds text,
 *  nothing at all when it finds none (REQ-039 AC1, AC2). A read that rejects
 *  or never settles is the pipeline's to report as `selectionUnavailable`. */
async function selectionEnrichment(read: SelectionRead): Promise<ContextEnrichment> {
  const text = await read()
  if (typeof text !== 'string' || !text.trim()) return {}
  return { insertLevels: { afterIndex: 0, levels: [selectionLevel(text)] } }
}

export function contributeBrowser(panel: Pick<PanelState, 'tabs' | 'activeTabId' | 'title'>, read?: SelectionRead): ContextContribution {
  const page = pageLevel(panel)
  if (!read) return { levels: [page] }
  // The read is started here, in the key-press task (INV-11, REQ-008 AC1).
  return { levels: [page], enrich: selectionEnrichment(read), enrichField: 'selection' }
}

/** The focused panel's guest read, or undefined when no guest is mounted
 *  (a start page has none). Called at capture time only. */
function guestSelectionRead(panelId: string): SelectionRead | undefined {
  const view = portalRegistry.get(panelId)
  if (!view?.readSelection) return undefined
  return () => view.readSelection!()
}

export const browserContributor = defineContributor({
  kind: 'page',
  identity: (panel) => pageLevel(panel),
  deepen: (panel) => contributeBrowser(panel, guestSelectionRead(panel.id)),
})
