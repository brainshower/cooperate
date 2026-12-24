import { useMemo } from 'react'
import type { PanelState, WindowPanelInfo, WorkspaceState } from '../../shared/types'
import { isNavigablePanelType } from '../../shared/panels'
import { useWorkspacePanelTree } from '../lib/workspace/useWorkspacePanelTree'
import { useOtherWindowPanels } from '../stores/windowPanelStore'
import { workspaceDisplayName } from '../lib/fs/displayPath'
import { t } from '../../shared/i18n'
import { isDefaultWorkspaceName } from '../../shared/defaultTitles'

const isSidebarPanel = (panel: Pick<PanelState, 'type'>): boolean =>
  isNavigablePanelType(panel.type) || panel.type === 'canvas' || panel.type === 'extension' || panel.type === 'contextReadout'

export function workspaceTitle(workspace: WorkspaceState): string {
  const lastSegment = workspaceDisplayName(workspace.rootPath) || t('workspace:workspaceTab.untitled')
  return workspace.name && workspace.name !== lastSegment && !isDefaultWorkspaceName(workspace) ? workspace.name : lastSegment
}

export function useWorkspaceSidebarTree(workspaceId: string) {
  // The shared panel tree: ws.panels joined against every canvas store + the
  // dock store, multi-canvas/dock-aware and ghost-filtered. The Cmd+K palette
  // reads the exact same source (see useWorkspacePanelTree), so the overview and
  // the palette can never disagree about which panels exist or where they live.
  const tree = useWorkspacePanelTree(workspaceId)
  const { panels, canvasPanels } = tree
  const childrenByCanvas = Object.fromEntries(Object.entries(tree.childrenByCanvas).map(([id, children]) => [id, children.filter(isSidebarPanel)]))
  const orphanCanvasChildren = tree.orphanCanvasChildren.filter(isSidebarPanel)
  const freePanels = tree.freePanels.filter(isSidebarPanel)
  const orderedPanels = tree.orderedPanels.filter(isSidebarPanel)

  // Panels living in other (detached) windows for this workspace — they dropped
  // out of the local tree above, so list them in their own "Other windows"
  // section, mirroring the local tree: detached canvases as parent rows with
  // their children nested, then top-level panels. Excludes this window's own
  // panels (the union includes them too).
  const allOtherWindowPanels = useOtherWindowPanels(workspaceId, Object.keys(panels))
  const otherWindowPanels = useMemo(() => allOtherWindowPanels.filter(isSidebarPanel), [allOtherWindowPanels])
  const { detachedCanvases, detachedChildrenByCanvas, detachedTopLevel, detachedCount } = useMemo(() => {
    const canvases = otherWindowPanels.filter((p) => p.type === 'canvas')
    const canvasIds = new Set(canvases.map((c) => c.panelId))
    const childrenByCanvas: Record<string, WindowPanelInfo[]> = {}
    const topLevel: WindowPanelInfo[] = []
    for (const p of otherWindowPanels) {
      if (p.type === 'canvas') continue
      // A child whose parent canvas is missing from the union (transiently
      // possible mid-transfer) renders top-level instead of being dropped —
      // mirrors partitionWorkspacePanels' orphan fallback for local rows.
      if (p.parentCanvasId && canvasIds.has(p.parentCanvasId)) (childrenByCanvas[p.parentCanvasId] ??= []).push(p)
      else topLevel.push(p)
    }
    return { detachedCanvases: canvases, detachedChildrenByCanvas: childrenByCanvas, detachedTopLevel: topLevel, detachedCount: otherWindowPanels.length }
  }, [otherWindowPanels])

  return { tree, panels, canvasPanels, childrenByCanvas, orphanCanvasChildren, freePanels,
    detachedCanvases, detachedChildrenByCanvas, detachedTopLevel, detachedCount,
    treeCount: orderedPanels.length + detachedCount }
}
