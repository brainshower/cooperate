import type { AgentFailure, AgentStats, ClosedOutcome } from './agentOverview'
import type { MessageRef } from './i18n'
import type { AgentErrorCode } from './agentErrorMessage'
import type { FailurePlace } from './modelServerPlace'
import type { CateAgentModelRef } from './types'

/** Why a sub-agent's line closed. `by` is the agent that closed the window;
 *  absent when the user did. */
export type CloseCause = { code: 'window-closed'; by?: string } | { code: 'ended' }
/** The message for a close cause: "window closed by you". */
export function closeHowRef(cause: CloseCause): MessageRef {
  if (cause.code === 'ended') return { key: 'overview:events.close.how.ended' }
  return cause.by === undefined ? { key: 'overview:events.close.how.windowClosedByYou' } : { key: 'overview:events.close.how.windowClosedBy', params: { name: cause.by } }
}

/** A known reason that work ended; absence on old snapshots means unknown. */
export interface AgentEnding {
  cause: 'assignment-ended' | 'terminated' | 'window-closed' | 'process-exited'
  by?: { kind: 'human' | 'agent'; name: string; actorId: string }
}
export type SessionDisposalCause = 'app-quit' | 'cleanup' | 'process-replacement' | 'view-closed'

export type ChatEvent =
  | { kind: 'spawn'; at: string; toolCallId: string; workers: { actorId?: string; name: string; role: string; goal: string; started: boolean; reason?: string; code?: string }[] }
  | { kind: 'return'; at: string; actorId: string; name: string; outcome: ClosedOutcome; summary: string; failure?: AgentFailure }
  // `how` is the English wording, kept for events saved before `cause` existed
  // and for older readers of the session file; cards render from `cause`.
  | { kind: 'close'; at: string; actorId: string; name: string; how: string; cause?: CloseCause }
  // `by.name` is an agent's name, or the English words "you" / "the agent";
  // `by.who` says which of the two when it is words, and cards render from it.
  | { kind: 'goal'; at: string; actorId: string; subject?: string; from: string | null; to: string; by: { kind: 'agent' | 'human'; actorId?: string; name: string; who?: 'you' | 'agent' } }
  // Voice view, display only (Voice Interface REQ-029 c4, REQ-026 c5, REQ-023 c3).
  | { kind: 'voice-skip'; at: string; toolName: string; toolCallId: string }
  | { kind: 'voice-finished'; at: string; durationMs: number }
  | { kind: 'voice-context'; at: string }
  // Video Support REQ-028 AC6: the workspace file each image of one sent
  // message came from, by position (null: not from a file). Matched to Pi's
  // stored message by its text and image count, since Pi may resize an image
  // before storing it. Never shown.
  | { kind: 'image-paths'; at: string; text: string; paths: Array<string | null> }
  // Always-On Server REQ-018: a turn that failed, with what the live row showed
  // (its code, where it happened, the model that failed), so a reopened chat
  // shows the same row once. `messageAt` is the failed message's own
  // timestamp (Pi's, on the machine that ran it), which ties the record to its
  // row whatever this computer's clock says. Never shown itself.
  | { kind: 'failure'; at: string; code: AgentErrorCode; place?: FailurePlace; model?: CateAgentModelRef; messageAt?: number }
  | { kind: 'snapshot'; at: string; trigger: 'click' | 'before-compaction' | 'final'; ending?: AgentEnding & { workKey: string }; stats: AgentStats; previous?: { at: string; tokens: number; costUsd?: number }; outcome?: ClosedOutcome; tree: { tokens: number; costUsd?: number; subAgents: number; notMetered: number }; compactedTo?: number }

export interface EventMessage { type: 'event'; id: string; event: ChatEvent }
export interface ChatEventEntry { type: 'custom'; id: string; timestamp: string; customType: 'cate.chatEvent'; data: ChatEvent; beforeEntryId?: string }
