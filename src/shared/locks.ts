export interface Lock {
  id: string
  resource: string
  holderActorId: string
  sessionKey: string
  acquiredAt: number
  count: number
  waiters: Array<{ actorId: string; sessionKey: string; since: number; deadline?: number }>
}
