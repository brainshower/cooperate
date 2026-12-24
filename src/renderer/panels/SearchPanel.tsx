import React, { useEffect, useRef } from 'react'
import { useAppStore } from '../stores/appStore'
import { searchChoiceReaders, type SearchChoiceRead } from '../context/readers'
import type { PanelProps } from './types'
import { SearchSurface, type SearchSurfaceOpenArgs } from '../workspaceSearch/SearchSurface'
import { openWorkspaceSearchHit } from '../workspaceSearch/openHit'

export default function SearchPanel({ panelId, workspaceId }: PanelProps): React.JSX.Element | null {
  const panel = useAppStore((state) => state.workspaces.find((workspace) => workspace.id === workspaceId)?.panels[panelId])
  // Context Service REQ-020 AC1: the highlighted result and its user-chosen flag
  // are readable from outside the result views through a registered reader.
  const choiceRef = useRef<SearchChoiceRead>({ hit: null, userChosen: false })
  useEffect(() => {
    searchChoiceReaders.register(panelId, () => choiceRef.current)
    return () => searchChoiceReaders.unregister(panelId)
  }, [panelId])
  if (!panel?.search) return null

  const initial: SearchSurfaceOpenArgs = {
    ...panel.search,
    workspaceId,
  }

  const close = (): void => useAppStore.getState().closePanel(workspaceId, panelId)
  const update = (next: SearchSurfaceOpenArgs): void => {
    useAppStore.getState().updatePanelSearch(workspaceId, panelId, {
      ...next,
      query: next.query ?? panel.search!.query,
    })
  }

  return (
    // DGAP-022: no title stripe of its own. Cate's native panel title bar names the
    // search (`Search: <query>`, kept current by updatePanelSearch) and closes it.
    <div data-testid="search-panel" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-surface-1">
      <div
        data-testid="search-panel-results-area"
        className="min-h-0 min-w-0 flex-1 overflow-hidden"
        style={{ overflowX: 'hidden' }}
      >
        <SearchSurface
          host="panel"
          initial={initial}
          readOnlyUntilFocus
          onSessionChange={update}
          onChoiceChange={(choice) => { choiceRef.current = choice }}
          onClose={close}
          onPin={() => close()}
          onOpenHit={(hit, modifiers) => {
            return openWorkspaceSearchHit(hit, {
              workspaceId,
              host: 'panel',
              preserveOverlay: modifiers.preserveSurface,
              target: modifiers.target,
              ...(modifiers.query !== undefined ? { query: modifiers.query } : {}),
              ...(modifiers.onLateNotice ? { onLateNotice: modifiers.onLateNotice } : {}),
            }).catch(() => ({ /* REQ-024 AC5: OS/open boundary owns failures. */ }))
          }}
        />
      </div>
    </div>
  )
}
