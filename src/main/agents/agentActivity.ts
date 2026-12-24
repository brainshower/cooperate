import type { ActivityKind, AgentFailure } from '../../shared/agentOverview'
import { clipActivity, toolActivityMessage } from '../../shared/agentActivity'
import { endOfTurnQuestion } from '../../shared/agentStatus'
import type { AgentFailureCode } from '../../shared/agentErrorMessage'
import { englishText, type MessageRef } from '../../shared/i18n'
interface Flight { name: string; args: Record<string, unknown>; activity: string; activityKind: ActivityKind; activityRef: MessageRef }
/** `activity` is fixed English (CLI, agents); `activityRef` is the message it
 *  was made from, or null when the line is the agent's own text. */
export interface ActivityState {
  tools: Map<string, Flight>; activity: string | null; activityKind: ActivityKind | null; activityRef?: MessageRef | null
  lastActivity: number; question: string | null; failure?: AgentFailure
  reported?: AgentFailure; turnError?: AgentFailure; toolError?: AgentFailure
  failed?: boolean
}
const resultText = (value: unknown): string => {
  if (typeof value === 'string') return value
  const content = (value as { content?: Array<{ type: string; text?: string }> } | undefined)?.content
  return content?.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n') ?? ''
}
export function createAgentActivity(changed: (id: string) => void = () => {}) {
  const listeners = new Set<(id: string) => void>()
  const notify = (id: string) => { changed(id); for (const listener of listeners) listener(id) }
  const states = new Map<string, ActivityState>()
  let persistence: { load(id: string): { failure?: AgentFailure; failed?: boolean }; save(id: string, failure?: AgentFailure, failed?: boolean): void } | undefined
  function get(id: string): ActivityState {
    let state = states.get(id)
    if (!state) {
      const saved = persistence?.load(id)
      state = { tools: new Map(), activity: null, activityKind: null, lastActivity: Date.now(), question: null,
        failure: saved?.failure, failed: saved?.failed,
        ...(saved?.failure?.source === 'tool-call' ? { toolError: saved.failure } : {}),
        ...(saved?.failure?.source === 'turn-error' ? { turnError: saved.failure } : {}),
        ...(saved?.failure?.source === 'reported' ? { reported: saved.failure } : {}) }
      states.set(id, state)
    }
    return state
  }
  function failure(state: ActivityState) { state.failure = state.reported ?? state.turnError ?? state.toolError }
  /** Show one of the app's own sentences. */
  function say(state: ActivityState, key: MessageRef['key'], activityKind: ActivityKind) {
    state.activityRef = { key }; state.activity = englishText(state.activityRef); state.activityKind = activityKind
  }
  /** Show the failure reason; without one, the app's own fallback. */
  function sayFailed(state: ActivityState) {
    if (state.failure) { state.activity = state.failure.text; state.activityRef = null; state.activityKind = 'error' } else say(state, 'overview:activity.failed', 'error')
  }
  return {
    subscribe(listener: (id: string) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setPersistence(value: typeof persistence) { persistence = value },
    get,
    clearQuestion(id: string) {
      const state = get(id)
      state.question = null
      const latest = [...state.tools.values()].at(-1)
      if (latest) { state.activity = latest.activity; state.activityRef = latest.activityRef; state.activityKind = latest.activityKind }
      else if (state.failed) sayFailed(state)
      else { state.activity = null; state.activityRef = null; state.activityKind = null }
      notify(id)
    },
    event(id: string, event: { type: string; [key: string]: unknown }, root = '') {
      const state = get(id)
      if (event.type === 'agent_start') {
        state.question = null; state.turnError = undefined; state.reported = undefined
        // The active failed status clears, while the session's last failed
        // tool remains available if a later turn fails without a better error.
        state.failed = false; failure(state); persistence?.save(id, state.failure, false)
        state.lastActivity = Date.now(); say(state, 'overview:activity.thinking', 'thinking')
      }
      if (['tool_execution_start', 'tool_execution_update', 'tool_execution_end', 'message_update'].includes(event.type)) state.lastActivity = Date.now()
      const callId = String(event.toolCallId ?? '')
      if (event.type === 'tool_execution_start') {
        const name = String(event.toolName ?? 'tool'); const args = (event.args ?? {}) as Record<string, unknown>
        const activity = toolActivityMessage(name, args, root)
        state.tools.set(callId, { name, args, ...activity }); Object.assign(state, activity)
      }
      if (event.type === 'tool_execution_end') {
        const call = state.tools.get(callId)
        if (call && event.isError) state.toolError = { source: 'tool-call', text: clipActivity(`${call.name}: ${resultText(event.result)}`, 500), toolCallId: callId }
        if (call?.name === 'report_outcome' && call.args.outcome === 'failed' && !event.isError) state.reported = { source: 'reported', text: clipActivity(String(call.args.summary ?? ''), 500), toolCallId: callId }
        state.tools.delete(callId)
        const latest = [...state.tools.values()].at(-1)
        if (latest) { state.activity = latest.activity; state.activityRef = latest.activityRef; state.activityKind = latest.activityKind }
        else say(state, 'overview:activity.thinking', 'thinking')
      }
      if (event.type === 'message_update' && !state.tools.size) {
        const thinking = String((event.assistantMessageEvent as { type?: string } | undefined)?.type ?? '').startsWith('thinking')
        if (thinking) say(state, 'overview:activity.thinking', 'thinking'); else say(state, 'overview:activity.writingReply', 'reply')
      }
      failure(state)
      if (state.failure) persistence?.save(id, state.failure, !!state.failed)
      notify(id)
    },
    settled(id: string, lifecycle: string, text: string, error?: string, code?: AgentFailureCode) {
      const state = get(id); state.tools.clear(); state.question = endOfTurnQuestion(text, lifecycle)
      if (error) state.turnError = { source: 'turn-error', text: clipActivity(error, 500), ...(code ? { code } : {}) }
      state.failed = lifecycle === 'failed'
      failure(state)
      if (state.failure || state.failed) persistence?.save(id, state.failure, state.failed)
      // A replied, idle agent has nothing to say: the status chip says it
      // (Voice REQ-044 c2). Only a question or a failure keeps an activity line.
      if (state.question != null) { state.activity = state.question; state.activityRef = null; state.activityKind = state.question ? 'question' : lifecycle === 'failed' ? 'error' : null }
      else if (lifecycle === 'failed') sayFailed(state)
      else { state.activity = null; state.activityRef = null; state.activityKind = null }
      notify(id)
    },
  }
}
export const agentActivity = createAgentActivity()
