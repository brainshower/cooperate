// =============================================================================
// nodeWorkspaceSelectors — REQ-035 (Research §7.2): the narrow app-store reads a
// canvas node needs, so a record change to a panel on ANOTHER node never
// re-renders this one. T-M-004 measured 2.2 panel-record identity changes per
// second in a working session; with useSelectedWorkspace() every one of them
// re-rendered every CanvasNode and every panel body beneath it.
// =============================================================================

import { useStoreWithEqualityFn } from 'zustand/traditional'
import { shallow } from 'zustand/shallow'
import { useAppStore, type AppStore } from '../stores/appStore'
import type { PanelState, WorktreeMeta } from '../../shared/types'

const EMPTY_PANELS: PanelState[] = []
const EMPTY_WORKTREES: WorktreeMeta[] = []

function selectedWorkspace(s: AppStore) {
  return s.workspaces.find((w) => w.id === s.selectedWorkspaceId)
}

/** The records of exactly these panel ids (undefined for a missing record), in
 *  order; shallow-equal so only a change to one of THESE records re-renders. */
export function selectPanelRecords(s: AppStore, panelIds: readonly string[]): (PanelState | undefined)[] {
  const ws = selectedWorkspace(s)
  if (!ws) return EMPTY_PANELS
  return panelIds.map((id) => ws.panels[id])
}

/** Of these ids, the ones with no record in the workspace (the orphan sweep). */
export function selectOrphanPanelIds(s: AppStore, panelIds: readonly string[]): string[] {
  const ws = selectedWorkspace(s)
  if (!ws) return []
  return panelIds.filter((id) => !ws.panels[id])
}

export function useNodePanelRecords(panelIds: readonly string[]): (PanelState | undefined)[] {
  return useStoreWithEqualityFn(useAppStore, (s) => selectPanelRecords(s, panelIds), shallow)
}

export function useOrphanPanelIds(panelIds: readonly string[]): string[] {
  return useStoreWithEqualityFn(useAppStore, (s) => selectOrphanPanelIds(s, panelIds), shallow)
}

export function useSelectedWorkspaceRootPath(): string {
  return useAppStore((s) => selectedWorkspace(s)?.rootPath ?? '')
}

export function useSelectedWorkspaceWorktrees(): WorktreeMeta[] {
  return useAppStore((s) => selectedWorkspace(s)?.worktrees ?? EMPTY_WORKTREES)
}
