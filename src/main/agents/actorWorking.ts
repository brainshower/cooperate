import type { Actor } from '../../shared/types'
import type { AgentHookEvent } from '../../shared/agentHooks'
let readLifecycle: (panelId: string) => { state: string } | undefined = () => undefined
export function setWorkingLifecycleReader(reader: typeof readLifecycle): void { readLifecycle = reader }

const listeners = new Set<(workspaceId: string) => void>()
export function subscribeTerminalActivity(listener: (workspaceId: string) => void) {
  listeners.add(listener); return () => { listeners.delete(listener) }
}

// Hook state, unlike the activity halo, does not expire during a long tool call.
const terminals = new Map<string, { workspaceId: string; working: boolean; state: 'working' | 'permission-wait' | 'idle' }>()
export function recordTerminalWorking(actorId: string, workspaceId: string, kind: AgentHookEvent['kind']): void {
  const previous = terminals.get(actorId)
  if (kind === 'session-end') terminals.delete(actorId)
  else if (kind === 'turn-start' || kind === 'turn-resume') terminals.set(actorId, { workspaceId, working: true, state: 'working' })
  else if (kind === 'permission-wait' || kind === 'turn-end') terminals.set(actorId, { workspaceId, working: false, state: kind === 'permission-wait' ? 'permission-wait' : 'idle' })
  if (previous !== terminals.get(actorId)) for (const listener of listeners) listener(workspaceId)
}
export function isActorWorking(actor: Actor, workspaceId: string): boolean {
  if (actor.kind !== 'agent' || actor.endedAt !== undefined) return false
  const prefix = `cate-agent:${workspaceId}:`
  if (actor.id.startsWith(prefix)) return readLifecycle(actor.id.slice(prefix.length))?.state === 'working'
  const terminal = terminals.get(actor.id)
  return terminal?.workspaceId === workspaceId && terminal.working
}

export function terminalActivity(actorId: string, workspaceId: string) {
  const state = terminals.get(actorId)
  return state?.workspaceId === workspaceId ? state.state : 'idle'
}
