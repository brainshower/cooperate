// T-U-23.4.36: bringing a main window forward (Remote Works Like Local REQ-026 AC5). Test Plan:
// remote-works-like-local §4.5.6. Outside a test copy the window is shown when hidden and focused; in a test
// copy nothing comes on screen and the window is recorded on main's E2E bridge instead.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const state = vi.hoisted(() => ({ e2e: false }))

vi.mock(import('./reveal'), () => ({
  get IS_E2E() { return state.e2e },
  revealWindow: vi.fn(),
}))
vi.mock(import('../windowRegistry'), () => ({ focusWindow: vi.fn() }))

const { bringWindowForward } = await import('./bringForward')
const { revealWindow } = await import('./reveal')
const { focusWindow } = await import('../windowRegistry')

function fakeWindow(id: number, { visible = true, minimized = false } = {}): BrowserWindow {
  return { id, isVisible: () => visible, isMinimized: () => minimized } as unknown as BrowserWindow
}

const bridge = () => (globalThis as { __cateE2E?: { broughtForward?: number[] } }).__cateE2E

afterEach(() => {
  vi.clearAllMocks()
  state.e2e = false
  delete (globalThis as { __cateE2E?: unknown }).__cateE2E
})

describe('T-U-23.4.36 bringing a window forward', () => {
  it('focuses the window, showing it first when it is hidden', () => {
    const shown = fakeWindow(7)
    bringWindowForward(shown)
    expect(focusWindow).toHaveBeenCalledWith(shown)
    expect(revealWindow).not.toHaveBeenCalled()

    const hidden = fakeWindow(8, { visible: false })
    bringWindowForward(hidden)
    expect(revealWindow).toHaveBeenCalledWith(hidden)
    expect(focusWindow).toHaveBeenLastCalledWith(hidden)
    expect(bridge()).toBeUndefined()
  })

  it('a minimized window is restored by the focus, not shown again', () => {
    const minimized = fakeWindow(9, { visible: false, minimized: true })
    bringWindowForward(minimized)
    expect(revealWindow).not.toHaveBeenCalled()
    expect(focusWindow).toHaveBeenCalledWith(minimized)
  })

  it('in a test copy nothing is shown or focused; each window is recorded in order', () => {
    state.e2e = true
    bringWindowForward(fakeWindow(3, { visible: false }))
    bringWindowForward(fakeWindow(5))
    expect(revealWindow).not.toHaveBeenCalled()
    expect(focusWindow).not.toHaveBeenCalled()
    expect(bridge()?.broughtForward).toStrictEqual([3, 5])
  })
})
