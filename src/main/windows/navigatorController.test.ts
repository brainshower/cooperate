import { describe, it, expect, vi } from 'vitest'
import { NavigatorController, type NavigatorDeps } from './navigatorController'
import type { NavigatorState } from '../../shared/navigator'

const laptop = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }
const external = { id: 2, workArea: { x: 1440, y: 0, width: 2560, height: 1440 } }
const onExternal = { x: 1500, y: 40, width: 400, height: 1000 }

function setup(saved: Partial<NavigatorState> = {}, opts: { displays?: typeof laptop[]; mains?: number[]; active?: number } = {}) {
  let mains = opts.mains ?? [10]
  let active: number | undefined = opts.active ?? mains[0]
  let displays = opts.displays ?? [laptop, external]
  const saves: NavigatorState[] = []
  const hostMessages: Array<[number, unknown]> = []
  const statuses: unknown[] = []
  const deps: NavigatorDeps = {
    load: () => ({ poppedOut: false, follow: true, ...saved }),
    save: state => { saves.push(state) },
    displays: () => displays,
    activeMainWindow: () => active,
    mainWindows: () => mains,
    sendHost: (id, message) => { hostMessages.push([id, message]) },
    broadcastStatus: status => { statuses.push(status) },
    presentView: vi.fn(() => true),
    discardView: vi.fn(),
    closeWindow: vi.fn(),
  }
  const controller = new NavigatorController(deps)
  return {
    controller, saves, hostMessages, statuses, deps,
    ready: (id: number) => controller.viewReady(id, controller.hostMessageFor(id)!.generation, true),
    focus: (id: number) => { active = id; controller.mainWindowFocused() },
    setMains: (ids: number[]) => { mains = ids; if (active !== undefined && !ids.includes(active)) active = ids[0] },
    setDisplays: (d: typeof laptop[]) => { displays = d },
  }
}

describe('NavigatorController: normal use', () => {
  it('pops out in the active main window, at the saved bounds when their monitor is there', () => {
    const t = setup({ bounds: onExternal, displayId: 2 })
    t.controller.setPoppedOut(true)
    expect(t.controller.getHost()).toBe(10)
    expect(t.hostMessages).toStrictEqual([[10, { generation: 1 }]])
    expect(t.statuses.at(-1)).toStrictEqual({ poppedOut: true, follow: true, mainWindows: 1 })
    expect(t.saves.at(-1)?.poppedOut).toBe(true)
  })

  it('opens at a default place when nothing is saved', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    expect(t.hostMessages).toStrictEqual([[10, { generation: 1 }]])
  })

  it('docking back tells the host to close it, and its close does not count as the person closing it', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    t.controller.setPoppedOut(false)
    expect(t.hostMessages.at(-1)).toStrictEqual([10, null])
    t.controller.windowClosed()
    expect(t.controller.getState().poppedOut).toBe(false)
  })

  it('presents the new sidebar before releasing the previous one and keeps the window open', () => {
    const t = setup({}, { mains: [10, 20] })
    t.controller.setPoppedOut(true)
    t.ready(10)
    t.focus(20)
    expect(t.hostMessages.at(-1)).toStrictEqual([20, { generation: 2 }])
    expect(t.hostMessages).not.toContainEqual([10, null])
    t.ready(20)
    expect(t.deps.presentView).toHaveBeenLastCalledWith({ windowId: 20, generation: 2 })
    expect(t.deps.discardView).toHaveBeenCalledWith({ windowId: 10, generation: 1 })
    expect(t.hostMessages.at(-1)).toStrictEqual([10, null])
    expect(t.deps.closeWindow).not.toHaveBeenCalled()
  })

  it('discards a stale handoff and retains the displayed sidebar when focus returns quickly', () => {
    const t = setup({}, { mains: [10, 20] })
    t.controller.setPoppedOut(true)
    t.ready(10)
    t.focus(20)
    const stale = t.controller.hostMessageFor(20)!.generation
    t.focus(10)
    t.controller.viewReady(20, stale, true)
    expect(t.controller.hostMessageFor(10)).toStrictEqual({ generation: 1 })
    expect(t.deps.presentView).toHaveBeenCalledTimes(1)
    expect(t.hostMessages.at(-1)).toStrictEqual([20, null])
    expect(t.deps.closeWindow).not.toHaveBeenCalled()
  })

  it('keeps the displayed sidebar when the replacement fails', () => {
    const t = setup({}, { mains: [10, 20] })
    t.controller.setPoppedOut(true)
    t.ready(10)
    t.focus(20)
    t.controller.viewReady(20, 2, false)
    expect(t.controller.getHost()).toBe(10)
    expect(t.hostMessages.at(-1)).toStrictEqual([20, null])
    expect(t.deps.closeWindow).not.toHaveBeenCalled()
  })

  it('recreates just a pinned sidebar after its renderer reloads', () => {
    const t = setup({ follow: false }, { mains: [10, 20] })
    t.controller.setPoppedOut(true)
    t.ready(10)
    t.focus(20)
    t.controller.viewClosed({ windowId: 10, generation: 1 })
    expect(t.controller.hostMessageFor(10)).toStrictEqual({ generation: 2 })
    t.ready(10)
    expect(t.deps.closeWindow).not.toHaveBeenCalled()
  })

  it('with Follow off, focusing another main window keeps the host', () => {
    const t = setup({ follow: false }, { mains: [10, 20] })
    t.controller.setPoppedOut(true)
    t.focus(20)
    expect(t.controller.getHost()).toBe(10)
    expect(t.hostMessages).toStrictEqual([[10, { generation: 1 }]])
  })

  it('turning Follow back on moves it to the active main window', () => {
    const t = setup({ follow: false }, { mains: [10, 20] })
    t.controller.setPoppedOut(true)
    t.focus(20)
    t.controller.setFollow(true)
    expect(t.controller.getHost()).toBe(20)
  })

  it('saves bounds and monitor as the window moves, without re-announcing', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    const announced = t.statuses.length
    t.controller.boundsChanged(onExternal, 2)
    expect(t.saves.at(-1)).toMatchObject({ bounds: onExternal, displayId: 2 })
    expect(t.statuses).toHaveLength(announced)
  })

  it('a renderer that starts later learns it hosts, and others learn they do not', () => {
    const t = setup({ poppedOut: true, bounds: onExternal, displayId: 2 }, { mains: [10, 20], active: 10 })
    expect(t.controller.hostMessageFor(10)).toStrictEqual({ generation: 1 })
    expect(t.controller.hostMessageFor(20)).toBeNull()
  })
})

describe('NavigatorController: exceptions', () => {
  it('starts docked when its saved monitor is gone at launch', () => {
    const t = setup({ poppedOut: true, bounds: onExternal, displayId: 2 }, { displays: [laptop] })
    expect(t.controller.getState().poppedOut).toBe(false)
    expect(t.saves.at(-1)?.poppedOut).toBe(false)
    expect(t.controller.hostMessageFor(10)).toBeNull()
  })

  it('docks a user-closed Navigator and lets the same host reopen it at its saved bounds', () => {
    const t = setup({ poppedOut: true, bounds: onExternal, displayId: 2 })
    expect(t.controller.hostMessageFor(10)).toStrictEqual({ generation: 1 })

    t.controller.windowClosed()
    expect(t.controller.getState().poppedOut).toBe(false)
    expect(t.statuses.at(-1)).toMatchObject({ poppedOut: false })
    expect(t.hostMessages.at(-1)).toStrictEqual([10, null])

    t.controller.setPoppedOut(true)
    expect(t.hostMessages.at(-1)).toStrictEqual([10, { generation: 2 }])
  })

  it('its host closing hands it to another main window', () => {
    const t = setup({}, { mains: [10, 20] })
    t.controller.setPoppedOut(true)
    t.setMains([20])
    t.controller.mainWindowClosed(10)
    expect(t.controller.getState().poppedOut).toBe(true)
    expect(t.controller.getHost()).toBe(20)
    expect(t.hostMessages.at(-1)).toStrictEqual([20, { generation: 2 }])
  })

  it('its last host closing keeps it popped out for the next launch', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    t.setMains([])
    t.controller.mainWindowClosed(10)
    expect(t.controller.getState().poppedOut).toBe(true)
    expect(t.controller.getHost()).toBeNull()
  })

  it('quitting with it open keeps it popped out', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    t.controller.quit()
    t.controller.windowClosed()
    expect(t.controller.getState().poppedOut).toBe(true)
  })

  it('unplugging its monitor docks it back; another monitor going away does nothing', () => {
    const t = setup()
    t.controller.setPoppedOut(true)
    t.controller.boundsChanged(onExternal, 2)
    t.controller.displayRemoved(1)
    expect(t.controller.getState().poppedOut).toBe(true)
    t.controller.displayRemoved(2)
    expect(t.controller.getState().poppedOut).toBe(false)
    expect(t.hostMessages.at(-1)).toStrictEqual([10, null])
  })

  it('popping out with no main window does nothing until one exists', () => {
    const t = setup({}, { mains: [] })
    t.controller.setPoppedOut(true)
    expect(t.controller.getHost()).toBeNull()
    expect(t.hostMessages).toStrictEqual([])
  })

  it('setting the same value twice changes nothing', () => {
    const t = setup()
    t.controller.setPoppedOut(false)
    t.controller.setFollow(true)
    expect(t.saves).toStrictEqual([])
    expect(t.statuses).toStrictEqual([])
  })
})
