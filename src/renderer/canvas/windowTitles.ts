import { collectPanelIds } from '../../shared/collectPanelIds'
import type { CanvasNodeState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'

/** The title a person sees on a canvas window: its first panel's title. */
export function windowTitle(node: CanvasNodeState): string | undefined {
  const panelId = collectPanelIds(node.dockLayout)[0]
  if (!panelId) return undefined
  for (const workspace of useAppStore.getState().workspaces) {
    const title = workspace.panels[panelId]?.title
    if (title) return title
  }
  return undefined
}
