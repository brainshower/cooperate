import type {CodingMessage,ToolMessage} from '../codingStore'

/** The reason a quick chat couldn't do its task, above the question it asks instead (C-28). */
export function AskReason({text}:{text:string}) {
  return <p className="mb-2 mt-1 text-[15px] leading-[1.6] text-primary">{text}</p>
}

/** An ordinary question's narrative once asked: the shipped form's agent note (C-27). */
export function AskNote({text}:{text:string}) {
  return <p data-agent-note="" className="mb-2 text-[12px] leading-[1.5] text-secondary">{text}</p>
}

/** What came before an asked question: a blocked ask's reason, or an ordinary ask's narrative as its note. */
export function AskLeadIn({args}:{args:unknown}) {
  const reason=blockedReason(args)
  if (reason) return <AskReason text={reason}/>
  const narrative=askNarrative(args)
  return narrative ? <AskNote text={narrative}/> : null
}

/** The reason an ask gave for not doing the task: only an ask marked `blocked` (chat:selection.system). */
export function blockedReason(args:unknown):string {
  const {reason}=(args ?? {}) as {reason?:unknown}
  return reason==='blocked' ? askNarrative(args) : ''
}

function askNarrative(args:unknown):string {
  const {narrative}=(args ?? {}) as {narrative?:unknown}
  return typeof narrative==='string' ? narrative.trim() : ''
}

/** The question the agent is waiting on, as its tool call. */
export function waitingAsk(messages:CodingMessage[]):ToolMessage|undefined {
  return messages.findLast((m):m is ToolMessage=>m.type==='tool' && m.name==='ask_user' && (m.status==='pending'||m.status==='running'))
}
