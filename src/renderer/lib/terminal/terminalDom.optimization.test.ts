// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegistryEntry } from './registryState'

const fixtures = vi.hoisted(() => ({
  registry: new Map<string, RegistryEntry>(),
  requestGrant: vi.fn(async () => true),
  releaseGrant: vi.fn(async () => undefined),
  finalizeReconnect: vi.fn(),
}))
vi.mock('./registryState', () => ({ registry: fixtures.registry, has: (id: string) => fixtures.registry.has(id) }))
vi.mock('./terminalLifecycle', () => ({ finalizeReconnect: fixtures.finalizeReconnect }))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    dispose = vi.fn()
    clearTextureAtlas = vi.fn()
    contextLoss: (() => void) | undefined
    onContextLoss(callback: () => void) { this.contextLoss = callback }
  },
}))

import { attach, clearWebglDisabled, detach, releaseWebglGrant, resetRendering } from './terminalDom'

const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 1

function container(width = 640, height = 480) {
  const element = document.createElement('div')
  const dimensions = { width, height }
  Object.defineProperties(element, {
    clientWidth: { get: () => dimensions.width }, offsetWidth: { get: () => dimensions.width },
    clientHeight: { get: () => dimensions.height }, offsetHeight: { get: () => dimensions.height },
  })
  element.getBoundingClientRect = () => new DOMRect(0, 0, dimensions.width, dimensions.height)
  document.body.appendChild(element)
  return { element, dimensions }
}

function terminal(id = 'terminal') {
  const monitor = { dispose: vi.fn() }
  const fake = {
    element: undefined as HTMLElement | undefined,
    options: { fontFamily: 'monospace', fontSize: 13, theme: { foreground: '#ffffff' } },
    rows: 24, cols: 80,
    buffer: { active: { baseY: 100, viewportY: 37 } },
    _core: { _coreBrowserService: { _screenDprMonitor: monitor } },
    open: vi.fn((target: HTMLElement) => {
      fake.element = document.createElement('div')
      const viewport = document.createElement('div')
      viewport.className = 'xterm-viewport'
      fake.element.appendChild(viewport)
      target.appendChild(fake.element)
    }),
    loadAddon: vi.fn(), refresh: vi.fn(),
    resize: vi.fn((cols: number, rows: number) => { fake.cols = cols; fake.rows = rows }),
    scrollToLine: vi.fn((line: number) => { fake.buffer.active.viewportY = line }),
    scrollToBottom: vi.fn(() => { fake.buffer.active.viewportY = fake.buffer.active.baseY }),
  }
  const entry = {
    terminal: fake,
    fitAddon: { proposeDimensions: vi.fn(() => ({ cols: 80, rows: 24 })) },
    webglAddon: null, cleanupListeners: [], lastScrollTop: 0,
    hasScrollListener: false, hasVisibilityListener: false,
    ptyId: `pty-${id}`, workspaceId: 'workspace', alive: true,
  } as unknown as RegistryEntry
  fixtures.registry.set(id, entry)
  return { id, entry, fake, monitor }
}

async function settle() {
  // Resolve the asynchronous context grant before draining the actual attach
  // frame callbacks, including the detached-window repaint safeguards.
  await Promise.resolve()
  await Promise.resolve()
  for (let frame = 0; frames.size && frame < 12; frame++) {
    const callbacks = [...frames.values()]
    frames.clear()
    for (const callback of callbacks) callback(frame * 16)
    await Promise.resolve()
  }
  expect(frames.size).toBe(0)
}

beforeEach(() => {
  vi.clearAllMocks()
  fixtures.requestGrant.mockResolvedValue(true)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++; frames.set(id, callback); return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('electronAPI', { webglRequestGrant: fixtures.requestGrant, webglReleaseGrant: fixtures.releaseGrant })
})

afterEach(() => {
  for (const [id, entry] of fixtures.registry) {
    for (const cleanup of entry.cleanupListeners.splice(0)) cleanup()
    releaseWebglGrant(id)
    clearWebglDisabled(id)
  }
  fixtures.registry.clear()
  frames.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('terminal renderer re-show safeguards', () => {
  it('keeps the renderer across repeated same-container hides without clearing another terminal atlas', async () => {
    const current = terminal(), sibling = terminal('sibling')
    const home = container(), siblingHome = container()
    attach(current.id, home.element); attach(sibling.id, siblingHome.element)
    await settle()
    const renderer = current.entry.webglAddon!, siblingRenderer = sibling.entry.webglAddon!
    vi.mocked(renderer.clearTextureAtlas).mockClear()
    vi.mocked(siblingRenderer.clearTextureAtlas).mockClear()
    sibling.fake.refresh.mockClear()
    current.fake.buffer.active.viewportY = 37

    for (let cycle = 0; cycle < 10; cycle++) {
      detach(current.id, home.element)
      expect(current.fake.element?.isConnected).toBe(false)
      attach(current.id, home.element)
      await settle()
      expect(current.entry.webglAddon).toBe(renderer)
      expect(current.fake.element?.parentElement).toBe(home.element)
      expect(current.fake.buffer.active.viewportY).toBe(37)
    }
    expect(renderer.dispose).not.toHaveBeenCalled()
    expect(renderer.clearTextureAtlas).not.toHaveBeenCalled()
    expect(siblingRenderer.clearTextureAtlas).not.toHaveBeenCalled()
    expect(sibling.fake.refresh).not.toHaveBeenCalled()
    expect(fixtures.requestGrant).toHaveBeenCalledTimes(2)
  })

  it('recreates after a real container move and resynchronizes the shared atlas', async () => {
    const current = terminal(), sibling = terminal('sibling')
    const home = container(), destination = container(), siblingHome = container()
    attach(current.id, home.element); attach(sibling.id, siblingHome.element)
    await settle()
    const oldRenderer = current.entry.webglAddon!, siblingRenderer = sibling.entry.webglAddon!
    vi.mocked(siblingRenderer.clearTextureAtlas).mockClear()
    detach(current.id, home.element)
    attach(current.id, destination.element)
    await settle()
    expect(oldRenderer.dispose).toHaveBeenCalledTimes(1)
    expect(current.entry.webglAddon).not.toBe(oldRenderer)
    expect(current.entry.webglAddon).not.toBeNull()
    expect(siblingRenderer.clearTextureAtlas).toHaveBeenCalled()
    expect(fixtures.requestGrant).toHaveBeenCalledTimes(2)
  })

  it.each(['width', 'height'] as const)('recreates when hidden container %s changes', async dimension => {
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    const oldRenderer = current.entry.webglAddon!
    detach(current.id, home.element)
    home.dimensions[dimension] += 100
    attach(current.id, home.element); await settle()
    expect(oldRenderer.dispose).toHaveBeenCalledTimes(1)
    expect(current.entry.webglAddon).not.toBe(oldRenderer)
    expect(current.entry.webglAddon).not.toBeNull()
  })

  it('recreates when device-pixel ratio changes while hidden', async () => {
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    const oldRenderer = current.entry.webglAddon!
    detach(current.id, home.element)
    vi.stubGlobal('devicePixelRatio', 2)
    attach(current.id, home.element); await settle()
    expect(oldRenderer.dispose).toHaveBeenCalledTimes(1)
    expect(current.entry.webglAddon).not.toBe(oldRenderer)
    expect(current.entry.webglAddon).not.toBeNull()
  })

  it('does not infer a reusable renderer from a zero-sized detach', async () => {
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    const oldRenderer = current.entry.webglAddon!
    home.dimensions.width = 0
    detach(current.id, home.element)
    home.dimensions.width = 640
    attach(current.id, home.element); await settle()
    expect(oldRenderer.dispose).toHaveBeenCalledTimes(1)
    expect(current.entry.webglAddon).not.toBe(oldRenderer)
  })

  it.each(['font', 'theme'])('recreates when %s changes while hidden', async change => {
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    const oldRenderer = current.entry.webglAddon!
    detach(current.id, home.element)
    if (change === 'font') current.fake.options.fontSize = 18
    else current.fake.options.theme.foreground = '#111111'
    attach(current.id, home.element); await settle()
    expect(oldRenderer.dispose).toHaveBeenCalledTimes(1)
    expect(current.entry.webglAddon).not.toBe(oldRenderer)
    expect(current.entry.webglAddon).not.toBeNull()
  })

  it.each(['context-loss', 'reset-rendering'])('retains DOM fallback after %s while hidden', async cause => {
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    const oldRenderer = current.entry.webglAddon!
    detach(current.id, home.element)
    if (cause === 'reset-rendering') resetRendering(current.id)
    else (oldRenderer as unknown as { contextLoss(): void }).contextLoss()
    attach(current.id, home.element); await settle()
    expect(oldRenderer.dispose).toHaveBeenCalledTimes(1)
    expect(current.entry.webglAddon).toBeNull()
    expect(fixtures.releaseGrant).toHaveBeenCalledWith(current.id)
    expect(fixtures.requestGrant).toHaveBeenCalledTimes(1)
    expect(current.fake.element?.parentElement).toBe(home.element)
  })

  it('leaves a denied context grant on the DOM renderer', async () => {
    fixtures.requestGrant.mockResolvedValue(false)
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    detach(current.id, home.element)
    attach(current.id, home.element); await settle()
    expect(current.entry.webglAddon).toBeNull()
    expect(current.fake.loadAddon).not.toHaveBeenCalled()
    expect(current.fake.element?.parentElement).toBe(home.element)
  })

  it('still repaints the shared atlas when the window becomes visible', async () => {
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    const renderer = current.entry.webglAddon!
    vi.mocked(renderer.clearTextureAtlas).mockClear()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(renderer.clearTextureAtlas).toHaveBeenCalledTimes(1)
  })
})

describe('xterm screen DPR monitor cleanup', () => {
  it('registers first-open monitor cleanup exactly once across reattachments', async () => {
    const current = terminal(), home = container()
    attach(current.id, home.element); await settle()
    for (let cycle = 0; cycle < 5; cycle++) {
      detach(current.id, home.element)
      attach(current.id, home.element); await settle()
    }
    expect(current.fake.open).toHaveBeenCalledTimes(1)
    expect(current.monitor.dispose).not.toHaveBeenCalled()
    // This is the same cleanup list drained by terminalLifecycle.disposeEntry;
    // executing it verifies monitor ownership without counting unrelated hooks.
    for (const cleanup of current.entry.cleanupListeners.splice(0)) cleanup()
    expect(current.monitor.dispose).toHaveBeenCalledTimes(1)
  })
})
