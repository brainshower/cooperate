import type { Interrupt } from '../../shared/types'
import { MessageError } from '../../shared/i18n/messageError'
import { KeyedLock } from '../keyedLock'
import type { InterruptStore } from './interruptStore'

const locks = new KeyedLock()
type ApplyApproval = (record: Interrupt) => Promise<void>

/** Persist intent before the grant; publish membership before resolving the human request.
 *  `refused` names a failure of the grant that means it was turned down with nothing given (the
 *  target can't be joined as it now is): the recorded intent is taken back, so nothing grants it
 *  later without a new answer. Any other failure keeps the intent, to be finished at the next load. */
export function resolveJoinRequest(authority: InterruptStore, id: string, resolution: 'accept' | 'decline' | 'cancel', answeredBy: string, apply: ApplyApproval, options: { validate?: ApplyApproval; publish?: ApplyApproval; hasMembership?: (record: Interrupt) => Promise<boolean>; refused?: (error: unknown) => boolean } = {}): Promise<boolean> {
  return locks.run(id, async () => {
    const record = authority.get(id)
    if (resolution === 'accept' && record?.state === 'answered' && record.joinApproval?.applied) return false
    if (!record || record.reason !== 'join-request' || record.state !== 'pending') throw new MessageError({ key: 'context:interrupts.errors.participationNotPending' }, 'participation-not-pending')
    if (resolution === 'accept') {
      if (!record.joinApproval?.applied) await options.validate?.(record)
      authority.prepareJoinApproval(id, answeredBy, record.joinApproval?.applied ?? false)
      if (!record.joinApproval?.applied) {
        try { await apply(authority.get(id)!) } catch (error) {
          if (options.refused?.(error)) authority.withdrawJoinApproval(id)
          throw error
        }
      }
      authority.prepareJoinApproval(id, answeredBy, true)
      await options.publish?.(authority.get(id)!)
    } else if (record.joinApproval && (!options.hasMembership || await options.hasMembership(record))) {
      throw new MessageError({ key: 'context:interrupts.errors.approvalStarted' }, 'approval-in-progress')
    }
    authority.resolve(id, resolution, { answeredBy, cancelledBy: 'human' })
    return true
  })
}

/** Only unfinished durable intents are replayed, so later membership removal stays effective. */
export async function reconcileJoinApprovals(authority: InterruptStore, workspaceId: string, apply: ApplyApproval, kind?: 'map' | 'board', options: { validate?: ApplyApproval; publish?: ApplyApproval; notify?: ApplyApproval; onError?: (error: unknown) => void } = {}): Promise<void> {
  for (const record of authority.list()) {
    if (record.workspaceId !== workspaceId || record.reason !== 'join-request' || !record.joinApproval) continue
    if (kind && !(kind === 'map' ? 'mapId' in record.payload : 'boardId' in record.payload)) continue
    if (record.state !== 'pending') continue
    try {
      const resolved = await resolveJoinRequest(authority, record.id, 'accept', record.joinApproval.answeredBy, apply, options)
      if (resolved) await options.notify?.(authority.get(record.id)!)
    } catch (error) { options.onError?.(error) }
  }
}
