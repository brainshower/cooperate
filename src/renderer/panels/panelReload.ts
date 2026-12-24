// =============================================================================
// A panel's own Reload, for controls outside the panel (the Windows section of
// the navigation, also from another window). A panel that can reload reports
// the action its own button or menu runs, so its questions about unsaved work
// still appear. Keyed by panel id.
//
// null: the panel is loaded but can't reload now. No entry: it isn't loaded (a
// hidden tab, an editor off screen on a canvas), and its record says whether
// it could.
// =============================================================================

import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { browserPanelUrl, isStartPageUrl, type PanelState } from '../../shared/types'
import { revealPanel } from '../lib/workspace/panelReveal'
import { useAppStore } from '../stores/appStore'

/** Resolves false when the panel isn't ready to reload yet. */
export type PanelReload = () => void | boolean | Promise<void | boolean>

interface PanelReloadStore {
  reloads: Record<string, PanelReload | null>
}

export const usePanelReloads = create<PanelReloadStore>(() => ({ reloads: {} }))

/** Offers `reload` for the panel while mounted; null while it can't reload.
 *  The latest `reload` is the one used. */
export function usePanelReload(panelId: string | undefined, reload: PanelReload | null): void {
  const latest = useRef(reload)
  latest.current = reload
  const offered = !!reload
  useEffect(() => {
    if (!panelId) return
    const handle: PanelReload | null = offered ? () => latest.current?.() : null
    usePanelReloads.setState(state => ({ reloads: { ...state.reloads, [panelId]: handle } }))
    return () => usePanelReloads.setState(state => {
      if (state.reloads[panelId] !== handle) return state
      const { [panelId]: _gone, ...rest } = state.reloads
      return { reloads: rest }
    })
  }, [panelId, offered])
}

function recordCanReload(panel: PanelState): boolean {
  switch (panel.type) {
    case 'extension': return !!panel.extensionId
    case 'artifact': return !!panel.artifactId
    case 'browser': { const url = browserPanelUrl(panel); return !!url && !isStartPageUrl(url) }
    case 'editor': return !!panel.filePath && !panel.diffMode
    case 'document': return !!panel.filePath && (panel.documentType === 'pdf' || panel.documentType === 'docx' || panel.documentType === 'image')
    default: return false
  }
}

export function canReloadPanel(panel: PanelState | undefined): boolean {
  if (!panel) return false
  const live = usePanelReloads.getState().reloads[panel.id]
  return live === undefined ? recordCanReload(panel) : live !== null
}

const READY_ATTEMPTS = 40
const READY_INTERVAL_MS = 50

/** Reload a panel of this window as its own control would. One that isn't
 *  loaded is brought into view, which loads it fresh. */
export async function reloadPanel(workspaceId: string, panelId: string): Promise<void> {
  const panelNow = () => useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.panels[panelId]
  const panel = panelNow()
  if (!panel || !canReloadPanel(panel)) return
  const live = usePanelReloads.getState().reloads[panelId]
  const isEditor = panel.type === 'editor'
  // An editor with unsaved edits asks inside its own window, so show that first.
  if (live === undefined || (isEditor && panel.isDirty)) {
    if (!await revealPanel(workspaceId, panelId, { retry: true })) return
  }
  if (live === undefined && !isEditor) return
  // An editor keeps its text while not loaded, so opening it isn't a reload.
  for (let attempt = 0; attempt < READY_ATTEMPTS; attempt++) {
    const current = panelNow()
    if (!current || !canReloadPanel(current)) return
    const reload = usePanelReloads.getState().reloads[panelId]
    if (reload && await reload() !== false) return
    await new Promise<void>(resolve => setTimeout(resolve, READY_INTERVAL_MS))
  }
}
