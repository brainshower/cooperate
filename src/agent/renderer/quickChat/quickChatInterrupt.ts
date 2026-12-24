import { hasSharedAnswer, isTerminalOwnershipRequest } from '../../../shared/interruptPresentation'
import { affectsAgentAttention } from '../../../shared/attention'
import type { Interrupt } from '../../../shared/types'
import { directAgentKey } from '../directChatSession'
import { create } from 'zustand'

export const useQuickChatAnswerReveal = create<{ workspaceId: string; panelId: string; chatId: string } | null>(() => null)

/** Keep the attention state and the answer surface on the same request. */
export function quickChatCanAnswer(record: Interrupt): boolean {
  if (!hasSharedAnswer(record) || !affectsAgentAttention(record)) return false
  const { payload, source, reason } = record
  return 'toolApproval' in payload || 'toolQuestion' in payload || isTerminalOwnershipRequest(record)
    || ((source === 'ask_user' || source === 'cate-ask' || source === 'extension-dialog')
      && (('questions' in payload && payload.questions.length > 0)
        || ['acquire', 'join-request', 'claim-return-request'].includes(reason)))
}

export function pendingQuickChatInterrupt(records: readonly Interrupt[], workspaceId: string, chatId: string): Interrupt | undefined {
  const actorId = `cate-agent:${workspaceId}:${directAgentKey(chatId)}`
  return records.find(record => record.workspaceId === workspaceId && record.actor.id === actorId
    && record.state === 'pending' && !record.mergedInto && quickChatCanAnswer(record))
}
