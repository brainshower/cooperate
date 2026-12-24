// @vitest-environment jsdom
// =============================================================================
// Guest pages on a watching screen (Always-On Server Fixes REQ-012 AC3, AC4;
// Test Plan T-I-23.3.15). An extension's page, an artifact's frame and the native
// browser's page are their own documents: the window's gate never sees their
// input. Each preload carries the same watching block: told it is watching, the
// page's own handlers never see a press, key, paste or drop (so its program is
// never asked), each refusal is reported once, the wheel passes (unless the page
// is told a wheel gap, as a browser page is: REQ-013 AC5, then it is refused once
// per gesture), and so do the keys of the actions that change nothing. Told it is
// in control, input works
// again. The host's half (the frame sends the state and flashes the strip on a
// report) is src/renderer/canvas/webviewWatching.test.ts.
// =============================================================================
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, state: unknown) => void>(),
  send: vi.fn(),
  sendToHost: vi.fn(),
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  webFrame: { insertCSS: vi.fn() },
  ipcRenderer: {
    on: (channel: string, handler: (event: unknown, state: unknown) => void) => { electron.handlers.set(channel, handler) },
    invoke: vi.fn(async () => ({ ok: true })), removeListener: vi.fn(), sendSync: vi.fn(() => null),
    send: electron.send, sendToHost: electron.sendToHost,
  },
}))

const PRELOADS = [
  { name: 'an extension page (extensionHost)', file: 'extensionHost', reports: () => electron.sendToHost.mock.calls.filter(call => call[0] === 'cooperate:refused-input').length },
  { name: 'an artifact frame (artifactFrame)', file: 'artifactFrame', reports: () => electron.sendToHost.mock.calls.filter(call => call[0] === 'cooperate:refused-input').length },
  { name: 'the native browser page (browserGuest)', file: 'browserGuest', reports: () => electron.send.mock.calls.filter(call => call[1] === 'cooperate:refused-input').length },
] as const

const MAC_PASS = [
  { key: 'b', command: true, shift: false, option: false, control: false },
  { key: ',', command: true, shift: false, option: false, control: false },
]

/** The window listeners a preload adds, removed after each case so loads don't stack. */
let added: Array<[string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined]> = []

function tell(state: unknown) { electron.handlers.get('cooperate:watching')?.({}, state) }

describe.each(PRELOADS)('T-I-23.3.15 $name while watching (REQ-012 AC3)', ({ file, reports }) => {
  let page: { field: HTMLInputElement; reached: ReturnType<typeof vi.fn> }

  beforeEach(async () => {
    vi.resetModules()
    electron.handlers.clear(); electron.send.mockClear(); electron.sendToHost.mockClear()
    const original = window.addEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      added.push([type, listener, options]); original(type, listener, options)
    })
    await import(`./${file}.ts`)
    vi.mocked(window.addEventListener).mockRestore()
    document.body.innerHTML = '<input id="field"><div id="drop"></div>'
    const field = document.querySelector<HTMLInputElement>('#field')!
    const reached = vi.fn()
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput', 'paste', 'drop', 'contextmenu', 'wheel']) {
      document.addEventListener(type, reached)
    }
    page = { field, reached }
  })
  afterEach(() => {
    for (const [type, listener, options] of added) window.removeEventListener(type, listener, options)
    added = []
    document.body.innerHTML = ''
  })

  const fire = (event: Event) => { page.field.dispatchEvent(event); return event }

  it('the page\'s own handlers see no press, key, paste, drop or right-click; each is reported once; a held key\'s repeats are not', () => {
    page.field.focus()
    tell({ watching: true, pass: MAC_PASS, platform: 'darwin' })
    expect(document.activeElement).not.toBe(page.field)
    const pressed = fire(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    fire(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    fire(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const typed = fire(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', bubbles: true, cancelable: true }))
    fire(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', repeat: true, bubbles: true, cancelable: true }))
    fire(new InputEvent('beforeinput', { bubbles: true, cancelable: true }))
    fire(new Event('paste', { bubbles: true, cancelable: true }))
    fire(new Event('drop', { bubbles: true, cancelable: true }))
    fire(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    expect(page.reached).not.toHaveBeenCalled()
    expect(pressed.defaultPrevented).toBe(true)
    expect(typed.defaultPrevented).toBe(true)
    // pointerdown, keydown, paste, drop, contextmenu: five gestures.
    expect(reports()).toBe(5)
  })

  it('the wheel, modifiers, ⌘C and the keys of the actions that change nothing pass (REQ-013, REQ-014)', () => {
    tell({ watching: true, pass: MAC_PASS, platform: 'darwin' })
    fire(new WheelEvent('wheel', { deltaY: 20, bubbles: true, cancelable: true }))
    fire(new KeyboardEvent('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true, bubbles: true }))
    fire(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', metaKey: true, bubbles: true }))
    fire(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: true, bubbles: true }))
    fire(new KeyboardEvent('keydown', { key: ',', code: 'Comma', metaKey: true, bubbles: true }))
    expect(page.reached).toHaveBeenCalledTimes(5)
    expect(reports()).toBe(0)
  })

  // Always-On Server Fixes REQ-013 AC5, final (Matt's ruling, 2026-12-11; GAP-025): a
  // browser page is told a wheel gap, so its wheel is refused and flashes the strip
  // once per gesture; a gesture ends after the gap's quiet.
  it('told a wheel gap, the wheel is refused: the page never sees it, and each gesture is reported once', () => {
    const wheel = (at: number) => {
      const event = new WheelEvent('wheel', { deltaY: 20, bubbles: true, cancelable: true })
      Object.defineProperty(event, 'timeStamp', { value: at })
      return fire(event)
    }
    tell({ watching: true, pass: MAC_PASS, platform: 'darwin', wheelGap: 300 })
    const first = wheel(1000)
    wheel(1100); wheel(1350)
    expect(first.defaultPrevented).toBe(true)
    expect(page.reached).not.toHaveBeenCalled()
    expect(reports()).toBe(1)
    wheel(1700)
    expect(reports()).toBe(2)
    tell({ watching: false, pass: [], platform: 'darwin', wheelGap: 300 })
    wheel(2500)
    expect(page.reached).toHaveBeenCalledTimes(1)
    expect(reports()).toBe(2)
  })

  it('on Linux the passing chords are Ctrl ones: Ctrl+B passes, ⌘B (Super) does not', () => {
    tell({ watching: true, pass: MAC_PASS, platform: 'linux' })
    fire(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true }))
    expect(page.reached).toHaveBeenCalledTimes(1)
    fire(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: true, bubbles: true, cancelable: true }))
    expect(page.reached).toHaveBeenCalledTimes(1)
    expect(reports()).toBe(1)
  })

  it('told it is in control (or never told), input works again and nothing is reported (AC4)', () => {
    fire(new MouseEvent('pointerdown', { bubbles: true }))
    tell({ watching: true, pass: [], platform: 'darwin' })
    tell({ watching: false, pass: [], platform: 'darwin' })
    fire(new MouseEvent('pointerdown', { bubbles: true }))
    fire(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', bubbles: true }))
    fire(new Event('paste', { bubbles: true }))
    expect(page.reached).toHaveBeenCalledTimes(4)
    expect(reports()).toBe(0)
  })

  it('a malformed state is read as not watching', () => {
    tell(null)
    tell('watching')
    fire(new MouseEvent('pointerdown', { bubbles: true }))
    expect(page.reached).toHaveBeenCalledTimes(1)
  })
})

describe('T-I-23.3.15 the three preloads carry one block', () => {
  const block = (file: string) => {
    const source = readFileSync(path.join(process.cwd(), 'src/preload', `${file}.ts`), 'utf8')
    const start = source.indexOf('// Keep this block the same in extensionHost.ts')
    const end = source.indexOf('}, { capture: true, passive: false })\n}', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    return source.slice(start, end)
  }
  it('extensionHost.ts, artifactFrame.ts and browserGuest.ts hold the same watching block (sandboxed preloads share no module)', () => {
    expect(block('artifactFrame')).toBe(block('extensionHost'))
    expect(block('browserGuest')).toBe(block('extensionHost'))
  })
})
