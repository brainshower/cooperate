import type { AgentOverview } from '../../../shared/agentOverview'
const bindings = new Map<string, Map<string, string>>()
/** Retain the binding after exit so the agent's color can still be changed. */
export function projectTerminalActors(workspaceId: string, overviews: readonly AgentOverview[]): void {
  const panels = bindings.get(workspaceId) ?? new Map<string, string>()
  bindings.set(workspaceId, panels)
  for (const view of overviews) {
    for (const actor of [view.actor, ...(view.subAgents ?? []).map(child => child.actor)]) {
      if (actor.host === 'terminal' && actor.panelId) panels.set(actor.panelId, actor.id)
    }
  }
}
export function terminalActorForPanel(workspaceId: string, panelId: string): string | undefined {
  return bindings.get(workspaceId)?.get(panelId)
}

/** Rehydrate the main process binding after a renderer reload, including exited agents. */
export async function loadTerminalActorForPanel(workspaceId: string, panelId: string): Promise<string | undefined> {
  if (!bindings.get(workspaceId)?.has(panelId) && window.electronAPI?.panelAttribution) {
    try {
      const result = await window.electronAPI.panelAttribution(workspaceId, panelId)
      if (result.ok && result.terminalActorId) {
        const panels = bindings.get(workspaceId) ?? new Map<string, string>()
        panels.set(panelId, result.terminalActorId); bindings.set(workspaceId, panels)
      }
    } catch { /* The menu stays usable if attribution is unavailable. */ }
  }
  return terminalActorForPanel(workspaceId, panelId)
}
