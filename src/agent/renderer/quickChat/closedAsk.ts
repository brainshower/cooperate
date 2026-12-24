import type {CodingMessage} from '../codingStore'

/** The error notices caused by closing a chat while it asked: those right after an ask
 *  recorded `closed`, before anything else. Any other error line stays. */
export function closeAborts(messages:CodingMessage[]):Set<string> {
  const ids=new Set<string>()
  let closing=false
  for (const message of messages) {
    if (message.type==='tool' && message.name==='ask_user') closing=message.askUser?.resolution==='closed'
    else if (message.type==='system') { if (closing && message.kind==='error') ids.add(message.id) }
    else closing=false
  }
  return ids
}
