export interface AgentErrorSummary {
  summary: string
  status?: string
}

function messageFrom(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const { error, message } = body as { error?: unknown; message?: unknown }
  const nested = error && typeof error === 'object' ? (error as { message?: unknown }).message : undefined
  return [nested, message, error].find((value): value is string => typeof value === 'string' && !!value.trim())?.trim()
}

/** One readable line for an error row. Provider errors arrive as
 * `<status> <JSON body>`; the row shows the body's message and keeps the raw
 * text for the expanded detail. */
export function summarizeAgentError(text: string): AgentErrorSummary {
  const match = /^\s*(?:(\d{3})\s+)?(\{[\s\S]*\})\s*$/.exec(text)
  if (match) {
    try {
      const summary = messageFrom(JSON.parse(match[2]))
      if (summary) return { summary, status: match[1] }
    } catch { /* not JSON; fall through to the first line */ }
  }
  return { summary: text.split('\n').find(line => line.trim())?.trim() ?? text }
}
