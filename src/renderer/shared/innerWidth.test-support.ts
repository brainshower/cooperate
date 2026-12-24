import { act } from 'react'

/** jsdom has no layout: every element reports this inner width, and observers fire on change. */
export function installInnerWidth() {
  let width = 0
  const callbacks = new Set<() => void>()
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!
  const originalObserver = globalThis.ResizeObserver
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: () => void) {}
    observe() { callbacks.add(this.callback) }
    unobserve() {}
    disconnect() { callbacks.delete(this.callback) }
  } as unknown as typeof ResizeObserver
  return {
    set(next: number) { width = next; act(() => { for (const callback of [...callbacks]) callback() }) },
    restore() {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
      if (!Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')) Object.defineProperty(Element.prototype, 'clientWidth', original)
      globalThis.ResizeObserver = originalObserver
    },
  }
}
