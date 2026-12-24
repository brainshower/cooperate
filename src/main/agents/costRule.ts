import type { AgentStats } from '../../shared/agentOverview'
export type ConnectionKind = 'api_key' | 'oauth' | undefined
export interface CostMessage { provider?: string; usage?: { cost?: { total?: number } } }
const accountNames: Record<string, string> = { anthropic: 'Claude', 'openai-codex': 'ChatGPT', 'github-copilot': 'Copilot' }
export function costRule(messages: CostMessage[], connections: Record<string, ConnectionKind>, names: Record<string, string> = {}): Pick<AgentStats, 'cost' | 'costAbsentReason' | 'costAbsentProvider'> {
  let usd = 0
  for (const message of messages) {
    const value = message.usage?.cost?.total
    if (connections[message.provider ?? ''] === 'api_key' && typeof value === 'number' && Number.isFinite(value) && value > 0) usd += value
  }
  if (usd > 0) return { cost: { usd, estimate: true } }
  if (messages.length && messages.every(message => connections[message.provider ?? ''] === 'oauth')) {
    const provider = messages.at(-1)!.provider!
    return { costAbsentReason: 'account', costAbsentProvider: accountNames[provider] ?? (names[provider] ?? provider).replace(/\s*\([^)]*\)/g, '').trim() }
  }
  return { costAbsentReason: 'none' }
}
