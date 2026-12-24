import { randomUUID } from 'node:crypto'

const TERMINAL_IDLE_MS = 60_000

export function createToolAllowances(now = Date.now) {
  const turns = new Map<string, { id: string; allows: Set<string>; lastCall?: number; pending: number; stopped: AbortController }>()
  const hookActors = new Set<string>()
  const key = (toolId: string, action: string) => JSON.stringify([toolId, action])
  const end = (actorId: string) => {
    const turn = turns.get(actorId)
    turns.delete(actorId)
    turn?.stopped.abort()
  }
  const current = (actorId: string) => {
    const turn = turns.get(actorId)
    if (turn?.lastCall !== undefined && !turn.pending && now() - turn.lastCall >= TERMINAL_IDLE_MS) {
      end(actorId)
      return undefined
    }
    return turn
  }
  const begin = (actorId: string, lastCall?: number) => {
    end(actorId)
    const turn = { id: randomUUID(), allows: new Set<string>(), lastCall, pending: 0, stopped: new AbortController() }
    turns.set(actorId, turn)
    return turn
  }
  return {
    begin(actorId: string) { begin(actorId) },
    end,
    terminalHook(actorId: string, kind: string) {
      if (kind === 'session-end') {
        end(actorId)
        hookActors.delete(actorId)
        return
      }
      if (!hookActors.has(actorId) || kind === 'turn-start') begin(actorId)
      hookActors.add(actorId)
      if (kind === 'turn-end') end(actorId)
    },
    touchTerminal(actorId: string) {
      const hooked = hookActors.has(actorId)
      const turn = current(actorId) ?? begin(actorId, hooked ? undefined : now())
      if (!hooked) turn.lastCall = now()
      return turn.id
    },
    async waitForApproval<T>(actorId: string, turnId: string, wait: () => Promise<T>): Promise<T> {
      const turn = current(actorId)
      if (turn?.id !== turnId || turn.lastCall === undefined) return wait()
      turn.pending++
      try { return await wait() }
      finally {
        turn.pending--
        turn.lastCall = now()
      }
    },
    current: (actorId: string) => current(actorId)?.id,
    signalForTurn(actorId: string, turnId: string) {
      const turn = current(actorId)
      return turn?.id === turnId ? turn.stopped.signal : AbortSignal.abort()
    },
    covers: (actorId: string, turnId: string, toolId: string, action: string) => {
      const turn = current(actorId)
      return turn?.id === turnId && turn.allows.has(key(toolId, action))
    },
    allow(actorId: string, turnId: string, toolId: string, action: string) {
      const turn = current(actorId)
      if (turn?.id === turnId) turn.allows.add(key(toolId, action))
    },
  }
}

export const toolAllowances = createToolAllowances()
