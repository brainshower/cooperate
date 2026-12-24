// What a chat row in the sidebar shows for its agent's state: a dot colour,
// and a "needs you" chip with the orange dot. Idle, closed and paused show
// nothing, and so does a question you dismissed ('waiting-on-user': still
// pending, but seen; the Pi window keeps its quiet "Waiting for you").
import type { AgentStatus } from './agentOverview'

export type ChatRowTone = 'needs-you' | 'failed' | 'working'

export function chatRowTone(status: AgentStatus | null | undefined): ChatRowTone | null {
  switch (status) {
    case 'working':
    case 'waiting-on-sub-agents':
      return 'working'
    case 'needs-input':
      return 'needs-you'
    case 'failed':
      return 'failed'
    default:
      return null
  }
}

const URGENCY: readonly ChatRowTone[] = ['needs-you', 'failed', 'working']

/** A parent row shows the most urgent state among itself and its workers. */
export function rollUpChatTone(statuses: Iterable<AgentStatus | null | undefined>): ChatRowTone | null {
  const tones = new Set<ChatRowTone>()
  for (const status of statuses) {
    const tone = chatRowTone(status)
    if (tone) tones.add(tone)
  }
  return URGENCY.find(tone => tones.has(tone)) ?? null
}
