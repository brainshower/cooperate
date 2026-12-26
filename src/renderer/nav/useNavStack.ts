import { useLayoutEffect, useRef } from 'react'
import { stackInsets } from './navLayout'
import './navStack.css'

// Files gains a second row of actions on hover in narrow columns. Measure the
// real headers in their own window, including collapsed sections.
export function useNavStack(stacked: boolean, sections: string, chats: boolean, searching: boolean, workspace: string) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const stack = ref.current
    if (!stacked || !stack) return
    const headers = [...stack.querySelectorAll<HTMLElement>('[data-nav-section-header], [data-nav-conversations-header]')]
    const measure = () => {
      const heights = headers.map(header => header.offsetHeight)
      const offsets = stackInsets(heights, stack.clientHeight)
      headers.forEach((header, index) => {
        const inset = offsets[index]
        const style = header.parentElement!.style
        style.setProperty('--header-top', inset ? `${inset.top}px` : 'auto')
        style.setProperty('--header-bottom', inset ? `${inset.bottom}px` : 'auto')
        style.setProperty('--after', `${inset?.bottom ?? 0}px`)
        style.setProperty('--before', `${inset ? inset.top + heights[index] : 0}px`)
      })
      stack.toggleAttribute('data-pin-unfiled', heights.reduce((sum, h) => sum + h, 0) + 60 <= stack.clientHeight)
    }
    measure()
    const Observer = stack.ownerDocument.defaultView?.ResizeObserver
    if (!Observer) return
    const observer = new Observer(measure)
    observer.observe(stack)
    headers.forEach(header => observer.observe(header))
    return () => observer.disconnect()
  }, [stacked, sections, chats, searching, workspace])
  // Opening a lower header pinned to the bottom can otherwise leave the
  // entire new body below the viewport. Only reveal newly opened sections.
  const previous = useRef<Set<HTMLElement> | null>(null)
  useLayoutEffect(() => {
    const stack = ref.current
    if (!stack) {
      previous.current = null
      return
    }
    const bodies = stack.querySelectorAll<HTMLElement>('[data-nav-section-body], [data-nav-chats]')
    const current = new Set(bodies)
    if (previous.current) {
      for (const body of current) {
        if (previous.current.has(body)) continue
        const bounds = stack.getBoundingClientRect()
        const start = body.getBoundingClientRect().top
        const before = parseFloat(body.parentElement!.style.getPropertyValue('--before'))
        const after = parseFloat(body.parentElement!.style.getPropertyValue('--after'))
        if (start < bounds.top + before || start + 28 > bounds.bottom - after) {
          stack.scrollTop += start - bounds.top - before
        }
      }
    }
    previous.current = current
  })
  return ref
}
