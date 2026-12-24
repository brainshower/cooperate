// Artifacts REQ-030.4 (T-U-061, the quit half): quitting asks once, in one
// window, for the unsent changes of every window, and goes on only when the
// user sent or discarded them.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  holdCloseForUnsentChanges, noteUnsentChanges, noteUnsentQuitAnswer, noteUnsentWindowClosed, noteUnsentWindowReloaded, resetUnsentChanges, setUnsentQuitWindows, settleOtherWindows, settleUnsentChangesBeforeQuit, windowsWithUnsentChanges,
} from './artifactUnsentChanges'

const alive = new Set<number>()
const ask = vi.fn()
const settle = vi.fn(async (_windowId: number, _action: 'send' | 'discard'): Promise<string | null> => null)
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
beforeEach(() => {
  resetUnsentChanges(); ask.mockReset(); settle.mockClear(); alive.clear(); alive.add(1); alive.add(2)
  setUnsentQuitWindows({ isAlive: id => alive.has(id), ask, settle })
})

describe('unsent changes at quit', () => {
  it('T-U-061 with nothing unsent the quit goes on without asking', async () => {
    expect(windowsWithUnsentChanges()).toStrictEqual([])
    await expect(settleUnsentChangesBeforeQuit()).resolves.toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('T-U-061 a window lists its viewers, and an empty or malformed list clears it', () => {
    noteUnsentChanges(1, ['Launch checklist', 'Budget'])
    expect(windowsWithUnsentChanges()).toStrictEqual([1])
    noteUnsentChanges(1, [])
    expect(windowsWithUnsentChanges()).toStrictEqual([])
    noteUnsentChanges(1, 'Launch checklist')
    noteUnsentChanges(2, [3, null])
    expect(windowsWithUnsentChanges()).toStrictEqual([])
  })

  it('T-U-061 the window is asked once, and Send or Discard there lets the quit go on and leaves nothing to ask again', async () => {
    noteUnsentChanges(1, ['Launch checklist'])
    const settled = settleUnsentChangesBeforeQuit()
    await tick()
    expect(ask).toHaveBeenCalledExactlyOnceWith(1, [])
    noteUnsentQuitAnswer(1, true)
    await expect(settled).resolves.toBe(true)
    expect(windowsWithUnsentChanges()).toStrictEqual([])
    await expect(settleUnsentChangesBeforeQuit()).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('T-U-061 Cancel stops the quit and keeps the changes listed, so the next quit asks again', async () => {
    noteUnsentChanges(1, ['Launch checklist'])
    const settled = settleUnsentChangesBeforeQuit()
    await tick()
    noteUnsentQuitAnswer(1, false)
    await expect(settled).resolves.toBe(false)
    expect(windowsWithUnsentChanges()).toStrictEqual([1])
    const again = settleUnsentChangesBeforeQuit()
    await tick()
    expect(ask).toHaveBeenCalledTimes(2)
    noteUnsentQuitAnswer(1, true)
    await expect(again).resolves.toBe(true)
  })

  it('T-U-061 two windows get one question, in the focused window, naming the other window\'s artifacts too', async () => {
    noteUnsentChanges(1, ['A']); noteUnsentChanges(2, ['B', 'C'])
    const settled = settleUnsentChangesBeforeQuit(2)
    await tick()
    expect(ask.mock.calls).toStrictEqual([[2, ['A']]])
    // An answer from a window that was not asked changes nothing.
    noteUnsentQuitAnswer(1, false)
    noteUnsentQuitAnswer(2, true)
    await expect(settled).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(windowsWithUnsentChanges()).toStrictEqual([])

    // Without a focused window holding changes, the first window that holds some asks.
    noteUnsentChanges(1, ['A']); noteUnsentChanges(2, ['B']); ask.mockClear()
    const cancelled = settleUnsentChangesBeforeQuit(7)
    await tick()
    expect(ask.mock.calls).toStrictEqual([[1, ['B']]])
    noteUnsentQuitAnswer(1, false)
    await expect(cancelled).resolves.toBe(false)
    expect(windowsWithUnsentChanges()).toStrictEqual([1, 2])
  })

  it('T-U-061 the asked window\'s Send or Discard reaches every other window that holds changes; a failed send says why and keeps that window listed', async () => {
    noteUnsentChanges(1, ['A']); noteUnsentChanges(2, ['B']); noteUnsentChanges(3, ['C']); alive.add(3)
    settle.mockImplementation(async (windowId, action) => action === 'send' && windowId === 3 ? "The agent's chat couldn't be reached. Try again." : null)
    await expect(settleOtherWindows(1, 'send')).resolves.toBe("The agent's chat couldn't be reached. Try again.")
    expect(settle.mock.calls).toStrictEqual([[2, 'send'], [3, 'send']])
    expect(windowsWithUnsentChanges()).toStrictEqual([1, 3])
    // Send again: only the window still holding changes is asked.
    settle.mockResolvedValue(null)
    settle.mockClear()
    await expect(settleOtherWindows(1, 'send')).resolves.toBeNull()
    expect(settle.mock.calls).toStrictEqual([[3, 'send']])
    noteUnsentChanges(2, ['B'])
    settle.mockClear()
    await expect(settleOtherWindows(1, 'discard')).resolves.toBeNull()
    expect(settle.mock.calls).toStrictEqual([[2, 'discard']])
    expect(windowsWithUnsentChanges()).toStrictEqual([1])
  })

  it('T-U-061 quitting again while the question is open asks nothing new, and both quits get the one answer', async () => {
    noteUnsentChanges(1, ['A'])
    const first = settleUnsentChangesBeforeQuit()
    const second = settleUnsentChangesBeforeQuit()
    await tick()
    expect(ask).toHaveBeenCalledTimes(1)
    noteUnsentQuitAnswer(1, false)
    await expect(first).resolves.toBe(false)
    await expect(second).resolves.toBe(false)
    // Asked once more by the next quit, not by the one that came during the question.
    await tick()
    expect(ask).toHaveBeenCalledTimes(1)
    const third = settleUnsentChangesBeforeQuit()
    await tick()
    expect(ask).toHaveBeenCalledTimes(2)
    noteUnsentQuitAnswer(1, true)
    await expect(third).resolves.toBe(true)
  })

  it('T-U-061 a window that is gone, or closes while asked, cannot hold the quit', async () => {
    noteUnsentChanges(1, ['A']); noteUnsentChanges(2, ['B'])
    noteUnsentChanges(3, ['C']); alive.add(3)
    alive.delete(1)
    const settled = settleUnsentChangesBeforeQuit()
    await tick()
    expect(ask.mock.calls).toStrictEqual([[2, ['C']]])
    // The asked window closes: the question moves to the window still holding changes.
    noteUnsentWindowClosed(2)
    await tick()
    expect(ask.mock.calls).toStrictEqual([[2, ['C']], [3, []]])
    noteUnsentWindowClosed(3)
    await expect(settled).resolves.toBe(true)
    expect(windowsWithUnsentChanges()).toStrictEqual([])
  })

  it('T-U-061 the asked window\'s page starting again (a crash and reload) moves the question on, and the quit still ends', async () => {
    noteUnsentChanges(1, ['A']); noteUnsentChanges(2, ['B'])
    const settled = settleUnsentChangesBeforeQuit(1)
    await tick()
    expect(ask.mock.calls).toStrictEqual([[1, ['B']]])
    // Window 1's renderer crashed and was reloaded in the same window: it is alive, and its dialog is gone.
    noteUnsentWindowReloaded(1)
    await tick()
    expect(ask.mock.calls).toStrictEqual([[1, ['B']], [2, []]])
    expect(windowsWithUnsentChanges()).toStrictEqual([2])
    // A second quit meanwhile joins the same question; the answer ends both.
    const again = settleUnsentChangesBeforeQuit()
    await tick()
    expect(ask).toHaveBeenCalledTimes(2)
    noteUnsentQuitAnswer(2, true)
    await expect(settled).resolves.toBe(true)
    await expect(again).resolves.toBe(true)
    // Nothing is stuck: the next quit goes straight through.
    await expect(settleUnsentChangesBeforeQuit()).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('T-U-061 when the only window asked starts again, the quit goes on with nothing left to ask', async () => {
    noteUnsentChanges(1, ['A'])
    const settled = settleUnsentChangesBeforeQuit()
    await tick()
    noteUnsentWindowReloaded(1)
    await expect(settled).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('T-U-061 a reload of a window that was not asked only clears its list; a late answer from the old page is ignored', async () => {
    noteUnsentChanges(1, ['A']); noteUnsentChanges(2, ['B'])
    const settled = settleUnsentChangesBeforeQuit(1)
    await tick()
    noteUnsentWindowReloaded(2)
    await tick()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(windowsWithUnsentChanges()).toStrictEqual([1])
    noteUnsentQuitAnswer(2, true)
    await tick()
    expect(ask).toHaveBeenCalledTimes(1)
    noteUnsentQuitAnswer(1, false)
    await expect(settled).resolves.toBe(false)
    // With no question open, a reload and a stray answer change nothing.
    noteUnsentWindowReloaded(1)
    noteUnsentQuitAnswer(1, true)
    expect(windowsWithUnsentChanges()).toStrictEqual([])
  })

  it('T-U-061 before the windows are wired in, nothing can be asked and the quit goes on', async () => {
    setUnsentQuitWindows(null)
    noteUnsentChanges(1, ['A'])
    await expect(settleUnsentChangesBeforeQuit()).resolves.toBe(true)
  })
})

describe('unsent changes when a detached window is closed', () => {
  it('T-U-061 a window with nothing unsent, or one that is gone, closes at once', () => {
    const close = vi.fn()
    expect(holdCloseForUnsentChanges(1, close)).toBe(false)
    noteUnsentChanges(3, ['Launch checklist'])
    expect(holdCloseForUnsentChanges(3, close)).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it('T-U-061 the close waits for the question; Send or Discard then closes the window, and the second close passes', () => {
    const close = vi.fn()
    noteUnsentChanges(2, ['Launch checklist'])
    expect(holdCloseForUnsentChanges(2, close)).toBe(true)
    expect(ask).toHaveBeenCalledExactlyOnceWith(2, [])
    // The close button pressed again while the question is open asks nothing new.
    expect(holdCloseForUnsentChanges(2, close)).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    noteUnsentQuitAnswer(2, true)
    expect(close).toHaveBeenCalledTimes(1)
    expect(holdCloseForUnsentChanges(2, close)).toBe(false)
  })

  it('T-U-061 Cancel keeps the window and its changes, and the next close asks again', () => {
    const close = vi.fn()
    noteUnsentChanges(2, ['Launch checklist'])
    expect(holdCloseForUnsentChanges(2, close)).toBe(true)
    noteUnsentQuitAnswer(2, false)
    expect(close).not.toHaveBeenCalled()
    expect(windowsWithUnsentChanges()).toStrictEqual([2])
    expect(holdCloseForUnsentChanges(2, close)).toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('T-U-061 a detached window whose page starts again while its close question is open stays, and its next close passes', () => {
    const close = vi.fn()
    noteUnsentChanges(2, ['Launch checklist'])
    expect(holdCloseForUnsentChanges(2, close)).toBe(true)
    noteUnsentWindowReloaded(2)
    expect(close).not.toHaveBeenCalled()
    // The fresh page holds nothing: the close is not held, and no question is left open for others.
    expect(holdCloseForUnsentChanges(2, close)).toBe(false)
    noteUnsentChanges(1, ['Budget'])
    expect(holdCloseForUnsentChanges(1, close)).toBe(true)
    expect(ask).toHaveBeenLastCalledWith(1, [])
  })
})

describe('a quit while a detached window\'s close question is open', () => {
  it('T-U-061 the quit waits for the one open question; Cancel there stops the quit and nothing is asked again', async () => {
    const close = vi.fn()
    noteUnsentChanges(2, ['Launch checklist'])
    expect(holdCloseForUnsentChanges(2, close)).toBe(true)
    const settled = settleUnsentChangesBeforeQuit()
    await tick()
    // One open question: the quit asked nothing of its own.
    expect(ask).toHaveBeenCalledExactlyOnceWith(2, [])
    noteUnsentQuitAnswer(2, false)
    await expect(settled).resolves.toBe(false)
    await tick()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    expect(windowsWithUnsentChanges()).toStrictEqual([2])
  })

  it('T-U-061 Send or Discard on the close question closes that window, and the quit goes on when nothing else is unsent', async () => {
    const close = vi.fn(() => { alive.delete(2) })
    noteUnsentChanges(2, ['Launch checklist'])
    holdCloseForUnsentChanges(2, close)
    const settled = settleUnsentChangesBeforeQuit()
    await tick()
    noteUnsentQuitAnswer(2, true)
    expect(close).toHaveBeenCalledTimes(1)
    await expect(settled).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('T-U-061 with changes in the main window too, its question comes after the close answer, never beside it, and the window still closes', async () => {
    const close = vi.fn(() => { alive.delete(2) })
    noteUnsentChanges(1, ['Budget']); noteUnsentChanges(2, ['Launch checklist'])
    holdCloseForUnsentChanges(2, close)
    const settled = settleUnsentChangesBeforeQuit(1)
    await tick()
    expect(ask.mock.calls).toStrictEqual([[2, []]])
    noteUnsentQuitAnswer(2, true)
    await tick()
    expect(close).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls).toStrictEqual([[2, []], [1, []]])
    noteUnsentQuitAnswer(1, true)
    await expect(settled).resolves.toBe(true)
  })

  it('T-U-061 the detached window closing by other means while asked lets the quit go on to what is left', async () => {
    noteUnsentChanges(1, ['Budget']); noteUnsentChanges(2, ['Launch checklist'])
    holdCloseForUnsentChanges(2, vi.fn())
    const settled = settleUnsentChangesBeforeQuit(1)
    await tick()
    alive.delete(2); noteUnsentWindowClosed(2)
    await tick()
    expect(ask.mock.calls).toStrictEqual([[2, []], [1, []]])
    noteUnsentQuitAnswer(1, false)
    await expect(settled).resolves.toBe(false)
  })

  it('T-U-061 a close pressed while the quit question is open is held and asks nothing new', async () => {
    const close = vi.fn()
    noteUnsentChanges(1, ['Budget']); noteUnsentChanges(2, ['Launch checklist'])
    const settled = settleUnsentChangesBeforeQuit(1)
    await tick()
    expect(holdCloseForUnsentChanges(2, close)).toBe(true)
    expect(ask).toHaveBeenCalledExactlyOnceWith(1, ['Launch checklist'])
    noteUnsentQuitAnswer(1, true)
    await expect(settled).resolves.toBe(true)
    expect(close).not.toHaveBeenCalled()
  })
})
