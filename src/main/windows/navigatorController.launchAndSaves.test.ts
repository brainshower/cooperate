// NavigatorController: launching somewhere it can't be seen, and which saves
// are written at once versus debounced.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NavigatorController, type NavigatorDeps } from './navigatorController'
import type { NavigatorState } from '../../shared/navigator'

const laptop = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }

function setup(saved: Partial<NavigatorState> = {}) {
  const saves: Array<{ state: NavigatorState; now: boolean }> = []
  const deps: NavigatorDeps = {
    load: () => ({ poppedOut: false, follow: true, ...saved }),
    save: (state, now) => { saves.push({ state, now }) },
    displays: () => [laptop],
    activeMainWindow: () => 10,
    mainWindows: () => [10],
    sendHost: vi.fn(),
    broadcastStatus: vi.fn(),
    presentView: vi.fn(() => true),
    discardView: vi.fn(),
    closeWindow: vi.fn(),
  }
  return { controller: new NavigatorController(deps), saves, deps }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('NavigatorController launch: normal use', () => {
  it('saved bounds on a screen, with no monitor id, reopen there without a save', () => {
    const bounds = { x: 100, y: 100, width: 400, height: 700 }
    const t = setup({ poppedOut: true, bounds })
    expect(t.controller.getState().poppedOut).toBe(true)
    expect(t.saves).toStrictEqual([])
    expect(t.controller.hostMessageFor(10)).toStrictEqual({ generation: 1 })
    expect(t.controller.getState().bounds).toStrictEqual(bounds)
  })
})

describe('NavigatorController launch: exceptions', () => {
  it('saved bounds mostly off every screen (no monitor id) start docked, saved at once', () => {
    // 400x700, only 100 px of its width on the laptop: well under half visible.
    const t = setup({ poppedOut: true, bounds: { x: 1340, y: 100, width: 400, height: 700 } })
    expect(t.controller.getState().poppedOut).toBe(false)
    expect(t.saves).toHaveLength(1)
    expect(t.saves[0]).toMatchObject({ now: true, state: { poppedOut: false } })
    expect(t.controller.hostMessageFor(10)).toBeNull()
  })

  it('saved bounds entirely off every screen start docked', () => {
    const t = setup({ poppedOut: true, bounds: { x: -5000, y: -5000, width: 400, height: 700 } })
    expect(t.controller.getState().poppedOut).toBe(false)
  })

  it('docked at launch with off-screen bounds is left alone (no save)', () => {
    const t = setup({ poppedOut: false, bounds: { x: -5000, y: -5000, width: 400, height: 700 } })
    expect(t.saves).toStrictEqual([])
  })
})

describe('NavigatorController saves: at once or debounced', () => {
  it('a Follow change saves at once', () => {
    const t = setup()
    t.controller.setFollow(false)
    expect(t.saves.at(-1)).toMatchObject({ now: true, state: { follow: false } })
    t.controller.setFollow(true)
    expect(t.saves.at(-1)).toMatchObject({ now: true, state: { follow: true } })
  })

  it('popping out and docking back save at once', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    expect(t.saves.at(-1)).toMatchObject({ now: true, state: { poppedOut: true } })
    t.controller.setPoppedOut(false)
    expect(t.saves.at(-1)).toMatchObject({ now: true, state: { poppedOut: false } })
  })

  it('a bounds change uses the debounced save', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    t.controller.boundsChanged({ x: 10, y: 10, width: 400, height: 700 }, 1)
    expect(t.saves.at(-1)).toMatchObject({ now: false, state: { bounds: { x: 10, y: 10, width: 400, height: 700 }, displayId: 1 } })
  })

  it('a bounds change without a monitor id keeps the saved one', () => {
    const t = setup({ displayId: 1 })
    t.controller.boundsChanged({ x: 10, y: 10, width: 400, height: 700 })
    expect(t.saves.at(-1)).toMatchObject({ now: false, state: { displayId: 1 } })
  })
})
