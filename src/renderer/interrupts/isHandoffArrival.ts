import type { Interrupt } from '../../shared/types'

/** Routine board/map changes belong in the review strip, not attention alerts. */
export function isHandoffArrival(record: Interrupt): boolean {
  return record.reason === 'inform' && 'handoffCursor' in record.payload && !!record.payload.handoffCursor
}
