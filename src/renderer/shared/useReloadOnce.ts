import { useEffect, useRef, useState } from 'react'

/** A window that worked this long may reload by itself again: one that keeps failing sooner would never stop. */
const WORKED_MS = 60_000

/** A window that failed reloads once by itself before it asks the user to. `subject` is what it shows;
 *  another one has a reload of its own. `hidden`: the failure isn't to be shown, as the reload is on
 *  its way. `again`: what loads now is not the first try. */
export function useReloadOnce({ failure, working, subject = '', reload }: {
  failure: string | null; working: boolean; subject?: string; reload: () => Promise<unknown>
}): { hidden: boolean; again: boolean } {
  const [tried, setTried] = useState<{ subject: string; state: 'unused' | 'reloading' | 'used' }>({ subject, state: 'unused' })
  const state = tried.subject === subject ? tried.state : 'unused'
  const latest = useRef(reload)
  latest.current = reload
  useEffect(() => {
    if (failure === null || state !== 'unused') return
    setTried({ subject, state: 'reloading' })
    void latest.current().catch(() => { /* it is shown as the failure it leaves */ })
      .then(() => setTried(current => current.subject === subject ? { subject, state: 'used' } : current))
  }, [failure, state, subject])
  useEffect(() => {
    if (!working || failure !== null || state !== 'used') return
    const timer = setTimeout(() => setTried({ subject, state: 'unused' }), WORKED_MS)
    return () => clearTimeout(timer)
  }, [working, failure, state, subject])
  return { hidden: failure !== null && state !== 'used', again: state !== 'unused' && !working }
}
