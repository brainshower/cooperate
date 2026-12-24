// =============================================================================
// When an install or a replace asks the user (Extensions Requirements REQ-008).
// =============================================================================

import { addedAccess, type AccessEntry } from '../../shared/extensionDeclaration'

export interface ApprovalQuestion {
  /** The installed extension with that id, if any (a removed one is not installed). */
  installed: { approvedInChat: string | null; access: AccessEntry[] } | null
  /** Actor id of the calling chat; null for a caller with no chat. */
  chat: string | null
  /** What the new version can reach. */
  access: AccessEntry[]
}

/** A new extension always asks. A replace asks when the new version can reach
 *  more, or when the calling chat is not the chat of the most recent approval. */
export function approvalFor(question: ApprovalQuestion): { ask: boolean; added: AccessEntry[] } {
  if (!question.installed) return { ask: true, added: [] }
  const added = addedAccess(question.installed.access, question.access)
  const sameChat = question.chat !== null && question.installed.approvedInChat === question.chat
  return { ask: added.length > 0 || !sameChat, added }
}
