/** Extra detail for a reveal: the comment to bring into view on the card or item. */
export interface ResourceRevealOptions { comment?: number }

/** One-shot requests survive a resource's mount/placement and notify live resource panels. */
type Completion = (visible: boolean) => void
type Request = { itemId: string; options?: ResourceRevealOptions; complete?: Completion }
const pending = new Map<string, Request>()
const listeners = new Map<string, (itemId: string, options?: ResourceRevealOptions, complete?: Completion) => void>()
export function requestResourceReveal(panelId: string, itemId: string, options?: ResourceRevealOptions): void {
  const listener = listeners.get(panelId)
  if (listener) listener(itemId, options)
  else { pending.get(panelId)?.complete?.(false); pending.set(panelId, { itemId, ...(options ? { options } : {}) }) }
}

/** Ask a mounted or mounting view to confirm that its target reached the screen. */
export function requestResourceRevealConfirmed(panelId: string, itemId: string, options?: ResourceRevealOptions, timeoutMs = 5000): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const complete: Completion = visible => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (pending.get(panelId)?.complete === complete) pending.delete(panelId)
      resolve(visible)
    }
    const timer = setTimeout(() => complete(false), timeoutMs)
    const listener = listeners.get(panelId)
    if (listener) listener(itemId, options, complete)
    else {
      pending.get(panelId)?.complete?.(false)
      pending.set(panelId, { itemId, ...(options ? { options } : {}), complete })
    }
  })
}
/** The pending request with its options, taken once. */
export function takeResourceRevealRequest(panelId: string): Request | undefined {
  const request = pending.get(panelId)
  pending.delete(panelId)
  return request
}
export function takeResourceReveal(panelId: string): string | undefined {
  return takeResourceRevealRequest(panelId)?.itemId
}
export function subscribeResourceReveal(panelId: string, listener: (itemId: string, options?: ResourceRevealOptions, complete?: Completion) => void): () => void {
  listeners.set(panelId, listener)
  return () => { if (listeners.get(panelId) === listener) listeners.delete(panelId) }
}
