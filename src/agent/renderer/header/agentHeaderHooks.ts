import { affectsAgentAttention } from '../../../shared/attention'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAgentOverviews } from '../../../renderer/stores/agentOverviewStore'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import type { AgentOverview } from '../../../shared/agentOverview'
import type { Interrupt } from '../../../shared/types'

/** One agent's overview from the renderer store (REQ-027 AC7). */
export function useAgentOverview(workspaceId: string, actorId: string | undefined): AgentOverview | undefined {
  const overviews = useAgentOverviews(workspaceId)
  return actorId ? overviews.find(overview => overview.actor.id === actorId) : undefined
}

const EMPTY: Interrupt[] = []
/** Pending questions this agent asked, for the Needs You pill's count and reveal. */
export function useActorInterrupts(actorId: string | undefined): Interrupt[] {
  const pending = useInterruptStore(state => state.pending)
  if (!actorId) return EMPTY
  return pending.filter(record => record.state === 'pending' && !record.mergedInto && affectsAgentAttention(record) && record.actor.id === actorId)
}

/** Wall clock that re-renders every `intervalMs`, for time in state and ages. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

/** Layout width of an element (unaffected by the canvas zoom transform). */
export function useElementWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.offsetWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? element.offsetWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

/** Quiet time is shared across windows and survives renderer remounts. */
export function quietDuration(lastActivityAt: string | undefined, stalled: boolean, now: number): number | null {
  return stalled && lastActivityAt ? Math.max(0, now - Date.parse(lastActivityAt)) : null
}
