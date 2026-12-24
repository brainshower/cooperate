// Which tabs of a stack may be mounted while another is showing. A tab kept mounted while hidden (a browser page, an
// extension, an artifact, a map) starts with its stack only once it is shown or its turn comes: what is on screen
// loads first. One added to the stack later starts at once, and a started one is never stopped.
import { useEffect, useRef, useState } from 'react'
import { whenItsTurn } from '../lib/loading/loadQueue'

export function useStartedTabs(panelIds: readonly string[], activeId: string | undefined, keepsMounted: (panelId: string) => boolean): (panelId: string) => boolean {
  const waitingRef = useRef<Set<string> | null>(null)
  const [, bump] = useState(0)
  const waiting = waitingRef.current ??= new Set(panelIds.filter(id => id !== activeId && keepsMounted(id)))
  for (const id of waiting) if (id === activeId || !panelIds.includes(id)) waiting.delete(id)
  const left = waiting.size
  useEffect(() => {
    if (!left) return
    return whenItsTurn('open', () => {
      for (const id of waitingRef.current!) { waitingRef.current!.delete(id); break }
      bump(count => count + 1)
    })
  }, [left])
  return panelId => !waiting.has(panelId)
}
