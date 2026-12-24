import type { Actor, Interrupt } from './types'
import type { BoardHistoryEvent, BoardSnapshot, CardRecord } from './boards'

export interface BoardStatePayload {
  workspaceId: string
  boards: BoardSnapshot[]
  actors: Actor[]
  humanActorId: string
  templates?: Array<{ id: string; name: string }>
}
export interface BoardDetailResult { card: CardRecord; history: BoardHistoryEvent[]; interrupts: Interrupt[] }
