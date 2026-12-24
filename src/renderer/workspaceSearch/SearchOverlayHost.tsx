import React, { useEffect } from 'react'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { setPendingReveal } from '../lib/editor/editorReveal'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { SearchOverlay } from './SearchOverlay'
import {
  open as openWorkspaceSearch,
  WORKSPACE_SEARCH_PIN_REQUEST,
} from './entryPoint'
import type { WorkspaceSearchPinMainRequest, WorkspaceSearchPinRequest } from '../../shared/workspaceSearch'
import { openWorkspaceSearchHit } from './openHit'
import { searchHitPlacement, searchPinPlacement } from './pinnedPlacement'

interface SearchOverlayHostProps {
  workspaceId: string
  routePinsToMain?: boolean
}

/** One process-local overlay host, mounted by every shell that owns shortcuts. */
export function SearchOverlayHost({ workspaceId, routePinsToMain = false }: SearchOverlayHostProps): React.JSX.Element | null {
  const invocation = useUIStore((state) => state.workspaceSearchInvocation)

  useEffect(() => {
    const pin = (event: Event): void => {
      const detail = (event as CustomEvent<WorkspaceSearchPinRequest>).detail
      if (routePinsToMain) {
        void window.electronAPI.workspaceSearchPinInMain(detail)
        return
      }
      createPinnedSearch(workspaceId, detail, false)
    }
    window.addEventListener(WORKSPACE_SEARCH_PIN_REQUEST, pin)
    return () => window.removeEventListener(WORKSPACE_SEARCH_PIN_REQUEST, pin)
  }, [routePinsToMain, workspaceId])

  useEffect(() => {
    if (routePinsToMain) return
    return window.electronAPI.onWorkspaceSearchPinFromDock?.((request: WorkspaceSearchPinMainRequest) => {
      createPinnedSearch(request.workspaceId, request, true)
    })
  }, [routePinsToMain])

  if (!invocation) return null

  const close = (): void => useUIStore.getState().closeWorkspaceSearch()
  return (
    <SearchOverlay
      key={invocation.id}
      workspaceId={workspaceId}
      invocation={invocation}
      onClose={close}
      // The pin carries the submitted mode and filters with the results, so the
      // pinned panel is in the mode it renders (GAP-029).
      onPin={(initial) => openWorkspaceSearch(initial.query, initial.results, true, {
        ...(initial.mode ? { mode: initial.mode } : {}),
        ...(initial.includes ? { includes: initial.includes } : {}),
        ...(initial.excludes ? { excludes: initial.excludes } : {}),
        ...(initial.isRegex !== undefined ? { isRegex: initial.isRegex } : {}),
        ...(initial.matchCase !== undefined ? { matchCase: initial.matchCase } : {}),
        ...(initial.wholeWord !== undefined ? { wholeWord: initial.wholeWord } : {}),
        ...(initial.respectIgnore !== undefined ? { respectIgnore: initial.respectIgnore } : {}),
        ...(initial.kinds?.length ? { kinds: initial.kinds } : {}),
        ...(initial.extensions?.length ? { extensions: initial.extensions } : {}),
        ...(initial.includeArchived ? { includeArchived: true } : {}),
      })}
      onOpenHit={(hit, modifiers) => {
        return openWorkspaceSearchHit(hit, {
          workspaceId,
          host: 'overlay',
          preserveOverlay: modifiers.preserveSurface,
          target: modifiers.target,
          ...(modifiers.query !== undefined ? { query: modifiers.query } : {}),
          ...(modifiers.onLateNotice ? { onLateNotice: modifiers.onLateNotice } : {}),
        }, {
          openFileAsPanel,
          setPendingReveal,
          canvasPlacement: searchHitPlacement,
          revealFile: (path, activeWorkspaceId) => window.electronAPI.shellShowInFolder(path, activeWorkspaceId),
          openExternalFile: (path, activeWorkspaceId) => window.electronAPI.shellOpenPath(path, activeWorkspaceId),
          dismiss: close,
        }).catch(() => ({ /* REQ-024 AC5: OS/open boundary owns failures. */ }))
      }}
    />
  )
}

function createPinnedSearch(
  workspaceId: string,
  request: WorkspaceSearchPinRequest,
  pinToWorkspaceCanvas: boolean,
): void {
  // The pinned panel starts in the submitted session — mode and filters as
  // well as query and results — so its record agrees with what it renders.
  const initial = {
    workspaceId,
    query: request.query,
    ...(request.results !== undefined ? { results: request.results } : {}),
    ...(request.mode !== undefined ? { mode: request.mode } : {}),
    ...(request.includes !== undefined ? { includes: request.includes } : {}),
    ...(request.excludes !== undefined ? { excludes: request.excludes } : {}),
    ...(request.isRegex !== undefined ? { isRegex: request.isRegex } : {}),
    ...(request.matchCase !== undefined ? { matchCase: request.matchCase } : {}),
    ...(request.wholeWord !== undefined ? { wholeWord: request.wholeWord } : {}),
    ...(request.respectIgnore !== undefined ? { respectIgnore: request.respectIgnore } : {}),
    ...(request.kinds?.length ? { kinds: request.kinds } : {}),
    ...(request.extensions?.length ? { extensions: request.extensions } : {}),
    ...(request.includeArchived ? { includeArchived: true } : {}),
  }
  const placement = searchPinPlacement(workspaceId, pinToWorkspaceCanvas)
  if (placement) useAppStore.getState().createSearch(workspaceId, initial, undefined, placement)
  else useAppStore.getState().createSearch(workspaceId, initial)
}
