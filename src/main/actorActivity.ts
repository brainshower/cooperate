export type ActorActivitySignal = 'active' | 'idle'

export function createActorActivity() {
  const signals = new Map<string, ActorActivitySignal>()

  return {
    signal: (actorId: string): ActorActivitySignal | undefined => signals.get(actorId),
    arm: (actorId: string, state: ActorActivitySignal): void => {
      signals.set(actorId, state)
    },
    clear: (actorId: string): void => {
      signals.delete(actorId)
    },
  }
}

export const actorActivity = createActorActivity()
