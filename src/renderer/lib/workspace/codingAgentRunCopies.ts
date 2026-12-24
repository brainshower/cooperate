// Main keeps every coding agent's run; this window's panel shows a copy. A run
// whose panel isn't here yet (a joined server's runs come as the join starts,
// before its layout is loaded) is shown once the panel is. A window that loads
// after a joined server sent its runs asks main for their latest copies
// (Always-On Server REQ-007 AC2), so a reload shows each run as it stands.

import { useAppStore } from '../../stores/appStore'
import type { CodingAgentRun } from '../../../shared/codingAgentRuns'

/** Follow the coding-agent runs main sends this window; returns the stop. */
export function followCodingAgentRuns(): () => void {
  const waitingRuns = new Map<string, { workspaceId: string; run: CodingAgentRun }>()
  const showRun = (workspaceId: string, run: CodingAgentRun): boolean => {
    const panel = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panels[run.panelId]
    if (!panel) return false
    if (panel.type === 'terminal') useAppStore.getState().setPanelCodingAgentRun(workspaceId, run.panelId, run)
    return true
  }
  const take = (workspaceId: string, run: CodingAgentRun) => {
    const key = `${workspaceId}\0${run.panelId}`
    waitingRuns.delete(key)
    if (!showRun(workspaceId, run)) waitingRuns.set(key, { workspaceId, run })
  }
  let stopped = false
  // A joined server's runs as main holds them: the copy a restored session puts
  // on the panel (saved before the run's last change) gives way to these.
  const joinedRuns = new Map<string, { workspaceId: string; run: CodingAgentRun }>()
  const offRun = window.electronAPI?.onCodingAgentRunChanged?.((workspaceId, run) => {
    const key = `${workspaceId}\0${run.panelId}`
    if (joinedRuns.has(key)) joinedRuns.set(key, { workspaceId, run })
    take(workspaceId, run)
  })
  // Copies main holds from before this window loaded. A change sent after the
  // answer comes after it, so the answer never takes a run back.
  void window.electronAPI?.codingAgentJoinedRuns?.()
    .then(list => {
      if (stopped) return
      for (const { workspaceId, run } of list ?? []) {
        const key = `${workspaceId}\0${run.panelId}`
        if (!joinedRuns.has(key)) joinedRuns.set(key, { workspaceId, run })
        take(workspaceId, joinedRuns.get(key)!.run)
      }
    })
    .catch(() => { /* none to show */ })
  const offWaitingRuns = useAppStore.subscribe(() => {
    for (const { workspaceId, run } of joinedRuns.values()) {
      const panel = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panels[run.panelId] as { type?: string; codingAgentRun?: CodingAgentRun } | undefined
      if (panel?.type === 'terminal' && panel.codingAgentRun !== run) useAppStore.getState().setPanelCodingAgentRun(workspaceId, run.panelId, run)
    }
    if (waitingRuns.size === 0) return
    for (const [key, { workspaceId, run }] of [...waitingRuns]) {
      if (!waitingRuns.has(key)) continue
      waitingRuns.delete(key)
      if (!showRun(workspaceId, run)) waitingRuns.set(key, { workspaceId, run })
    }
  })
  return () => {
    stopped = true
    offRun?.()
    offWaitingRuns()
  }
}
