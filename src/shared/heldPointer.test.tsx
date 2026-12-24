// Drag and Drop REQ-003.4: a press that began in an artifact or a panel and was
// released outside it is ended for that page, once, at the last place the pointer was.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { holdResizeWhilePressed, trackHeldPointer, type HeldPointer } from './heldPointer'

// jsdom may lack PointerEvent: a MouseEvent with the pointer's fields stands in, as the code under test allows.
class FakePointerEvent extends MouseEvent {
  pointerId: number; pointerType: string; isPrimary: boolean
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 1
    this.pointerType = init.pointerType ?? 'mouse'
    this.isPrimary = init.isPrimary ?? true
  }
}
const view = window as unknown as { PointerEvent?: unknown }
const original = view.PointerEvent

let tracker: HeldPointer
let thing: HTMLElement
let seen: string[]
let listening: AbortController
const pointer = (type: string, init: PointerEventInit = {}, on: EventTarget = thing) =>
  on.dispatchEvent(new FakePointerEvent(type, { bubbles: true, pointerId: 1, buttons: type === 'pointerup' ? 0 : 1, ...init }) as unknown as Event)

beforeEach(() => {
  view.PointerEvent = FakePointerEvent
  document.body.innerHTML = '<div id="thing"></div>'
  thing = document.getElementById('thing')!
  seen = []
  tracker = trackHeldPointer(document)
  listening = new AbortController()
  // What a drag library does: listen on the document for the end of the press.
  for (const type of ['pointerup', 'mouseup', 'pointercancel']) {
    document.addEventListener(type, event => {
      const at = event as MouseEvent
      seen.push(`${type}@${at.clientX},${at.clientY} on ${(event.target as HTMLElement).id || 'document'} buttons ${at.buttons}`)
    }, { signal: listening.signal })
  }
})
afterEach(() => { tracker.stop(); listening.abort(); view.PointerEvent = original })

describe('a press released outside the page', () => {
  it('is ended with a pointerup and a mouseup at the last place the pointer was seen, on what was pressed', () => {
    pointer('pointerdown', { clientX: 88, clientY: 64 })
    pointer('pointermove', { clientX: 40, clientY: 70 })
    pointer('pointermove', { clientX: 4, clientY: 76 })
    expect(tracker.held()).toBe(true)
    expect(seen).toStrictEqual([])
    expect(tracker.release()).toBe(true)
    expect(seen).toStrictEqual(['pointerup@4,76 on thing buttons 0', 'mouseup@4,76 on thing buttons 0'])
    expect(tracker.held()).toBe(false)
  })

  it('is ended once: a second word from the viewer does nothing', () => {
    pointer('pointerdown', { clientX: 10, clientY: 10 })
    expect(tracker.release()).toBe(true)
    expect(tracker.release()).toBe(false)
    expect(seen).toHaveLength(2)
  })

  it('is ended when the pointer comes back with no button down, where the press was last seen', () => {
    pointer('pointerdown', { clientX: 88, clientY: 64 })
    pointer('pointermove', { clientX: 4, clientY: 76 })
    pointer('pointermove', { clientX: 300, clientY: 300, buttons: 0 }, document)
    expect(seen).toStrictEqual(['pointerup@4,76 on thing buttons 0', 'mouseup@4,76 on thing buttons 0'])
    // Later moves with no button down are ordinary moves.
    pointer('pointermove', { clientX: 320, clientY: 310, buttons: 0 }, document)
    expect(seen).toHaveLength(2)
    expect(tracker.release()).toBe(false)
  })

  it('goes to the document when what was pressed is no longer on the page', () => {
    pointer('pointerdown', { clientX: 20, clientY: 20 })
    thing.remove()
    expect(tracker.release()).toBe(true)
    expect(seen).toStrictEqual(['pointerup@20,20 on document buttons 0', 'mouseup@20,20 on document buttons 0'])
  })
})

describe('a press the page saw released', () => {
  it('needs nothing: the viewer\'s word about a release elsewhere is ignored', () => {
    expect(tracker.release()).toBe(false)
    pointer('pointerdown', { clientX: 10, clientY: 10 })
    pointer('pointerup', { clientX: 12, clientY: 12 })
    expect(tracker.held()).toBe(false)
    expect(tracker.release()).toBe(false)
    expect(seen).toStrictEqual(['pointerup@12,12 on thing buttons 0'])
  })

  it('a cancelled press is over too, and another pointer\'s events do not end or move the held one', () => {
    pointer('pointerdown', { clientX: 10, clientY: 10 })
    pointer('pointermove', { clientX: 99, clientY: 99, pointerId: 2, buttons: 0 })
    pointer('pointerup', { clientX: 99, clientY: 99, pointerId: 2 })
    expect(tracker.held()).toBe(true)
    pointer('pointercancel', { clientX: 10, clientY: 10 })
    expect(tracker.held()).toBe(false)
    expect(tracker.release()).toBe(false)
  })

  it('only the main button is a press to end: a right-button press, whose release a menu may swallow, is left alone', () => {
    pointer('pointerdown', { clientX: 10, clientY: 10, button: 2, buttons: 2 })
    expect(tracker.held()).toBe(false)
    pointer('pointermove', { clientX: 30, clientY: 30, buttons: 0 })
    expect(tracker.release()).toBe(false)
    expect(seen).toStrictEqual([])
  })

  it('stops listening when told to', () => {
    tracker.stop()
    pointer('pointerdown', { clientX: 10, clientY: 10 })
    expect(tracker.held()).toBe(false)
  })
})

describe('a resize of the window while a press is held', () => {
  let resizes: number
  let own: HeldPointer
  let listening: AbortController
  // Once for the file: the hold stays on the window, as it does in the frame.
  const ended = holdResizeWhilePressed(window, () => own?.held() ?? false)
  const press = (type: string, init: PointerEventInit = {}) =>
    document.body.dispatchEvent(new FakePointerEvent(type, { bubbles: true, pointerId: 1, buttons: type === 'pointerup' ? 0 : 1, ...init }) as unknown as Event)
  const tick = () => new Promise(resolve => setTimeout(resolve, 5))

  beforeEach(() => {
    resizes = 0
    listening = new AbortController()
    // What a drag library does: end the drag when the window is resized.
    window.addEventListener('resize', () => { resizes++ }, { signal: listening.signal })
    own = trackHeldPointer(document, ended)
  })
  afterEach(() => { own.stop(); listening.abort() })

  it('reaches the page at once when nothing is pressed', () => {
    window.dispatchEvent(new Event('resize'))
    expect(resizes).toBe(1)
  })

  it('is kept from the page while the press is held, and given to it once after the release', async () => {
    press('pointerdown', { clientX: 10, clientY: 10 })
    window.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('resize'))
    expect(resizes).toBe(0)
    press('pointermove', { clientX: 40, clientY: 30 })
    expect(resizes).toBe(0)
    press('pointerup', { clientX: 40, clientY: 30 })
    // Not during the release itself: the page handles its drop first.
    expect(resizes).toBe(0)
    await tick()
    expect(resizes).toBe(1)
    // And nothing more afterwards.
    await tick()
    expect(resizes).toBe(1)
  })

  it('is given to the page after a press the frame had to end itself, and after a cancelled one', async () => {
    press('pointerdown', { clientX: 10, clientY: 10 })
    window.dispatchEvent(new Event('resize'))
    expect(own.release()).toBe(true)
    await tick()
    expect(resizes).toBe(1)
    press('pointerdown', { clientX: 10, clientY: 10 })
    window.dispatchEvent(new Event('resize'))
    press('pointercancel', { clientX: 10, clientY: 10 })
    await tick()
    expect(resizes).toBe(2)
  })

  it('a press with no resize during it gives the page no resize', async () => {
    press('pointerdown', { clientX: 10, clientY: 10 })
    press('pointerup', { clientX: 10, clientY: 10 })
    await tick()
    expect(resizes).toBe(0)
  })
})
