import { describe, expect, it, vi } from 'vitest'
import { requestPanelJump, subscribePanelJump } from './panelJump'

describe('panel jump hand-off', () => {
  it('delivers straight away to a panel that is listening', () => {
    const listener = vi.fn()
    const stop = subscribePanelJump('live', listener)
    requestPanelJump('live', { line: 4 })
    expect(listener).toHaveBeenCalledWith({ line: 4 })
    stop()
  })

  it('holds a request until the panel subscribes, then delivers it once', () => {
    requestPanelJump('mounting', { heading: 'scope' })
    const listener = vi.fn()
    const stop = subscribePanelJump('mounting', listener)
    expect(listener).toHaveBeenCalledExactlyOnceWith({ heading: 'scope' })
    stop()
    const again = vi.fn()
    subscribePanelJump('mounting', again)()
    expect(again).not.toHaveBeenCalled()
  })

  it('keeps only the newest waiting request', () => {
    requestPanelJump('busy', { line: 1 })
    requestPanelJump('busy', { line: 2 })
    const listener = vi.fn()
    subscribePanelJump('busy', listener)()
    expect(listener).toHaveBeenCalledExactlyOnceWith({ line: 2 })
  })

  it('holds requests again after the panel unsubscribes', () => {
    const listener = vi.fn()
    subscribePanelJump('closed', listener)()
    requestPanelJump('closed', { line: 3 })
    expect(listener).not.toHaveBeenCalled()
    const next = vi.fn()
    subscribePanelJump('closed', next)()
    expect(next).toHaveBeenCalledWith({ line: 3 })
  })

  it('an old unsubscribe does not remove a newer listener (remount)', () => {
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = subscribePanelJump('remount', first)
    const stopSecond = subscribePanelJump('remount', second)
    stopFirst()
    requestPanelJump('remount', { line: 9 })
    expect(second).toHaveBeenCalledWith({ line: 9 })
    expect(first).not.toHaveBeenCalled()
    stopSecond()
  })

  it('keeps panels separate', () => {
    const a = vi.fn()
    const stop = subscribePanelJump('a', a)
    requestPanelJump('b', { line: 1 })
    expect(a).not.toHaveBeenCalled()
    stop()
    subscribePanelJump('b', vi.fn())()
  })
})
