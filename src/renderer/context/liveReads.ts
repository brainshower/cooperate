// =============================================================================
// liveReads — the production `CaptureReads`: the pipeline's view of the live
// app (stores, registry, DOM), separated from capture.ts so the pipeline's
// structure test can guard the pipeline itself and the unit tests can inject
// their own reads.
// =============================================================================

import type { ContextLocation } from '../../shared/contextCapture'
import type { PanelState } from '../../shared/types'
import { getActivePanelId } from '../lib/activePanel'
import { getCanvasOpsById, resolvePanelLocation } from '../lib/workspace/canvasAccess'
import { useAppStore } from '../stores/appStore'
import { PANEL_REGISTRY } from '../panels/registry'
import type { CaptureReads } from './capture'

function windowType(): string {
  try { return new URLSearchParams(window.location.search).get('type') ?? 'main' } catch { return 'main' }
}

function panelRecord(panelId: string, workspaceId?: string): PanelState | null {
  const state = useAppStore.getState()
  const workspace = state.workspaces.find((candidate) => candidate.id === (workspaceId ?? state.selectedWorkspaceId))
  return workspace?.panels[panelId] ?? null
}

function locationOf(workspaceId: string, panelId: string): ContextLocation | null {
  if (windowType() === 'dock') return { type: 'detached', windowId: window.electronAPI.contextWindowId() }
  const resolved = resolvePanelLocation(workspaceId, panelId)
  if (resolved?.kind === 'canvas') {
    const canvasPanel = panelRecord(resolved.canvasPanelId, workspaceId)
    const nodeId = getCanvasOpsById(resolved.canvasPanelId)?.storeApi.getState().nodeForPanel(panelId) ?? ''
    return {
      type: 'canvas',
      canvasId: resolved.canvasPanelId,
      canvasLabel: canvasPanel?.title || 'Canvas',
      canvasNodeId: nodeId,
    }
  }
  if (resolved?.kind === 'dock') return { type: 'dock', zone: resolved.zone, stackId: resolved.stackId }
  return null
}

export function liveReads(source?: { workspaceId: string; panelId: string }): CaptureReads {
  return {
    now: () => new Date().toISOString(),
    windowId: () => window.electronAPI.contextWindowId(),
    workspace: () => {
      const state = useAppStore.getState()
      const id = source?.workspaceId ?? state.selectedWorkspaceId
      const workspace = state.workspaces.find((candidate) => candidate.id === id)
      return { id, name: workspace?.name ?? '' }
    },
    activePanel: () => {
      const id = source?.panelId ?? getActivePanelId()
      return id ? panelRecord(id, source?.workspaceId) : null
    },
    panelById: id => panelRecord(id, source?.workspaceId),
    contributorFor: (type) => PANEL_REGISTRY[type]?.describeContext,
    location: locationOf,
    selection: () => (typeof window !== 'undefined' ? window.getSelection() : null),
    panelElement: (panelId) => document.querySelector(`[data-panel-host="${CSS.escape(panelId)}"]`),
    send: (record) => window.electronAPI.contextCaptured(record),
  }
}
