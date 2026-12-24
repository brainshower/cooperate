import { t } from '../../../shared/i18n'
// =============================================================================
// search contributor — search → file for the pinned search panel (REQ-020).
// The query is the user's deliberate act; results are reproducible and are
// never included. A result counts only once the user chose it.
// =============================================================================

import type { PanelSearchState } from '../../../shared/types'
import type { WorkspaceSearchHit } from '../../../shared/workspaceSearch'
import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { searchChoiceReaders } from '../readers'
import { baseName, defineContributor } from './contributor'

/** Only the non-default filter fields of PanelSearchState (REQ-020 AC2). */
export function nonDefaultFilters(search: PanelSearchState | undefined): Record<string, unknown> {
  const filters: Record<string, unknown> = {}
  if (!search) return filters
  if (search.includes && search.includes.length > 0) filters.includes = [...search.includes]
  if (search.excludes && search.excludes.length > 0) filters.excludes = [...search.excludes]
  if (search.isRegex) filters.isRegex = true
  if (search.matchCase) filters.matchCase = true
  if (search.wholeWord) filters.wholeWord = true
  if (search.respectIgnore === false) filters.respectIgnore = false
  return filters
}

export function contributeSearch(
  panelId: string,
  search: PanelSearchState | undefined,
  chosen: { hit: WorkspaceSearchHit | null; userChosen: boolean; mode?: 'ranked' | 'text'; column?: number } | undefined,
): ContextContribution {
  const query = search?.query ?? ''
  // The surface's live result mode wins over the panel record (GAP-029).
  const mode = chosen?.mode ?? search?.mode ?? 'ranked'
  const identity: ContextLevel = { kind: 'search', id: panelId, label: query || t('context:searchCapture.searchLabel') }
  const hit = chosen?.userChosen ? chosen.hit : null
  if (!hit) {
    return {
      levels: [{
        ...identity,
        detail: { truncated: false, mode, filters: nonDefaultFilters(search), resultCount: search?.results?.hits.length ?? 0 },
      }],
    }
  }
  const file: ContextLevel = { kind: 'file', id: hit.path, label: baseName(hit.path), detail: { truncated: false } }
  if (mode === 'text' && typeof hit.line === 'number') {
    // Column = the first match's start, 1-based, measured on the SOURCE line:
    // the runtime puts it on the hit (GAP-008). A reader-supplied column (from
    // the windowed snippet) is the fallback for a hit without one, then 1.
    const valid = (column: number | undefined): column is number => Number.isInteger(column) && column! >= 1
    file.position = { line: hit.line, column: valid(hit.column) ? hit.column : valid(chosen?.column) ? chosen!.column! : 1 }
    file.detail = { truncated: false, text: hit.snippet }
  }
  return { levels: [identity, file] }
}

export const searchContributor = defineContributor({
  kind: 'search',
  fallbackId: (panel) => panel.id,
  identity: (panel) => ({ kind: 'search', id: panel.id, label: panel.search?.query || t('context:searchCapture.searchLabel') }),
  deepen: (panel) => contributeSearch(panel.id, panel.search, searchChoiceReaders.read(panel.id)),
})
