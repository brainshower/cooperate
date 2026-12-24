import type { PanelState, PanelType } from '../../../shared/types'
import { releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { captureCanvasPanel } from '../workspace/canvasAccess'
import { teardownPanelContent, type PanelRemovalReason } from './panelTeardown'

/** Tear down a panel and every panel hosted by a canvas in one deterministic
 * lifecycle. Layout removal and record storage remain host-owned. */
export function teardownPanelFamily(
  panelId: string,
  panelType: PanelType | undefined,
  reason: PanelRemovalReason,
  panels: Record<string, PanelState>,
): Set<string> {
  const descendants = new Set<string>()
  if (panelType === 'canvas') {
    for (const childId of captureCanvasPanel(panelId).panelIds) descendants.add(childId)
    releaseCanvasStoreForPanel(panelId)
  }
  if (panelType === 'editor') {
    for (const candidate of Object.values(panels)) {
      if (candidate.type === 'outline' && candidate.sourceEditorPanelId === panelId) descendants.add(candidate.id)
    }
  }
  for (const childId of descendants) teardownPanelContent(childId, panels[childId]?.type, reason)
  teardownPanelContent(panelId, panelType, reason)
  return descendants
}
