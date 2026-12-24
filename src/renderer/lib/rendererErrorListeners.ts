// The renderer's window-wide error listeners: each uncaught error and unhandled
// rejection is logged and sent to the optimization journal, except the browser's
// harmless ResizeObserver notice (a layout change that needed one more frame).

const RESIZE_OBSERVER_LOOP = /^(Uncaught )?ResizeObserver loop (completed with undelivered notifications|limit exceeded)\.?$/

export function isHarmlessBrowserError(message: unknown): boolean {
  return typeof message === 'string' && RESIZE_OBSERVER_LOOP.test(message)
}

function messageOf(value: unknown): unknown {
  return value instanceof Error ? value.message : value
}

interface ErrorLog {
  error: (...args: unknown[]) => void
}

type CaptureRendererError = (message: string, stack?: string) => void

export function installRendererErrorListeners(
  target: EventTarget,
  log: ErrorLog,
  capture: CaptureRendererError | undefined,
): void {
  target.addEventListener('error', (event) => {
    if (!(event instanceof ErrorEvent)) return
    if (isHarmlessBrowserError(event.message) || isHarmlessBrowserError(messageOf(event.error))) return
    log.error('Uncaught error:', event.error ?? event.message)
    capture?.(event.message, event.error instanceof Error ? event.error.stack : undefined)
  })
  target.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = (event as PromiseRejectionEvent).reason
    if (isHarmlessBrowserError(messageOf(reason))) return
    log.error('Unhandled promise rejection:', reason)
    if (reason instanceof Error) capture?.(reason.message, reason.stack)
    else if (typeof reason === 'string') capture?.(reason)
  })
}
