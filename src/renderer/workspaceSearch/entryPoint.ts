import type { WorkspaceSearchPinRequest, WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { useUIStore } from '../stores/uiStore'

export const WORKSPACE_SEARCH_PIN_REQUEST = 'cate:workspace-search-pin-request'

let invocationId = 0

export function workspaceSearchOverlayWidth(viewportWidth: number): number {
  return Math.min(900, Math.max(560, viewportWidth * 0.46))
}

/** The only public entry into either workspace-search lifetime. */
export function open(
  query?: string,
  results?: WorkspaceSearchResult,
  pinned = false,
  session?: Omit<WorkspaceSearchPinRequest, 'query' | 'results'>,
  run = false,
): void {
  const ui = useUIStore.getState()
  if (pinned) {
    ui.closeWorkspaceSearch()
    const detail: WorkspaceSearchPinRequest = {
      ...(session ?? {}),
      query: query ?? '',
      ...(results !== undefined ? { results } : {}),
    }
    window.dispatchEvent(new CustomEvent<WorkspaceSearchPinRequest>(WORKSPACE_SEARCH_PIN_REQUEST, { detail }))
    return
  }

  if (query === undefined && results === undefined && ui.workspaceSearchInvocation) {
    const input = document.querySelector<HTMLInputElement>('[data-testid="workspace-search-overlay"] input[data-search-query]')
    input?.focus()
    input?.select()
    return
  }

  const restoreFocus = ui.workspaceSearchInvocation?.restoreFocus
    ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  ui.openWorkspaceSearch({
    id: ++invocationId,
    query: query ?? '',
    ...(results !== undefined ? { results } : {}),
    ...(run && query?.trim() ? { run: true } : {}),
    width: workspaceSearchOverlayWidth(window.innerWidth),
    height: Math.min(680, Math.max(360, window.innerHeight * 0.76)),
    restoreFocus,
  })
}

/** Open the search overlay and search `query` straight away. */
export function searchWorkspaceFor(query: string): void {
  open(query, undefined, false, undefined, true)
}
