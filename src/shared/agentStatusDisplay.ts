import type { AgentState } from './types'
import type { AgentStatus } from './agentOverview'
export function statusFromAgentState(state?: AgentState): AgentStatus {
  return state === 'running' ? 'working' : state === 'waitingForInput' ? 'needs-input' : state === 'waitingOnSubAgents' ? 'waiting-on-sub-agents' : state === 'failed' ? 'failed' : 'idle'
}
export function agentStateFromStatus(status: AgentStatus): AgentState {
  return status === 'working' ? 'running' : status === 'needs-input' ? 'waitingForInput' : status === 'waiting-on-sub-agents' ? 'waitingOnSubAgents' : status === 'failed' ? 'failed' : 'notRunning'
}
