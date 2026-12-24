/** A message in a chat to bring into view: found by its transcript entry, a web
 *  search's tool call, or failing those its role and the start of its text. */
export interface ChatMessageTarget {
  chatId: string
  role: 'user' | 'assistant' | 'tool'
  entryId?: string
  toolCallId?: string
  text: string
  /** Words to flash inside the row. */
  terms?: string[]
}
/** `comment` is the comment index to bring into view on the card or node. */
export interface PanelRevealTarget { cardId?: string; nodeId?: string; comment?: number; line?: number; markdownPreview?: boolean; message?: ChatMessageTarget; attention?: boolean }

const MAX_TEXT = 4000
const shortString = (value: unknown, min = 0): boolean => typeof value === 'string' && value.length >= min && value.length <= MAX_TEXT
function validMessage(value: unknown): value is ChatMessageTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const message = value as Record<string, unknown>
  return Object.keys(message).every(key => ['chatId', 'role', 'entryId', 'toolCallId', 'text', 'terms'].includes(key))
    && shortString(message.chatId, 1)
    && (message.role === 'user' || message.role === 'assistant' || message.role === 'tool')
    && shortString(message.text)
    && (message.entryId === undefined || shortString(message.entryId, 1))
    && (message.toolCallId === undefined || shortString(message.toolCallId, 1))
    && (message.terms === undefined || Array.isArray(message.terms) && message.terms.length <= 20 && message.terms.every(term => shortString(term, 1)))
}
export function validPanelRevealTarget(value: unknown): value is PanelRevealTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const target = value as Record<string, unknown>
  return Object.keys(target).every(key => key === 'nodeId' || key === 'cardId' || key === 'comment' || key === 'line' || key === 'markdownPreview' || key === 'message' || key === 'attention')
    && (target.attention === undefined || typeof target.attention === 'boolean')
    && (target.comment === undefined || typeof target.comment === 'number' && Number.isInteger(target.comment) && target.comment >= 0)
    && (target.markdownPreview === undefined || typeof target.markdownPreview === 'boolean')
    && (target.nodeId === undefined || typeof target.nodeId === 'string' && target.nodeId.length > 0)
    && (target.cardId === undefined || typeof target.cardId === 'string' && target.cardId.length > 0)
    && (target.line === undefined || typeof target.line === 'number' && Number.isInteger(target.line) && target.line > 0)
    && (target.message === undefined || validMessage(target.message))
}
