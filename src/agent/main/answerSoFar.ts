// The answer a running chat is writing, as far as it has got (Always-On Server
// REQ-006 AC4). The agent's event stream carries only each new piece, never the
// answer so far, so a window or joined screen that opens the chat mid-answer
// would show it from the next piece on. The server app keeps the text so far and
// hands it to each one that joins, as the start of that answer.

type AgentEvent = { type: string; [key: string]: unknown }

/** The text so far after `event`: '' once an answer starts, more with each text
 *  piece, undefined when no answer is being written. */
export function answerSoFar(previous: string | undefined, event: AgentEvent): string | undefined {
  switch (event.type) {
    case 'message_start':
      return (event.message as { role?: unknown } | undefined)?.role === 'assistant' ? '' : previous
    case 'message_update': {
      if (previous === undefined) return previous
      const piece = event.assistantMessageEvent as { type?: unknown; delta?: unknown } | undefined
      return (piece?.type === 'text_delta' || piece?.type === 'output_text_delta') && typeof piece.delta === 'string' ? previous + piece.delta : previous
    }
    case 'message_end':
    case 'agent_end':
      return undefined
    default:
      return previous
  }
}

/** What a window or screen joining mid-answer is sent: the answer's start, then
 *  its text so far as one piece. */
export function answerCatchUp(soFar: string | undefined): AgentEvent[] {
  if (soFar === undefined) return []
  return [
    { type: 'message_start', message: { role: 'assistant', content: [] } },
    ...(soFar ? [{ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: soFar } }] : []),
  ]
}
