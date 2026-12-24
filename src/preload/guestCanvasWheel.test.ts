// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const { on, sendToHost } = vi.hoisted(() => ({ on: vi.fn(), sendToHost: vi.fn() }))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { on, sendToHost, invoke: async () => undefined },
}))

const enableChannel = 'cooperate:canvas-wheel-enabled'
const wheelChannel = 'cooperate:canvas-wheel'

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  document.body.replaceChildren()
  Reflect.deleteProperty(document, 'scrollingElement')
})

async function setup(load: () => Promise<unknown>) {
  vi.resetModules()
  const add = vi.spyOn(window, 'addEventListener').mockImplementation(() => undefined)
  await load()
  const [modified, ordinary] = add.mock.calls
    .filter(([type]) => type === 'wheel')
    .map(([, listener]) => listener as (event: WheelEvent) => void)
  const enable = on.mock.calls.find(([channel]) => channel === enableChannel)![1]
  enable(null, true)
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  const target = document.body.appendChild(document.createElement('div'))
  const wheel = (options: Partial<WheelEvent> = {}) => {
    const event = {
      isTrusted: true, defaultPrevented: false, ctrlKey: false, metaKey: false,
      deltaX: 0, deltaY: 20, deltaMode: 0, clientX: 50, clientY: 60,
      composedPath: () => [target, document.body, document.documentElement, document, window],
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...options,
    } as unknown as WheelEvent
    modified(event)
    ordinary(event)
    return event
  }
  return { enable, now, target, wheel }
}

describe.each([
  ['extension', () => import('./extensionHost')],
  ['artifact', () => import('./artifactFrame')],
] as const)('%s guest wheel routing', (_name, load) => {
  it('hands off trusted input from fitting canvas guests and leaves docked and guest-handled input alone', async () => {
    const { enable, now, wheel } = await setup(load)
    wheel({ isTrusted: false })
    wheel({ defaultPrevented: true })
    expect(sendToHost).not.toHaveBeenCalled()

    now.mockReturnValue(151)
    expect(wheel({ deltaX: 12 }).preventDefault).toHaveBeenCalledOnce()
    expect(sendToHost).toHaveBeenLastCalledWith(wheelChannel,
      expect.objectContaining({ deltaX: 12, deltaY: 20, ctrlKey: false }))

    expect(wheel({ ctrlKey: true }).preventDefault).toHaveBeenCalledOnce()
    expect(sendToHost).toHaveBeenLastCalledWith(wheelChannel, expect.objectContaining({ ctrlKey: true }))
    enable(null, false)
    expect(wheel().preventDefault).not.toHaveBeenCalled()
    expect(sendToHost).toHaveBeenCalledTimes(2)
  })

  it('keeps the gesture on a nested scroller through its edge and hands off the next gesture', async () => {
    const { now, target, wheel } = await setup(load)
    target.style.overflowX = 'auto'
    Object.defineProperties(target, { scrollWidth: { value: 300 }, clientWidth: { value: 100 } })
    wheel({ deltaX: 20, deltaY: 0 })
    target.scrollLeft = 200
    now.mockReturnValue(100)
    wheel({ deltaX: 20, deltaY: 0 })
    expect(sendToHost).not.toHaveBeenCalled()

    now.mockReturnValue(251)
    wheel({ deltaX: 20, deltaY: 0 })
    expect(sendToHost).toHaveBeenCalledOnce()
  })

  it('uses the viewport scroll position when the body supplies its overflow style', async () => {
    const { now, wheel } = await setup(load)
    const html = document.documentElement
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: html })
    vi.spyOn(html, 'scrollHeight', 'get').mockReturnValue(400)
    vi.spyOn(html, 'clientHeight', 'get').mockReturnValue(200)
    vi.spyOn(document.body, 'scrollHeight', 'get').mockReturnValue(400)
    vi.spyOn(document.body, 'clientHeight', 'get').mockReturnValue(200)
    html.style.overflowX = 'visible'
    html.style.overflowY = 'visible'
    document.body.style.overflowY = 'auto'
    try {
      wheel()
      expect(sendToHost).not.toHaveBeenCalled()
      now.mockReturnValue(151)
      html.scrollTop = 200
      wheel()
      expect(sendToHost).toHaveBeenCalledOnce()
    } finally {
      html.scrollTop = 0
      html.style.removeProperty('overflow-x')
      html.style.removeProperty('overflow-y')
      document.body.style.removeProperty('overflow-y')
    }
  })
})

it.each([['extension', () => import('./extensionHost')], ['artifact', () => import('./artifactFrame')]] as const)(
  '%s exposes only a positive finite canvas scale to menu CSS', async (_name, load) => {
    await setup(load)
    const zoom = on.mock.calls.find(([channel]) => channel === 'cooperate:canvas-zoom')?.[1]
    expect(zoom).toBeTypeOf('function')
    for (const value of [0.5, 1, 1.5, 2]) {
      zoom(null, value)
      expect(document.documentElement.style.getPropertyValue('--cooperate-canvas-zoom')).toBe(String(value))
    }
    zoom(null, NaN)
    expect(document.documentElement.style.getPropertyValue('--cooperate-canvas-zoom')).toBe('1')
  })

it.each([['extension', () => import('./extensionHost')], ['artifact', () => import('./artifactFrame')]] as const)(
  '%s signals actual zoom changes only, ignoring initial sync and repeated scales', async (_name, load) => {
    await setup(load)
    const zoom = on.mock.calls.find(([channel]) => channel === 'cooperate:canvas-zoom')![1]
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    const changes = () => dispatch.mock.calls.filter(([event]) => event.type === 'cooperate:canvas-zoom-changed')
    zoom(null, 0.5)
    zoom(null, 0.5)
    expect(changes()).toHaveLength(0)
    zoom(null, 2)
    zoom(null, 2)
    expect(changes()).toHaveLength(1)
    zoom(null, 1)
    expect(changes()).toHaveLength(2)
  })
