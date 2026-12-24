// The actors of this run's voice conversations (Voice Interface REQ-020 c10).
// A voice conversation's agent acts with the human's own map access; the map
// host asks here, so it needs no handle on the Pi sessions themselves.
const actors = new Set<string>()

export const voiceActors = {
  add(actorId: string): void { actors.add(actorId) },
  delete(actorId: string): void { actors.delete(actorId) },
  has(actorId: string): boolean { return actors.has(actorId) },
}
