// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { installRendererErrorListeners } from './rendererErrorListeners'

function setup() {
  const target = new EventTarget()
  const log = { error: vi.fn() }
  const capture = vi.fn()
  installRendererErrorListeners(target, log, capture)
  return { target, log, capture }
}

function raiseError(target: EventTarget, message: string, error?: Error): void {
  target.dispatchEvent(new ErrorEvent('error', { message, error }))
}

function rejectWith(target: EventTarget, reason: unknown): void {
  const event = new Event('unhandledrejection') as Event & { reason: unknown }
  event.reason = reason
  target.dispatchEvent(event)
}

describe('renderer error listeners', () => {
  it.each([
    'ResizeObserver loop completed with undelivered notifications.',
    'ResizeObserver loop completed with undelivered notifications',
    'ResizeObserver loop limit exceeded',
  ])('app.unhandled:renderer:ResizeObserver-loop-completed-with-undelivered-notifications — an uncaught "%s" is neither logged nor captured', (message) => {
    const { target, log, capture } = setup()
    raiseError(target, message)
    expect(log.error).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
  })

  it('app.unhandled:renderer:ResizeObserver-loop-completed-with-undelivered-notifications — a rejection with the ResizeObserver message is neither logged nor captured', () => {
    const { target, log, capture } = setup()
    rejectWith(target, new Error('ResizeObserver loop completed with undelivered notifications.'))
    rejectWith(target, 'ResizeObserver loop limit exceeded')
    expect(log.error).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
  })

  it('app.unhandled:renderer — any other uncaught error is still logged and captured', () => {
    const { target, log, capture } = setup()
    const error = new TypeError("Cannot read properties of undefined (reading 'width')")
    raiseError(target, `Uncaught ${error.message}`, error)
    expect(log.error).toHaveBeenCalledWith('Uncaught error:', error)
    expect(capture).toHaveBeenCalledWith(`Uncaught ${error.message}`, error.stack)
  })

  it('app.unhandled:renderer — a message that only mentions ResizeObserver is still logged and captured', () => {
    const { target, log, capture } = setup()
    raiseError(target, 'ResizeObserver is not defined')
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(capture).toHaveBeenCalledWith('ResizeObserver is not defined', undefined)
  })

  it('app.unhandled:renderer — any other unhandled rejection is still logged and captured', () => {
    const { target, log, capture } = setup()
    const reason = new Error('Board card not found')
    rejectWith(target, reason)
    rejectWith(target, 'plain reason')
    expect(log.error).toHaveBeenCalledWith('Unhandled promise rejection:', reason)
    expect(capture).toHaveBeenCalledWith('Board card not found', reason.stack)
    expect(capture).toHaveBeenCalledWith('plain reason')
  })
})
