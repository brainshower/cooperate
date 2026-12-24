import { create } from 'zustand'

/** Viewer panels whose artifact is gone, so their tab glyph shows muted
 *  (REQ-006.4, Build Spec C-1 missing state). */
export const useMissingArtifactPanels = create<{ ids: Record<string, true>; set: (panelId: string, missing: boolean) => void }>(set => ({
  ids: {},
  set: (panelId, missing) => set(state => {
    if (!!state.ids[panelId] === missing) return state
    const ids = { ...state.ids }
    if (missing) ids[panelId] = true
    else delete ids[panelId]
    return { ids }
  }),
}))
