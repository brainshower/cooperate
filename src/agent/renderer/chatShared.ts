// =============================================================================
// chatShared — small helpers shared across the agent chat message components
// (ChatThread, ChatMessageRow, ChatToolCard, ChatSubagentCard, …). Kept
// dependency-light so any chat component can import without cycles.
// =============================================================================

import { formatTokenCount } from '../../shared/agentFormat'
import { describeToolActivity } from '../../shared/agentActivity'
import { activityIcons } from './ActivityRow'
export { EDIT_NAMES } from '../../shared/fileEditTools'

export function toolIcon(name: string) {
  return activityIcons[describeToolActivity(name).family]
}

export function prettyArgs(args: unknown): string {
  try {
    return typeof args === 'string' ? args : JSON.stringify(args, null, 2)
  } catch {
    return String(args)
  }
}

/** REQ-030 AC2: the chat's short token figure is the shared agent format. */
export const formatTokensShort = formatTokenCount

export function formatTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  } catch {
    return ''
  }
}
