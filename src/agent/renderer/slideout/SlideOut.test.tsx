// Test Plans: pi-agent-panel §4.2.5, agent-ui-redesign §5.2
import React, { act, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { SlideOut, slideOutEmptyText } from './SlideOut'
import { SLIDEOUT_DEFAULT_WIDTH, slideOutOverlays, slideOutWidth, useSlideOutPrefs, useSlideOutOpen } from './slideOutPrefs'
import { useNodePopover } from '../AgentPanelChrome'
import { PiAgentFrame } from '../PiAgentFrame'
import { WS, click, key, overview, render, seed, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
beforeEach(() => {
  stubElectron()
  localStorage.clear()
  useSlideOutOpen.setState({ panels: {} })
  useSlideOutPrefs.setState({ width: SLIDEOUT_DEFAULT_WIDTH, collapsed: [] })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
})
afterEach(() => { view?.unmount(); view = undefined; vi.useRealTimers() })

const aside = () => document.body.querySelector<HTMLElement>('[data-slideout]')
function shell(props: Partial<React.ComponentProps<typeof SlideOut>> = {}) {
  const all = { open: true, onClose: () => {}, hostWidth: 900, overlay: false, empty: false, children: <div data-section-fixture />, ...props }
  view = render(<div data-cate-agent-host="panel"><SlideOut {...all} /></div>)
  act(() => { vi.advanceTimersByTime(20) })
  return all
}
function drag(from: number, to: number) {
  const handle = aside()!.querySelector('.pi-slideout-handle > div')!
  act(() => { handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: from })) })
  const during = aside()!.style.transition
  act(() => { document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: to })) })
  act(() => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: to })) })
  return during
}

describe('SlideOut (REQ-031)', () => {
  it('T-U-070 clamps width, resets on double-click, docks at ≥640 and overlays below with a 48px chat floor, animating except while dragged', () => {
    expect(slideOutWidth(100, 1200, true)).toBe(240)
    expect(slideOutWidth(900, 1200, true)).toBe(600)
    expect(slideOutWidth(500, 700, true)).toBe(380)
    expect(slideOutWidth(286, 470, false)).toBe(286)
    expect(slideOutWidth(600, 400, false)).toBe(352)
    expect(slideOutOverlays(640, 'panel')).toBe(false)
    expect(slideOutOverlays(639, 'panel')).toBe(true)
    expect(slideOutOverlays(900, 'sidebar')).toBe(true)

    shell()
    expect(aside()!.getAttribute('data-slideout')).toBe('docked')
    expect(aside()!.style.width).toBe('286px')
    expect(aside()!.style.transition).toBe('width 200ms ease-in-out')
    expect(aside()!.querySelector<HTMLElement>('[data-slideout-body]')!.parentElement!.style.transition).toBe('opacity 200ms')
    const during = drag(500, 440)
    expect(during).toBe('none')
    expect(useSlideOutPrefs.getState().width).toBe(346)
    expect(aside()!.style.width).toBe('346px')
    expect(aside()!.style.transition).toBe('width 200ms ease-in-out')
    drag(500, -400)
    expect(useSlideOutPrefs.getState().width).toBe(600)
    expect(aside()!.style.width).toBe('580px')
    act(() => { aside()!.querySelector('.pi-slideout-handle > div')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(useSlideOutPrefs.getState().width).toBe(SLIDEOUT_DEFAULT_WIDTH)
    view!.unmount(); view = undefined

    shell({ overlay: true, hostWidth: 300 })
    expect(aside()!.getAttribute('data-slideout')).toBe('overlay')
    expect(aside()!.style.position).toBe('absolute')
    expect(aside()!.style.width).toBe('252px')
    expect(aside()!.style.boxShadow).toBe('-16px 0 36px rgba(0,0,0,.45)')
  })

  it('T-U-071 never opens by itself; overlay closes on Esc and a chat click, docked does not; the empty line is exact', () => {
    const data = overview()
    seed(data)
    view = render(<PiAgentFrame workspaceId={WS} actorId="lead"><div data-chat-fixture>chat</div></PiAgentFrame>)
    act(() => { vi.advanceTimersByTime(20) })
    expect(aside()).toBeNull()
    // A spawn and a question arrive: the slide-out stays shut (INV-08).
    act(() => seed({ ...data, status: 'needs-input', subAgents: [subAgent({ id: 'a', status: 'needs-input' })] }))
    act(() => { vi.advanceTimersByTime(500) })
    expect(aside()).toBeNull()

    // jsdom lays out nothing, so the frame measures 0px and overlays.
    click(view.host.querySelector('[data-slideout-button]'))
    act(() => { vi.advanceTimersByTime(20) })
    expect(aside()!.getAttribute('data-slideout')).toBe('overlay')
    key(document.body, 'Escape')
    act(() => { vi.advanceTimersByTime(250) })
    expect(aside()).not.toBeNull()
    const chat = view.host.querySelector('[data-chat-fixture]')!
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    prevented.preventDefault()
    act(() => { chat.dispatchEvent(prevented) })
    act(() => { vi.advanceTimersByTime(250) })
    expect(aside()?.getAttribute('data-slideout-open')).toBe('true')
    key(chat, 'Escape')
    act(() => { vi.advanceTimersByTime(250) })
    expect(aside()).toBeNull()
    click(view.host.querySelector('[data-slideout-button]'))
    act(() => { vi.advanceTimersByTime(20) })
    act(() => { view!.host.querySelector('[data-chat-fixture]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(250) })
    expect(aside()).toBeNull()
    view.unmount(); view = undefined

    const onClose = vi.fn()
    shell({ onClose, overlay: false })
    key(aside()!, 'Escape')
    expect(onClose).not.toHaveBeenCalled()
    click(aside()!.querySelector('[aria-label="Close In this chat"]'))
    expect(onClose).toHaveBeenCalledTimes(1)
    view!.unmount(); view = undefined

    shell({ empty: true })
    expect(aside()!.querySelector('[data-slideout-empty]')!.textContent).toBe('Sub-agents, resources and files this agent uses will appear here.')
    expect(slideOutEmptyText()).toBe('Sub-agents, resources and files this agent uses will appear here.')
    expect(aside()!.querySelector('[data-section-fixture]')).toBeNull()
  })
})

test('T-U-071 a docked panel keeps its open state on remount; another panel starts closed', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000)
  seed(overview())
  const frame = (panelId: string) => <PiAgentFrame workspaceId={WS} actorId="lead" panelId={panelId}><div data-chat-fixture /></PiAgentFrame>
  view = render(frame('retained'))
  click(view.host.querySelector('[data-slideout-button]'))
  act(() => { vi.advanceTimersByTime(20) })
  view.unmount(); view = render(frame('retained'))
  act(() => { vi.advanceTimersByTime(20) })
  expect(aside()?.getAttribute('data-slideout')).toBe('docked')
  view.unmount(); view = render(frame('fresh'))
  expect(aside()).toBeNull()
  vi.restoreAllMocks()
})

test('T-U-070 mounts at zero, grows next frame and stays mounted for the 200ms close', () => {
  const props = { onClose: () => {}, hostWidth: 1000, overlay: false, empty: true, children: null }
  view = render(<SlideOut {...props} open={false} />)
  act(() => view!.root.render(<SlideOut {...props} open />))
  expect(aside()?.style.width).toBe('0px')
  expect(getComputedStyle(aside()!.querySelector('[data-slideout-body]')!.parentElement!).opacity).toBe('0')
  act(() => { vi.advanceTimersByTime(20) })
  expect(aside()!.style.width).toBe('286px')
  expect(getComputedStyle(aside()!.querySelector('[data-slideout-body]')!.parentElement!).opacity).toBe('1')
  act(() => view!.root.render(<SlideOut {...props} open={false} />))
  expect(aside()?.style.width).toBe('0px')
  expect(getComputedStyle(aside()!.querySelector('[data-slideout-body]')!.parentElement!).opacity).toBe('0')
  act(() => { vi.advanceTimersByTime(199) })
  expect(aside()).not.toBeNull()
  act(() => { vi.advanceTimersByTime(1) })
  expect(aside()).toBeNull()
})
test('T-U-071 a chat pointerdown leaves a docked frame open', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000)
  seed(overview())
  view = render(<PiAgentFrame workspaceId={WS} actorId="lead"><div data-chat-fixture /></PiAgentFrame>)
  click(view.host.querySelector('[data-slideout-button]'))
  act(() => { vi.advanceTimersByTime(20) })
  expect(aside()!.getAttribute('data-slideout')).toBe('docked')
  act(() => { view!.host.querySelector('[data-chat-fixture]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
  act(() => { vi.advanceTimersByTime(250) })
  expect(aside()?.getAttribute('data-slideout-open')).toBe('true')
  vi.restoreAllMocks()
})

test('T-U-070 an initially open mounted drawer also grows from zero on its first frame', () => {
  view = render(<SlideOut open onClose={() => {}} hostWidth={1000} overlay={false} empty>{null}</SlideOut>)
  expect(aside()?.style.width).toBe('0px')
  act(() => { vi.advanceTimersByTime(20) })
  expect(aside()?.style.width).toBe('286px')
})

function ComposerPopover() {
  const trigger = useRef<HTMLButtonElement>(null)
  const popover = useNodePopover(trigger, rect => ({ left: rect.left, gap: 4 }))
  return <><button ref={trigger} data-composer-trigger onClick={() => popover.setOpen(true)}>Tools</button>{popover.open && <div ref={popover.popoverRef} data-composer-popover />}</>
}
test('T-U-071 composer Escape closes only the popover before the overlay listener runs', () => {
  seed(overview())
  view = render(<PiAgentFrame workspaceId={WS} actorId="lead"><ComposerPopover /></PiAgentFrame>)
  click(view.host.querySelector('[data-slideout-button]'))
  act(() => { vi.advanceTimersByTime(20) })
  const trigger = view.host.querySelector<HTMLElement>('[data-composer-trigger]')!
  click(trigger)
  expect(view.host.querySelector('[data-composer-popover]')).not.toBeNull()
  trigger.focus()
  key(trigger, 'Escape')
  act(() => { vi.advanceTimersByTime(250) })
  expect(view.host.querySelector('[data-composer-popover]')).toBeNull()
  expect(aside()?.getAttribute('data-slideout-open')).toBe('true')
  key(trigger, 'Escape')
  act(() => { vi.advanceTimersByTime(250) })
  expect(aside()).toBeNull()
})

test('T-U-071 an open composer popover does not swallow Escape from other consumers', () => {
  // The popover consumes Escape in document capture. It must mark the
  // key handled (preventDefault, which the slide-out honours) without stopping
  // propagation, or every Escape consumer below document — the command palette,
  // the search overlay, any element handler — goes deaf while a popover is open.
  seed(overview())
  const seen: boolean[] = []
  view = render(
    <PiAgentFrame workspaceId={WS} actorId="lead">
      <ComposerPopover />
      <div data-outside-consumer tabIndex={0} onKeyDown={event => { if (event.key === 'Escape') seen.push(true) }} />
    </PiAgentFrame>,
  )
  const consumer = view.host.querySelector<HTMLElement>('[data-outside-consumer]')!
  key(consumer, 'Escape')
  expect(seen).toHaveLength(1)

  const trigger = view.host.querySelector<HTMLElement>('[data-composer-trigger]')!
  click(trigger)
  expect(view.host.querySelector('[data-composer-popover]')).not.toBeNull()
  key(consumer, 'Escape')
  expect(seen).toHaveLength(2)
})

test('T-U-26.1.47 the header, pane and close control agree on In this chat',()=>{
  seed(overview())
  view=render(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
  const trigger=view.host.querySelector('[data-slideout-button]')!
  expect(trigger.getAttribute('aria-label')).toBe('In this chat')
  click(trigger)
  act(()=>{vi.advanceTimersByTime(20)})
  expect(aside()?.getAttribute('aria-label')).toBe('In this chat')
  expect(aside()?.textContent).toContain('In this chat')
  expect(aside()?.querySelector('[aria-label="Close In this chat"]')).toBeTruthy()
})
