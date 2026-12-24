import { useCallback, useRef, useState } from 'react'

/**
 * What `read` makes of an element's inner width, kept current as it resizes. `clientWidth` is in
 * the content's own pixels, so canvas zoom doesn't change it. Re-renders only when the answer does.
 * The ref is a callback because some panels mount the element after a loading state.
 */
export function useInnerWidth<T extends number | boolean>(read: (width: number) => T): [ref: (element: HTMLElement | null) => void, value: T] {
  const reader = useRef(read)
  reader.current = read
  const observer = useRef<ResizeObserver | null>(null)
  const [value, setValue] = useState<T>(() => read(0))
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!element) return
    const measure = () => setValue(reader.current(element.clientWidth))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    observer.current = new ResizeObserver(measure)
    observer.current.observe(element)
  }, [])
  return [ref, value]
}
