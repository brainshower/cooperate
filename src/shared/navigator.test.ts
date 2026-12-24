import { describe, it, expect } from 'vitest'
import { navigatorLayout, normalizeNavigatorState, restorableBounds, type DisplayArea } from './navigator'

describe(navigatorLayout, () => {
  it('is one column under 600, two columns from 600 to 979, side by side from 980', () => {
    expect(navigatorLayout(240)).toBe('one')
    expect(navigatorLayout(599)).toBe('one')
    expect(navigatorLayout(600)).toBe('two')
    expect(navigatorLayout(979)).toBe('two')
    expect(navigatorLayout(980)).toBe('side')
    expect(navigatorLayout(2400)).toBe('side')
  })
})

describe(normalizeNavigatorState, () => {
  it('defaults to docked, following', () => {
    expect(normalizeNavigatorState(undefined)).toStrictEqual({ poppedOut: false, follow: true })
    expect(normalizeNavigatorState('nonsense')).toStrictEqual({ poppedOut: false, follow: true })
  })
  it('keeps valid saved values', () => {
    expect(normalizeNavigatorState({ poppedOut: true, follow: false, bounds: { x: 10.4, y: 20, width: 400, height: 800 }, displayId: 7 }))
      .toStrictEqual({ poppedOut: true, follow: false, bounds: { x: 10, y: 20, width: 400, height: 800 }, displayId: 7 })
  })
  it('drops bounds that are malformed or below the minimum size', () => {
    expect(normalizeNavigatorState({ poppedOut: true, bounds: { x: 0, y: 0, width: 'wide', height: 800 } }).bounds).toBeUndefined()
    expect(normalizeNavigatorState({ poppedOut: true, bounds: { x: 0, y: 0, width: 50, height: 800 } }).bounds).toBeUndefined()
  })
})

describe(restorableBounds, () => {
  const laptop: DisplayArea = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }
  const external: DisplayArea = { id: 2, workArea: { x: 1440, y: 0, width: 2560, height: 1440 } }
  const onExternal = { x: 1500, y: 40, width: 400, height: 1000 }

  it('restores the saved bounds when their monitor is still there', () => {
    expect(restorableBounds({ poppedOut: true, follow: true, bounds: onExternal, displayId: 2 }, [laptop, external])).toStrictEqual(onExternal)
  })
  it('docks back when the saved monitor is gone', () => {
    expect(restorableBounds({ poppedOut: true, follow: true, bounds: onExternal, displayId: 2 }, [laptop])).toBeNull()
  })
  it('docks back when most of the window would be off every screen', () => {
    expect(restorableBounds({ poppedOut: true, follow: true, bounds: { x: 1300, y: 0, width: 400, height: 800 }, displayId: 1 }, [laptop])).toBeNull()
  })
  it('has nothing to restore without saved bounds', () => {
    expect(restorableBounds({ poppedOut: true, follow: true }, [laptop])).toBeNull()
  })
})
