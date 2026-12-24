import type { PanelState } from '../../../shared/types'

/** The layout used to display pinned pages first, preserving order within each group. */
export function splitMultiPageBrowser(panel: PanelState, panelIdFor: () => string): { panels: PanelState[]; selected: string } | undefined {
  const pages = panel.tabs ?? []
  if (!pages.length || (pages.length === 1 && !Object.hasOwn(pages[0], 'pinned') && panel.activeTabId === pages[0].id)) return
  const ordered = [...pages.filter(page => page.pinned), ...pages.filter(page => !page.pinned)]
  const result = ordered.map(({ pinned: _pinned, ...page }, index): PanelState => ({
    ...panel,
    id: index === 0 ? panel.id : panelIdFor(),
    ...(index === 0 ? {} : { name: undefined }),
    title: pages.length === 1 ? panel.title : page.title || page.url,
    tabs: [page],
    activeTabId: page.id,
  }))
  return { panels: result, selected: result.find(record => record.activeTabId === panel.activeTabId)?.id ?? result[0].id }
}
