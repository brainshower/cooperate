import type { InterruptStore } from './interruptStore'

/** Snapshot first: arrivals during publication remain new alerts. No resolution or agent delivery. */
export function dismissNeedsYou(store: InterruptStore, matches: (record: ReturnType<InterruptStore['listAllPending']>[number]) => boolean, clearQuestion: () => void): { seen: string[]; failed: string[] } {
  const snapshot = store.listAllPending().filter(matches)
  const seen: string[] = [], failed: string[] = []
  for (const record of snapshot) {
    try { store.markSeen(record.id); seen.push(record.id) }
    catch { failed.push(record.id) }
  }
  if (!failed.length) clearQuestion()
  return { seen, failed }
}
