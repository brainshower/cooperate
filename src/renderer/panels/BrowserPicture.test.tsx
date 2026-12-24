// A joined workspace's browser panel as the server's pictures (Always-On Server
// Phase B, REQ-024 AC1–AC3; Build Spec C-17). Test Plan §4.8.1:
// always-on-server
//
// T-I-23.2.41: the picture's states: First picture (spinner, its words only after
// 1 s), Live (each picture acknowledged once drawn, never before), Stalled (5 s
// with neither a picture nor the server's answer after this screen's input:
// dimmed, Try Again asks the server for a fresh picture; a healthy page that
// doesn't repaint for an input is answered, so it never stalls), the panel hidden (layout says so: no pictures). The wheel on a
// screen not in control is refused and nudges (REQ-020).
// T-I-23.2.40 (Matt, 2026-12-08): the server can't make pages: the panel says so,
// naming the server, and Try Again asks again.
// T-I-23.3.12 (Always-On Server Fixes REQ-010, Test Plan §4.5.1): a rejoin opens the panel
// again, keeping the picture shown; Try Again opens again when the server doesn't know this screen.
// Build Spec C-17: the agent's cursor the server sends (`cursor` events) is drawn
// over the picture where the picture is drawn, at the picture's scale.

import React from 'react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { BrowserPicture, STALL_MS, WAITING_WORDS_MS, WHEEL_GESTURE_GAP_MS } from './BrowserPicture'
import { useAppStore } from '../stores/appStore'
import { resetWorkspaceControlForTests, useControlStore } from '../lib/workspace/workspaceControl'
import { resetServedBrowserViewsForTests } from '../lib/browser/servedBrowserView'
import { AgentCursorOverlay } from './AgentCursorOverlay'

import { flushLiveLayouts } from '../lib/workspace/liveLayout'
import { views } from '../lib/workspace/liveLayoutState'

vi.mock('../lib/workspace/liveLayout', () => ({ flushLiveLayouts: vi.fn() }))

type Call = { method: string; args: unknown[] }
let calls: Call[] = []
let emitEvent: ((event: { panelId: string; kind: string; seq?: number; width?: number; height?: number; cursor?: unknown }, bin?: Uint8Array) => void) | null = null
let openAnswer: { ok: boolean; code?: string; value?: unknown } = { ok: true, value: { state: { url: 'http://127.0.0.1/', title: '', loading: false, canGoBack: false, canGoForward: false } } }
/** False: the link is stalled, and the server's answer to an input never comes. */
let inputAnswered = true
let refreshAnswer: { ok: boolean; code?: string; value?: unknown } = { ok: true, value: null }
let roots: Root[] = []

function render(node: React.ReactNode): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => { root.render(node) })
  return container
}

const settle = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }) }
const picture = (props: Partial<React.ComponentProps<typeof BrowserPicture>> = {}) => (
  <BrowserPicture panelId="b1" workspaceId="ws-1" jar="authenticated" src="http://127.0.0.1/" active hidden={false} server="home-mac" onElement={() => {}} {...props} />
)
const sendPicture = async (seq: number) => {
  act(() => { emitEvent?.({ panelId: 'b1', kind: 'picture', seq, width: 400, height: 300 }, new Uint8Array([0xff, 0xd8, 0xff, 0xd9])) })
  await settle()
}
const methods = () => calls.map(call => call.method)

describe('T-I-23.2.41 the browser picture’s states (Build Spec C-17)', () => {
  beforeEach(() => {
    calls = []
    emitEvent = null
    openAnswer = { ok: true, value: { state: { url: 'http://127.0.0.1/', title: '', loading: false, canGoBack: false, canGoForward: false } } }
    inputAnswered = true
    refreshAnswer = { ok: true, value: null }
    resetWorkspaceControlForTests()
    resetServedBrowserViewsForTests()
    useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'w', rootPath: '/tmp/picture-ws', panels: {} } as never], selectedWorkspaceId: 'ws-1' })
    const api = window.electronAPI as unknown as Record<string, unknown>
    api.servedBrowserCall = vi.fn(async (_ws: string, _panelId: string, method: string, args: unknown[]) => {
      calls.push({ method, args })
      if (method === 'input' && !inputAnswered) return new Promise(() => {})
      if (method === 'refresh') return refreshAnswer
      return method === 'open' ? openAnswer : { ok: true, value: null }
    })
    api.onServedBrowserEvent = vi.fn((callback: typeof emitEvent) => { emitEvent = callback; return () => {} })
    ;(globalThis as Record<string, unknown>).createImageBitmap = vi.fn(async () => ({ width: 400, height: 300, close() {} }))
  })
  afterEach(() => {
    act(() => { for (const root of roots) root.unmount() })
    roots = []
    views.delete('ws-1')
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('sends a new panel to the model before opening its stream so an immediate rejoin can restore it', () => {
    views.set('ws-1', { rootPath: '/tmp/picture-ws', base: { version: 1, name: 'w', color: '' }, seq: 1, resyncing: false, missed: false })
    render(picture())
    expect(flushLiveLayouts).toHaveBeenCalledBefore(vi.mocked(window.electronAPI.servedBrowserCall))
  })

  it('first picture: the spinner, its words only after 1 s; then the picture, acknowledged once drawn (REQ-024 AC1)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const container = render(picture())
    await settle()
    expect(methods()).toContain('open')
    expect(container.querySelector('[data-picture-waiting]')).not.toBeNull()
    expect(container.textContent).not.toContain('Waiting for the page…')
    act(() => { vi.advanceTimersByTime(WAITING_WORDS_MS + 100) })
    expect(container.textContent).toContain('Waiting for the page…')
    expect(methods()).not.toContain('ack')
    await sendPicture(1)
    expect(container.querySelector('[data-picture-waiting]')).toBeNull()
    expect(calls.find(call => call.method === 'ack')?.args).toStrictEqual([1])
  })

  it('stalled: no picture and no answer from the server within 5 s of this screen’s input; dimmed with Try Again, which asks for a fresh picture (D-B5)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    inputAnswered = false
    const container = render(picture())
    await settle()
    await sendPicture(1)
    const box = container.querySelector<HTMLElement>('[data-browser-picture-box]')!
    act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    await settle()
    expect(calls.some(call => call.method === 'input')).toBe(true)
    act(() => { vi.advanceTimersByTime(STALL_MS - 500) })
    expect(container.querySelector('[data-picture-stalled]')).toBeNull()
    act(() => { vi.advanceTimersByTime(600) })
    expect(container.querySelector('[data-picture-stalled]')).not.toBeNull()
    expect(container.textContent).toContain('This page stopped updating here.')
    const tryAgain = [...container.querySelectorAll('button')].find(button => button.textContent === 'Try Again')!
    act(() => { tryAgain.click() })
    await settle()
    expect(methods()).toContain('refresh')
    expect(container.querySelector('[data-picture-stalled]')).toBeNull()
  })

  it('a picture after the input clears the stall clock: no stall', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const container = render(picture())
    await settle()
    await sendPicture(1)
    const box = container.querySelector<HTMLElement>('[data-browser-picture-box]')!
    act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    await sendPicture(2)
    expect(calls.filter(call => call.method === 'ack').map(call => call.args[0])).toStrictEqual([1, 2])
    act(() => { vi.advanceTimersByTime(STALL_MS + 1000) })
    expect(container.querySelector('[data-picture-stalled]')).toBeNull()
  })

  it('a healthy page that doesn’t repaint for the input (a click on blank space, a key that changes nothing): the server answers, no picture comes, and it never shows Stalled (D-B5, DGAP-013)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const container = render(picture())
    await settle()
    await sendPicture(1)
    const box = container.querySelector<HTMLElement>('[data-browser-picture-box]')!
    act(() => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      box.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }))
    })
    await settle()
    expect(calls.filter(call => call.method === 'input')).toHaveLength(2)
    act(() => { vi.advanceTimersByTime(STALL_MS + 1000) })
    expect(container.querySelector('[data-picture-stalled]')).toBeNull()
    expect(calls.filter(call => call.method === 'ack')).toHaveLength(1)
  })

  it('an answer to an earlier input doesn’t stop the clock for a later one the link never answers: Stalled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const container = render(picture())
    await settle()
    await sendPicture(1)
    const box = container.querySelector<HTMLElement>('[data-browser-picture-box]')!
    let answerFirst: ((answer: unknown) => void) | null = null
    const api = window.electronAPI as unknown as { servedBrowserCall: ReturnType<typeof vi.fn> }
    api.servedBrowserCall.mockImplementation(async (_ws: string, _panelId: string, method: string, args: unknown[]) => {
      calls.push({ method, args })
      if (method !== 'input') return { ok: true, value: null }
      return new Promise(resolve => { if (!answerFirst) answerFirst = resolve })
    })
    act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    act(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true })) })
    await settle()
    act(() => { answerFirst!({ ok: true, value: null }) })
    await settle()
    act(() => { vi.advanceTimersByTime(STALL_MS + 100) })
    expect(container.querySelector('[data-picture-stalled]')).not.toBeNull()
  })

  it('a hidden panel tells the server so (no pictures for it, REQ-024 AC3)', async () => {
    render(picture({ hidden: true }))
    await settle()
    const open = calls.find(call => call.method === 'open')!
    expect((open.args[0] as { visible: boolean }).visible).toBe(false)
    const layout = calls.filter(call => call.method === 'layout').at(-1)
    expect((layout?.args[0] as { visible: boolean } | undefined)?.visible).toBe(false)
  })

  it('the wheel on a screen not in control does nothing and nudges (REQ-020 AC2)', async () => {
    useControlStore.getState().set('/tmp/picture-ws', { inControl: false, holderName: 'Work Laptop', lost: false })
    const container = render(picture())
    await settle()
    await sendPicture(1)
    const box = container.querySelector<HTMLElement>('[data-browser-picture-box]')!
    act(() => { box.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true })) })
    await settle()
    expect(calls.some(call => call.method === 'input')).toBe(false)
    expect(useControlStore.getState().nudge?.rootPath).toBe('/tmp/picture-ws')
  })

  // Always-On Server Fixes REQ-013 AC5 — Test Plan T-I-23.3.22.
  // [Spec §9 item 1: Matt's ruling 2026-12-11, final]
  it('T-I-23.3.22 watching: a burst of wheel events (one trackpad gesture) sends nothing and flashes once; after a quiet gap the next gesture flashes once more', async () => {
    useControlStore.getState().set('/tmp/picture-ws', { inControl: false, holderName: 'Work Laptop', lost: false })
    let now = 10_000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const container = render(picture())
    await settle()
    await sendPicture(1)
    const box = container.querySelector<HTMLElement>('[data-browser-picture-box]')!
    const burst = () => { for (let i = 0; i < 12; i++) { act(() => { box.dispatchEvent(new WheelEvent('wheel', { deltaY: 8, bubbles: true, cancelable: true })) }); now += 8 } }
    burst()
    await settle()
    expect(calls.some(call => call.method === 'input')).toBe(false)
    expect(useControlStore.getState().nudge?.count).toBe(1)
    now += WHEEL_GESTURE_GAP_MS + 1
    burst()
    expect(useControlStore.getState().nudge?.count).toBe(2)
    clock.mockRestore()
  })

  it('T-I-23.3.22 in control: the same burst goes to the page and never flashes', async () => {
    useControlStore.getState().set('/tmp/picture-ws', { inControl: true, holderName: null, lost: false })
    const container = render(picture())
    await settle()
    await sendPicture(1)
    const box = container.querySelector<HTMLElement>('[data-browser-picture-box]')!
    Object.defineProperty(box, 'getBoundingClientRect', { value: () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0 }) })
    Object.defineProperties(box, { clientWidth: { value: 400 }, clientHeight: { value: 300 } })
    for (let i = 0; i < 12; i++) act(() => { box.dispatchEvent(new WheelEvent('wheel', { deltaY: 8, clientX: 50, clientY: 50, bubbles: true, cancelable: true })) })
    await settle()
    expect(calls.filter(call => call.method === 'input').length).toBeGreaterThan(0)
    expect(useControlStore.getState().nudge).toBeNull()
  })

  it('T-I-23.2.40 the server can’t make pages: the panel says so, naming the server; Try Again asks again (Matt, 2026-12-08)', async () => {
    openAnswer = { ok: false, code: 'cant-run' }
    const container = render(picture())
    await settle()
    expect(container.querySelector('[data-browser-cant-run]')).not.toBeNull()
    expect(container.textContent).toContain("Can't open web pages on home-mac")
    openAnswer = { ok: true, value: { state: { url: '', title: '', loading: false, canGoBack: false, canGoForward: false } } }
    const tryAgain = [...container.querySelectorAll('button')].find(button => button.textContent === 'Try Again')!
    act(() => { tryAgain.click() })
    await settle()
    expect(calls.filter(call => call.method === 'open')).toHaveLength(2)
    expect(container.querySelector('[data-browser-cant-run]')).toBeNull()
  })

  it('T-I-23.2.40 on the server’s own window (no server name) the can’t-run words speak of this computer, with no empty name (DGAP-023)', async () => {
    openAnswer = { ok: false, code: 'cant-run' }
    const container = render(picture({ server: null }))
    await settle()
    const words = container.querySelector('[data-browser-cant-run]')?.textContent ?? ''
    expect(words).toContain("Can't open web pages on this computer")
    expect(words).toContain("Browser panels run on this computer, and CoOperate couldn't start one. Try again, or quit and reopen CoOperate.")
    expect(words).not.toMatch(/ on [,.]| on $|that computer|\{\{/)
  })

  it('the agent’s cursor from the server is drawn over the picture where it is drawn, at its scale (C-17)', async () => {
    // The panel is 400 × 400; the page (the screen in control's panel) is 800 × 400:
    // the picture is drawn at half size, 100 px down.
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
    try {
      const container = render(picture({ overlay: scale => <AgentCursorOverlay panelId="b1" scale={scale} /> }))
      await settle()
      act(() => { emitEvent?.({ panelId: 'b1', kind: 'picture', seq: 1, width: 800, height: 400 }, new Uint8Array([0xff, 0xd8, 0xff, 0xd9])) })
      await settle()
      act(() => { emitEvent?.({ panelId: 'b1', kind: 'cursor', cursor: { kind: 'click', x: 200, y: 100 } }) })
      await settle()
      const area = container.querySelector<HTMLElement>('[data-picture-overlay]')!
      expect({ left: area.style.left, top: area.style.top, width: area.style.width, height: area.style.height }).toStrictEqual({ left: '0px', top: '100px', width: '400px', height: '200px' })
      const cursor = area.querySelector<HTMLElement>('[data-agent-cursor]')
      expect(cursor).not.toBeNull()
      expect({ left: cursor!.style.left, top: cursor!.style.top }).toStrictEqual({ left: '100px', top: '50px' })
      // Another panel's cursor isn't drawn here.
      act(() => { emitEvent?.({ panelId: 'b2', kind: 'cursor', cursor: { kind: 'move', x: 10, y: 10 } }) })
      await settle()
      expect(area.querySelectorAll('[data-agent-cursor]')).toHaveLength(1)
    } finally {
      width.mockRestore()
      height.mockRestore()
    }
  })

  describe('T-I-23.3.12 after a rejoin (Always-On Server Fixes REQ-010)', () => {
    const phase = (value: string) => act(() => {
      useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'w', rootPath: '/tmp/picture-ws', panels: {}, runtime: { phase: value } } as never] })
    })
    const opens = () => calls.filter(call => call.method === 'open').length
    const pressTryAgain = async (container: HTMLElement) => {
      const button = [...container.querySelectorAll('button')].find(candidate => candidate.textContent === 'Try Again')!
      act(() => { button.click() })
      await settle()
    }
    const stall = async (container: HTMLElement) => {
      act(() => { emitEvent?.({ panelId: 'b1', kind: 'stopped' }) })
      await settle()
      expect(container.querySelector('[data-picture-stalled]')).not.toBeNull()
    }

    it('the join coming back opens the panel again with no click, keeping the picture shown until the next one', async () => {
      phase('connected')
      const container = render(picture())
      await settle()
      await sendPicture(1)
      phase('reconnecting')
      await settle()
      expect(opens()).toBe(1)
      phase('connected')
      await settle()
      expect(opens()).toBe(2)
      expect(methods().lastIndexOf('close')).toBeLessThan(methods().lastIndexOf('open'))
      expect(methods().lastIndexOf('close')).toBeGreaterThan(methods().indexOf('open'))
      expect(container.querySelector('[data-picture-waiting]')).toBeNull()
      expect(container.querySelector('[data-picture-stalled]')).toBeNull()
      await sendPicture(2)
      expect(calls.filter(call => call.method === 'ack').map(call => call.args[0])).toStrictEqual([1, 2])
    })

    it('with no picture kept, the reopen shows the first-picture spinner; a status that stays connected opens nothing', async () => {
      phase('connected')
      const container = render(picture())
      await settle()
      phase('connected')
      await settle()
      expect(opens()).toBe(1)
      phase('reconnecting')
      phase('connected')
      await settle()
      expect(opens()).toBe(2)
      expect(container.querySelector('[data-picture-waiting]')).not.toBeNull()
    })

    it.each(['not-open', 'gone'])('Try Again opens the panel again when the server answers %s', async code => {
      const container = render(picture())
      await settle()
      await sendPicture(1)
      await stall(container)
      refreshAnswer = { ok: false, code }
      await pressTryAgain(container)
      expect(methods()).toContain('refresh')
      expect(opens()).toBe(2)
      expect(container.querySelector('[data-picture-stalled]')).toBeNull()
    })

    it('Try Again only refreshes when the server knows this screen', async () => {
      const container = render(picture())
      await settle()
      await sendPicture(1)
      await stall(container)
      await pressTryAgain(container)
      expect(methods()).toContain('refresh')
      expect(opens()).toBe(1)
    })

    it('a reopen the server can\'t serve shows the can\'t-run card, not "stopped updating"', async () => {
      phase('connected')
      const container = render(picture())
      await settle()
      await sendPicture(1)
      openAnswer = { ok: false, code: 'cant-run' }
      phase('reconnecting')
      phase('connected')
      await settle()
      expect(container.querySelector('[data-browser-cant-run]')).not.toBeNull()
      expect(container.querySelector('[data-picture-stalled]')).toBeNull()
    })
  })
})
