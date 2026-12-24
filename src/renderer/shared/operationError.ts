import { i18n, messageText, type MessageRef } from '../../shared/i18n'

function isMessageRef(value: unknown): value is MessageRef {
  return !!value && typeof value === 'object' && 'key' in value && typeof value.key === 'string' && i18n.exists(value.key)
}
/** What to show for a refused board or map operation. Main sends a message
 *  reference for the refusals the UI can reach; its English `message` is the
 *  fallback and stays the technical detail. */
export function failureText(result: object, fallback: string): string {
  if ('messageRef' in result && isMessageRef(result.messageRef)) return messageText(result.messageRef)
  return 'message' in result ? String(result.message) : fallback
}
/** The error a refused operation is thrown as: `message` is the display text,
 *  `code` and the English `detail` ride along. */
export function operationError(result: object, fallback: string): Error {
  return Object.assign(new Error(failureText(result, fallback)), {
    code: 'code' in result ? result.code : undefined,
    detail: 'message' in result ? String(result.message) : undefined,
  })
}
