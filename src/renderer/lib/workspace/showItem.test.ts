// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ location: vi.fn(), state: vi.fn() }))
vi.mock('./canvasAccess', () => ({ resolvePanelLocation: mocks.location }))
vi.mock('../../stores/canvasStore', () => ({ peekCanvasStoreForPanel: () => ({ getState: mocks.state }) }))
import { frameShownItem, pulseShownItem } from './showItem'

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); document.body.replaceChildren() })

describe('show item', () => {
  it('centers and enlarges an item in its own canvas', () => {
    const canvas = document.createElement('div')
    canvas.dataset.canvasContainer = ''
    canvas.dataset.canvasPanelId = 'canvas'
    const item = document.createElement('div')
    canvas.append(item); document.body.append(canvas)
    canvas.getBoundingClientRect = () => ({ left: 100, top: 50, width: 1000, height: 800 } as DOMRect)
    item.getBoundingClientRect = () => ({ left: 300, top: 200, width: 100, height: 50 } as DOMRect)
    const setZoomAndOffset = vi.fn()
    mocks.location.mockReturnValue({ kind: 'canvas', canvasPanelId: 'canvas' })
    mocks.state.mockReturnValue({ zoomLevel: 0.5, viewportOffset: { x: 0, y: 0 }, setZoomAndOffset })
    frameShownItem('ws', 'panel', item)
    expect(setZoomAndOffset).toHaveBeenCalledWith(1.25, { x: -125, y: -37.5 })
    mocks.location.mockReturnValue({ kind: 'dock' })
    frameShownItem('ws', 'panel', item)
    expect(setZoomAndOffset).toHaveBeenCalledTimes(1)
  })

  it('restarts attention and removes it six seconds after the latest request', () => {
    vi.useFakeTimers()
    const item = document.createElement('div')
    pulseShownItem(item)
    vi.advanceTimersByTime(4000)
    pulseShownItem(item)
    vi.advanceTimersByTime(2000)
    expect(item.hasAttribute('data-show-target-pulse')).toBe(true)
    vi.advanceTimersByTime(4000)
    expect(item.hasAttribute('data-show-target-pulse')).toBe(false)
  })
})
