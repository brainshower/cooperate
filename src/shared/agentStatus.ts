import type { AgentStatus, PauseLabel } from './agentOverview'
export const AGENT_STALL_AFTER_MS = 300000
export interface AgentStatusInput {
  endedAt?: string
  pendingInterrupt?: boolean
  waitingOnUser?: boolean
  question?: string | null
  lifecycle?: string
  terminalWorking?: boolean
  inFlightTools?: string[]
  /** Direct children only; callers assemble lineage before deriving status. */
  children?: Array<{ status: AgentStatus; pause?: PauseLabel }>
}
export function deriveAgentStatus(input: AgentStatusInput): AgentStatus {
  if (input.endedAt) return 'closed'
  if (input.pendingInterrupt || input.question) return 'needs-input'
  if (input.waitingOnUser) return 'waiting-on-user'
  if (input.lifecycle === 'failed') return 'failed'
  if (input.inFlightTools?.some(name => name === 'agent_wait' || name === 'spawn_agent')) return 'waiting-on-sub-agents'
  const working = input.lifecycle === 'working' || input.terminalWorking
  if (!working && input.children?.some(child => child.status !== 'closed' && (child.pause || child.status !== 'idle'))) return 'waiting-on-sub-agents'
  return working ? 'working' : 'idle'
}
export function aggregateAgentStatus(statuses: AgentStatus[]): AgentStatus {
  return (['needs-input', 'waiting-on-user', 'failed', 'waiting-on-sub-agents', 'working'] as const).find(status => statuses.includes(status)) ?? 'idle'
}
export function isAgentStalled(status: AgentStatus, host: 'pi' | 'terminal', lastActivity: number, inFlightCount: number, now = Date.now()): boolean {
  return host === 'pi' && status === 'working' && inFlightCount === 0 && now - lastActivity >= AGENT_STALL_AFTER_MS
}
export function endOfTurnQuestion(text: string, state: string): string | null {
  if (state !== 'settled') return null
  // A fenced trailing block is code, even if its last content line is a question.
  if (/(?:^|\n)\s*(?:```|~~~)[^\n]*\s*$/.test(text.trim())) return null
  const visible = text.trim().replace(/[\s)\]"'”’*_`\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]+$/gu, '')
  if (!visible.endsWith('?')) return null
  const sentences = visible.slice(0, -1).split(/(?:[.!?]\s+|\n)/)
  return `${sentences.at(-1)?.trim() ?? ''}?`
}
