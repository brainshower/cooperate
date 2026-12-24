import type { CodingSessionStats } from '../../shared/types'
export interface StatsEntry {
  id?: string; type: string; provider?: string; modelId?: string
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } }
  message?: { role: string; provider?: string; model?: string; usage?: StatsEntry['usage']; content?: Array<{ type: string }> }
}
/** When Pi has exited, recover final totals from its durable native entries. */
export function statsFromEntries(entries: StatsEntry[], cached?: CodingSessionStats): CodingSessionStats {
  const stats: CodingSessionStats = { userMessages: 0, assistantMessages: 0, toolCalls: 0, toolResults: 0, totalMessages: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, ...(cached?.contextUsage ? { contextUsage: cached.contextUsage } : {}) }
  for (const entry of entries) {
    const message = entry.type === 'message' ? entry.message : undefined
    if (message) {
      stats.totalMessages++
      if (message.role === 'user') stats.userMessages++
      if (message.role === 'toolResult') stats.toolResults++
      if (message.role === 'assistant') { stats.assistantMessages++; stats.toolCalls += Array.isArray(message.content) ? message.content.filter(block => block.type === 'toolCall').length : 0 }
    }
    const usage = message?.usage ?? (entry.type === 'compaction' || entry.type === 'branch_summary' ? entry.usage : undefined)
    if (!usage) continue
    for (const field of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) stats.tokens[field] += usage[field] ?? 0
    stats.cost += usage.cost?.total ?? 0
  }
  stats.tokens.total = stats.tokens.input + stats.tokens.output + stats.tokens.cacheRead + stats.tokens.cacheWrite
  return stats
}

/** Pi may allocate a session path before writing its first native entry. */
export async function readStatsEntries(read: () => Promise<string>): Promise<StatsEntry[]> {
  let text: string
  try { text = await read() } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT' || error instanceof Error && /^ENOENT:/.test(error.message)) return []
    throw error
  }
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as StatsEntry)
}
