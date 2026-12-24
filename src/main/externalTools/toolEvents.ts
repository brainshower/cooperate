import type { ToolCallEvent } from '../../shared/externalTools/types'

const RECENT_FINISHED_CALLS = 256

export function createToolEventJournal() {
  const workspaces = new Map<string, Map<string, ToolCallEvent[]>>()
  const listeners = new Set<() => void>()
  return {
    record(event: ToolCallEvent) {
      let calls = workspaces.get(event.workspaceId)
      if (!calls) workspaces.set(event.workspaceId, calls = new Map())
      const earlier = calls.get(event.id) ?? []
      calls.set(event.id, [...earlier, event])
      if (calls.size > RECENT_FINISHED_CALLS) {
        const finished = [...calls].filter(([, events]) => ['end', 'failed'].includes(events.at(-1)!.phase))
        for (const [id] of finished.slice(0, Math.max(0, finished.length - RECENT_FINISHED_CALLS))) calls.delete(id)
      }
      for (const listener of listeners) listener()
    },
    events(workspaceId: string) {
      return [...(workspaces.get(workspaceId)?.values() ?? [])].flat().sort((a, b) => a.at - b.at)
    },
    workspaceIds: () => [...workspaces.keys()],
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const toolEvents = createToolEventJournal()
