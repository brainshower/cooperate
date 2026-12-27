// Next and Previous Tab cycle within the active window's physical tab stack.

import { releaseTextFocus } from '../editor/editorFocus'
import { useAppStore } from '../../stores/appStore'
import { getActivePanelId, setActivePanel } from '../activePanel'
import { panelStack } from '../workspace/panelStack'

export type TabDirection = 'next' | 'previous'

export interface TabCyclingEnv {
  activePanelId: () => string | null
  stackFor: (panelId: string) => ReturnType<typeof panelStack>
  setActivePanel: (panelId: string) => void
}

function step(index: number, length: number, direction: TabDirection): number {
  return (index + (direction === 'next' ? 1 : -1) + length) % length
}

/** A single tab keeps focus in its own stack, including in a split window. */
export function cycleTab(direction: TabDirection, env: TabCyclingEnv): 'dockTab' | 'none' {
  const panelId = env.activePanelId()
  if (!panelId) return 'none'
  const destination = env.stackFor(panelId)
  if (!destination || destination.stack.panelIds.length <= 1) return 'none'
  const { panelIds, activeIndex } = destination.stack
  const current = panelIds.indexOf(panelId)
  const index = step(current < 0 ? activeIndex : current, panelIds.length, direction)
  const nextId = panelIds[index]
  if (!destination.select(nextId)) return 'none'
  env.setActivePanel(nextId)
  return 'dockTab'
}

export function cycleActiveTab(direction: TabDirection): 'dockTab' | 'none' {
  const workspaceId = useAppStore.getState().selectedWorkspaceId
  const moved = cycleTab(direction, {
    activePanelId: getActivePanelId,
    stackFor: panelId => panelStack(workspaceId, panelId),
    setActivePanel,
  })
  if (moved === 'dockTab') releaseTextFocus()
  return moved
}
