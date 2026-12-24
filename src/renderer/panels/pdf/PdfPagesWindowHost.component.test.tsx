// @vitest-environment jsdom
// PDF Thumbnails Test Plan §4.2 — the page window, driven through the real PDF panel
// (Spec §6.2.1 REQ-009 … §6.2.6 REQ-014). The child window is a same-origin iframe's
// window, so the portal, its events, focus and key forwarding run as in the app.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ mac: true }))
vi.mock('../../lib/platform', async importOriginal => ({ ...(await importOriginal<object>()), get IS_MAC() { return h.mac } }))
vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ({ setTransform: () => {}, drawImage: () => {} }) })
})
const pdfMocks = vi.hoisted(() => ({ getDocument: vi.fn() }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: { workerSrc: '' }, getDocument: pdfMocks.getDocument }))

import DocumentPanel from '../DocumentPanel'
import { useAppStore } from '../../stores/appStore'
import { useUIStateStore } from '../../stores/uiStateStore'
import { requestDocumentPage } from '../../lib/workspace/resourceOpen'
import { documentReloaderFor } from '../../document/documentHostMethods'
import { DEFAULT_UI_STATE, type PanelState } from '../../../shared/types'
import { clampGridSize, fitAllGridSize } from './stripLayout'

const initialAppState = useAppStore.getState()

/** '%PDF-N': a PDF whose mocked document has N landscape pages. */
const pdfBytes = (pages: number) => new TextEncoder().encode(`%PDF-${pages}`).buffer
let destroyed = 0

function mockPdf() {
  pdfMocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => ({
    promise: data[5] === 0x58 ? Promise.reject(new Error('bad pdf')) : Promise.resolve({
      numPages: data[5] - 48,
      getPage: vi.fn(async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 320 * scale, height: 180 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
      })),
    }),
    destroy: vi.fn(async () => { destroyed++ }),
  }))
}

type Listener<T> = (message: T) => void
interface Api {
  closed: Listener<{ panelId: string; quitting: boolean }>[]
  bounds: Listener<{ panelId: string; bounds: { x: number; y: number; width: number; height: number }; displayId: number }>[]
  zoom: Listener<{ panelId: string; step: 1 | -1 }>[]
  restorable: ReturnType<typeof vi.fn>
}
let api: Api
let fsReadBinary: ReturnType<typeof vi.fn>

/** A child window: an iframe's real window, with open / closed / close / focus under the test's control. */
interface FakeChild { win: Window; frame: HTMLIFrameElement; isClosed: () => boolean; close: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn>; resize: (w: number, h: number) => void }
let children: FakeChild[]
let openSpy: ReturnType<typeof vi.fn>
let nextOpenFails = false

function makeChild(): FakeChild {
  const frame = document.createElement('iframe')
  document.body.appendChild(frame)
  const real = frame.contentWindow!
  let closed = false
  let size = { width: 1000, height: 640 }
  const observers: Array<() => void> = []
  ;(real as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    cb: (e: unknown[]) => void
    constructor(cb: (e: unknown[]) => void) { this.cb = cb }
    observe(target: Element) { queueMicrotask(() => this.cb([{ target, isIntersecting: true }])) }
    disconnect() {}
  }
  const close = vi.fn(() => { closed = true })
  const focus = vi.fn()
  const win = new Proxy(real, {
    get(target, prop) {
      if (prop === 'closed') return closed
      if (prop === 'close') return close
      if (prop === 'focus') return focus
      if (prop === 'ResizeObserver') return class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} }
      const value = Reflect.get(target, prop)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as Window
  const child: FakeChild = {
    win, frame, close, focus,
    isClosed: () => closed,
    resize: (w, hgt) => {
      size = { width: w, height: hgt }
      const body = real.document.querySelector<HTMLElement>('[data-pdf-pages-body]')
      if (body) Object.defineProperties(body, { clientWidth: { configurable: true, get: () => size.width }, clientHeight: { configurable: true, get: () => size.height } })
      observers.forEach(cb => cb())
    },
  }
  return child
}

let host: HTMLDivElement
let root: Root
const flush = async () => { await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }) }

function pdfPanel(id: string, extra: Partial<PanelState> = {}): PanelState {
  return { id, type: 'document', title: 'Document', filePath: `/workspace/${id}.pdf`, documentType: 'pdf', isDirty: false, owner: null, creatorActorId: 'human:test', pdfThumbnails: 'docked', ...extra } as PanelState
}
function seed(panels: PanelState[]) {
  useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'W', color: '', rootPath: '/workspace', worktrees: [], panels: Object.fromEntries(panels.map(p => [p.id, p])) }] as never, selectedWorkspaceId: 'ws-1' })
}
function mount(ids: string[] = ['deck']) {
  act(() => { root.render(<>{ids.map(id => <div key={id} data-test-panel={id}><DocumentPanel panelId={id} workspaceId="ws-1" /></div>)}</>) })
}
const record = (id = 'deck') => useAppStore.getState().workspaces[0].panels[id]
const panelEl = (id = 'deck') => host.querySelector<HTMLElement>(`[data-test-panel="${id}"]`)!
const popOutButton = (id = 'deck') => panelEl(id).querySelector<HTMLButtonElement>('[data-pdf-pages-popout]')!
const toggle = (id = 'deck') => panelEl(id).querySelector<HTMLButtonElement>('[data-pdf-thumbnails-toggle]')!
const pages = (id = 'deck') => panelEl(id).querySelector('[aria-label="PDF pages"]')?.textContent
const childDoc = (n = 0) => children[n].win.document
const childItem = (page: number, n = 0) => childDoc(n).querySelector<HTMLElement>(`[data-page="${page}"]`)
const childList = (n = 0) => childDoc(n).querySelector<HTMLElement>('[role="listbox"]')
/** The user closes the page window: it closes, and main reports it. */
async function closeWindow(n: number, panelId = 'deck') {
  act(() => { children[n].win.close() })
  await act(async () => { api.closed.forEach(cb => cb({ panelId, quitting: false })) })
  await flush()
}
async function popOut(id = 'deck') {
  await act(async () => { popOutButton(id).click() })
  await flush()
  children.at(-1)?.resize(1000, 640)
  await flush()
}

beforeEach(() => {
  vi.clearAllMocks()
  destroyed = 0
  children = []
  nextOpenFails = false
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  openSpy = vi.fn(() => {
    if (nextOpenFails) return null
    const child = makeChild()
    children.push(child)
    return child.win
  })
  vi.spyOn(window, 'open').mockImplementation(openSpy as never)
  api = { closed: [], bounds: [], zoom: [], restorable: vi.fn(async (saved: { bounds?: unknown }) => saved.bounds ?? null) }
  fsReadBinary = vi.fn(async () => pdfBytes(8))
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    fsReadBinary,
    shellShowInFolder: vi.fn(),
    uiStateSet: vi.fn(async () => {}),
    onPdfPagesClosed: (cb: Api['closed'][number]) => { api.closed.push(cb); return () => { api.closed = api.closed.filter(c => c !== cb) } },
    onPdfPagesBounds: (cb: Api['bounds'][number]) => { api.bounds.push(cb); return () => { api.bounds = api.bounds.filter(c => c !== cb) } },
    onPdfPagesZoom: (cb: Api['zoom'][number]) => { api.zoom.push(cb); return () => { api.zoom = api.zoom.filter(c => c !== cb) } },
    pdfPagesRestorable: api.restorable,
  }
  useUIStateStore.setState({ pdfThumbnailsLast: DEFAULT_UI_STATE.pdfThumbnailsLast })
  mockPdf()
  h.mac = true
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.querySelectorAll('iframe').forEach(f => f.remove())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useAppStore.setState(initialAppState, true)
})

describe('pop out and dock back (REQ-009)', () => {
  it('T-I-018 pop out opens cate-pdf-pages:<id>, the strip leaves the panel, the state is popped and the title is "<name> · Pages"; the PDF is loaded once', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    expect(panelEl().querySelector('[data-pdf-strip]')).not.toBeNull()
    await popOut()
    expect(openSpy).toHaveBeenCalledWith('', 'cate-pdf-pages:deck', 'width=760,height=600')
    expect(record().pdfThumbnails).toBe('popped')
    expect(panelEl().querySelector('[data-pdf-strip]')).toBeNull()
    expect(panelEl().querySelector('[role="separator"]')).toBeNull()
    expect(childDoc().title).toBe('deck.pdf · Pages')
    expect(childDoc().querySelectorAll('[role="option"]')).toHaveLength(8)
    expect(pdfMocks.getDocument).toHaveBeenCalledTimes(1)
  })

  it('T-I-019 while popped the panel shows no thumbnails group (no thumbnails button, no pop-out button); docked back, both return', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    expect(popOutButton().getAttribute('aria-label')).toBe('Pop out page thumbnails')
    expect(popOutButton().hasAttribute('aria-pressed')).toBe(false)
    expect(toggle().getAttribute('aria-label')).toBe('Hide page thumbnails')
    await popOut()
    expect(panelEl().querySelector('[aria-label="Page thumbnails"]')).toBeNull()
    expect(panelEl().querySelector('[data-pdf-pages-popout]')).toBeNull()
    expect(panelEl().querySelector('[data-pdf-thumbnails-toggle]')).toBeNull()
    // The rest of the header stays.
    expect(pages()).toContain('1 / 8')
    await closeWindow(0)
    expect(popOutButton()).not.toBeNull()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
  })

  it('T-I-020 when the window can\'t open, the panel stays as it was', async () => {
    seed([pdfPanel('deck', { pdfThumbnails: 'hidden' })]); mount(); await flush()
    nextOpenFails = true
    await act(async () => { popOutButton().click() })
    await flush()
    expect(record().pdfThumbnails).toBe('hidden')
    expect(popOutButton()).not.toBeNull()
    seed([pdfPanel('deck', { pdfThumbnails: 'docked' })]); await flush()
    await act(async () => { popOutButton().click() })
    await flush()
    expect(record().pdfThumbnails).toBe('docked')
    expect(panelEl().querySelector('[data-pdf-strip]')).not.toBeNull()
  })

  it('T-I-021 closing the window docks back: the strip returns; the window has no Dock back button', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    await popOut()
    expect([...childDoc().querySelectorAll('button')].map(b => b.textContent)).not.toContain('Dock back')
    await closeWindow(0)
    expect(record().pdfThumbnails).toBe('docked')
    expect(panelEl().querySelector('[data-pdf-strip]')).not.toBeNull()
    // Gaps GAP-027: the window the user closed no longer follows the theme (its mirror stopped).
    document.documentElement.setAttribute('data-test-theme', 'after-close')
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(childDoc(0).documentElement.getAttribute('data-test-theme')).toBeNull()
    document.documentElement.removeAttribute('data-test-theme')
    // A closed message for another panel changes nothing here.
    await popOut()
    await act(async () => { api.closed.forEach(cb => cb({ panelId: 'other', quitting: false })) })
    expect(record().pdfThumbnails).toBe('popped')
  })

  it('T-I-043 the closed message docks back even when it arrives before the window reads as closed; a late message about a window the panel closed itself is ignored', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    await popOut()
    const closedMessage = async () => { await act(async () => { api.closed.forEach(cb => cb({ panelId: 'deck', quitting: false })) }); await flush() }
    // Main reports the close; this renderer still sees the window open (as in the app).
    expect(children[0].isClosed()).toBe(false)
    await closedMessage()
    expect(record().pdfThumbnails).toBe('docked')
    expect(panelEl().querySelector('[data-pdf-strip]')).not.toBeNull()

    // The panel leaves popped by another route: it closes the window itself...
    await popOut()
    seed([pdfPanel('deck', { pdfThumbnails: 'hidden' })]); await flush()
    expect(children[1].close).toHaveBeenCalled()
    // ...and pops out again before main's message about that window comes. That message changes nothing.
    await popOut()
    await closedMessage()
    expect(record().pdfThumbnails).toBe('popped')
    expect(children[2].close).not.toHaveBeenCalled()
    // The user closing the new window still docks back.
    await closeWindow(2)
    expect(record().pdfThumbnails).toBe('docked')
  })
})

describe('opening the page window (REQ-010)', () => {
  it('T-I-028 two panels give two windows, and a click in one changes only its panel; ⌘ shortcuts the window doesn\'t handle reach the opener', async () => {
    seed([pdfPanel('deck'), pdfPanel('notes')]); mount(['deck', 'notes']); await flush()
    await popOut('deck')
    await popOut('notes')
    expect(openSpy.mock.calls.map(c => c[1])).toStrictEqual(['cate-pdf-pages:deck', 'cate-pdf-pages:notes'])
    await act(async () => { childItem(5, 0)!.click() })
    expect(pages('deck')).toContain('5 / 8')
    expect(pages('notes')).toContain('1 / 8')
    const seen = vi.fn()
    document.addEventListener('keydown', seen)
    await act(async () => { childList(1)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })) })
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ key: 'k', metaKey: true }))
    // ⌘+ is the window's own and is not forwarded.
    seen.mockClear()
    await act(async () => { childList(1)!.dispatchEvent(new KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true })) })
    expect(seen).not.toHaveBeenCalled()
    document.removeEventListener('keydown', seen)
  })

  it('T-I-030 on macOS the toolbar has the traffic-light inset and the title text; elsewhere neither, same controls in the same order; the bar drags, its controls do not', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    await popOut()
    const bar = () => childDoc(children.length - 1).querySelector<HTMLElement>('[data-pdf-pages-toolbar]')!
    const controls = () => [...bar().querySelectorAll('[aria-label], button')].map(el => el.getAttribute('aria-label') ?? el.textContent)
    expect(bar().querySelector('[data-traffic-light-inset]')).not.toBeNull()
    expect(bar().querySelector('[data-pdf-pages-title]')!.textContent).toBe('deck.pdf · Pages')
    expect(bar().style.getPropertyValue('-webkit-app-region') || (bar().style as unknown as Record<string, string>).WebkitAppRegion).toBe('drag')
    const layoutGroup = bar().querySelector<HTMLElement>('[role="group"]')!
    expect(layoutGroup.style.getPropertyValue('-webkit-app-region') || (layoutGroup.style as unknown as Record<string, string>).WebkitAppRegion).toBe('no-drag')
    const macControls = controls()
    await closeWindow(children.length - 1)
    h.mac = false
    await popOut()
    expect(bar().querySelector('[data-traffic-light-inset]')).toBeNull()
    expect(bar().querySelector('[data-pdf-pages-title]')!.textContent).toBe('')
    expect(controls()).toStrictEqual(macControls)
    // The native frame shows the title from the document.
    expect(childDoc(children.length - 1).title).toBe('deck.pdf · Pages')
  })
})

describe('layouts and the grid size (REQ-011, REQ-012)', () => {
  it('T-I-025 the switcher offers three named layouts with app tooltips; the slider shows only in grid; the selection and page on show are kept; layout and size are saved', async () => {
    seed([pdfPanel('deck', { initialPage: 3 })]); mount(); await flush()
    await popOut()
    const doc = childDoc()
    const segment = (name: string) => doc.querySelector<HTMLButtonElement>(`[data-pdf-pages-toolbar] button[aria-label="${name}"]`)!
    expect(['Vertical', 'Horizontal', 'Grid'].map(n => segment(n).getAttribute('aria-pressed'))).toStrictEqual(['false', 'false', 'true'])
    expect(doc.querySelector('[aria-label="Thumbnail size"]')).not.toBeNull()
    expect(childList()!.dataset.layout).toBe('grid')
    await act(async () => { segment('Vertical').focus(); await new Promise(r => setTimeout(r, 300)) })
    expect(doc.body.querySelector('[role="tooltip"]')?.textContent).toBe('Vertical')
    await act(async () => { segment('Vertical').click() })
    expect(childList()!.dataset.layout).toBe('vertical')
    expect(doc.querySelector('[aria-label="Thumbnail size"]')).toBeNull()
    expect(record().pdfPagesWindow).toMatchObject({ layout: 'vertical' })
    await act(async () => { segment('Horizontal').click() })
    expect(childList()!.dataset.layout).toBe('horizontal')
    // REQ-011 AC3 (Gaps GAP-023): the vertical wheel scrolls the row sideways; a sideways or ⌘-wheel is left alone.
    childList()!.scrollLeft = 0
    const wheel = (init: WheelEventInit) => { const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }); act(() => { childList()!.dispatchEvent(e) }); return e }
    expect(wheel({ deltaY: 120 }).defaultPrevented).toBe(true)
    expect(childList()!.scrollLeft).toBe(120)
    expect(wheel({ deltaX: 50, deltaY: 10 }).defaultPrevented).toBe(false)
    expect(wheel({ deltaY: 80, metaKey: true }).defaultPrevented).toBe(false)
    expect(childList()!.scrollLeft).toBe(120)
    expect(childItem(3)!.getAttribute('aria-current')).toBe('page')
    await act(async () => { segment('Grid').click() })
    const slider = doc.querySelector<HTMLInputElement>('[aria-label="Thumbnail size"]')!
    expect([slider.min, slider.max, slider.step, slider.value]).toStrictEqual(['100', '420', '10', '200'])
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(slider, '330')
      slider.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(record().pdfPagesWindow).toMatchObject({ layout: 'grid', size: 330 })
    // ⌘− in the window steps the size; from main's menu routing too.
    await act(async () => { childList()!.dispatchEvent(new KeyboardEvent('keydown', { key: '-', metaKey: true, bubbles: true, cancelable: true })) })
    expect(record().pdfPagesWindow).toMatchObject({ size: 290 })
    await act(async () => { api.zoom.forEach(cb => cb({ panelId: 'deck', step: 1 })) })
    expect(record().pdfPagesWindow).toMatchObject({ size: 330 })
    await act(async () => { segment('Vertical').click() })
    await act(async () => { api.zoom.forEach(cb => cb({ panelId: 'deck', step: 1 })) })
    expect(record().pdfPagesWindow).toMatchObject({ layout: 'vertical', size: 330 })
  })
})

describe('fit all pages (REQ-012 AC6–AC9)', () => {
  it('T-I-045 Fit all pages shows in grid only; on, the size follows the window and the slider shows it; the slider and ⌘± turn it off; it is saved', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    await popOut()
    const doc = childDoc()
    const fitAll = () => doc.querySelector<HTMLButtonElement>('[data-pdf-pages-fit-all]')
    const slider = () => doc.querySelector<HTMLInputElement>('[aria-label="Thumbnail size"]')!
    const column = () => parseInt(childList()!.style.gridTemplateColumns.match(/(\d+)px/)![1], 10) - 12
    const segment = (name: string) => doc.querySelector<HTMLButtonElement>(`[data-pdf-pages-toolbar] button[aria-label="${name}"]`)!
    expect(fitAll()!.getAttribute('aria-label')).toBe('Fit all pages')
    expect(fitAll()!.getAttribute('aria-pressed')).toBe('false')
    expect(column()).toBe(200)

    // On: the 8 pages fit the 1000 × 640 body; the card is the fitted size, the slider shows it.
    await act(async () => { fitAll()!.click() })
    expect(record().pdfPagesWindow).toMatchObject({ auto: true })
    expect(fitAll()!.getAttribute('aria-pressed')).toBe('true')
    const big = fitAllGridSize(1000, 640, 8, 9 / 16)
    expect(column()).toBe(big)
    expect(slider().value).toBe(String(clampGridSize(big)))
    // The window gets smaller: the cards follow it.
    await act(async () => { children[0].resize(600, 400) })
    const small = fitAllGridSize(600, 400, 8, 9 / 16)
    expect(small).toBeLessThan(big)
    expect(column()).toBe(small)
    expect(slider().value).toBe(String(clampGridSize(small)))

    // Hidden outside grid, kept for when grid comes back.
    await act(async () => { segment('Vertical').click() })
    expect(fitAll()).toBeNull()
    await act(async () => { segment('Grid').click() })
    expect(fitAll()!.getAttribute('aria-pressed')).toBe('true')

    // ⌘+ steps from the size in use and turns it off.
    await act(async () => { childList()!.dispatchEvent(new KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true })) })
    expect(record().pdfPagesWindow).toMatchObject({ auto: false, size: clampGridSize(small) + 40 })
    expect(fitAll()!.getAttribute('aria-pressed')).toBe('false')
    // Back on, then the slider turns it off.
    await act(async () => { fitAll()!.click() })
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(slider(), '150')
      slider().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(record().pdfPagesWindow).toMatchObject({ auto: false, size: 150 })
    expect(column()).toBe(150)
    // ⌘− from main's menu routing turns it off as well.
    await act(async () => { fitAll()!.click() })
    await act(async () => { api.zoom.forEach(cb => cb({ panelId: 'deck', step: -1 })) })
    expect(record().pdfPagesWindow).toMatchObject({ auto: false, size: clampGridSize(small) - 40 })
  })
})

describe('the page window controls its panel (REQ-013)', () => {
  it('T-I-022 a click or arrow in the window shows that page in the panel and never focuses the panel\'s window', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    await popOut()
    const focus = vi.spyOn(window, 'focus')
    await act(async () => { childItem(4)!.click() })
    expect(pages()).toContain('4 / 8')
    act(() => childList()!.focus())
    await act(async () => { childList()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    expect(pages()).toContain('5 / 8')
    expect(focus).not.toHaveBeenCalled()
    expect(children[0].focus).not.toHaveBeenCalled()
  })

  it('T-I-038 presses, clicks and right-clicks in the window never reach the main window\'s handlers above the panel (the canvas would start a selection); the window still works', async () => {
    seed([pdfPanel('deck')])
    // The canvas and its node above the panel, as spies.
    const above = { mouseDown: vi.fn(), pointerDown: vi.fn(), mouseUp: vi.fn(), click: vi.fn(), contextMenu: vi.fn() }
    act(() => {
      root.render(
        <div onMouseDown={above.mouseDown} onPointerDown={above.pointerDown} onMouseUp={above.mouseUp} onClick={above.click} onContextMenu={above.contextMenu}>
          <div data-test-panel="deck"><DocumentPanel panelId="deck" workspaceId="ws-1" /></div>
        </div>,
      )
    })
    await flush()
    await popOut()
    for (const above_ of Object.values(above)) above_.mockClear()
    const press = (target: Element, type: string, extra: MouseEventInit = {}) => act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...extra })) })

    for (const target of [childItem(3)!, childList()!]) {
      press(target, 'pointerdown'); press(target, 'mousedown'); press(target, 'mouseup'); press(target, 'contextmenu', { button: 2 })
    }
    await act(async () => { childItem(3)!.click() })
    for (const [name, spy] of Object.entries(above)) expect(spy, name).not.toHaveBeenCalled()
    // The window's own handlers still ran: the page shows in the panel.
    expect(pages()).toContain('3 / 8')

    // The toolbar's buttons too.
    const vertical = childDoc().querySelector<HTMLElement>('[aria-label="Vertical"]')!
    press(vertical, 'mousedown')
    await act(async () => { vertical.click() })
    for (const [name, spy] of Object.entries(above)) expect(spy, name).not.toHaveBeenCalled()
    expect(record().pdfPagesWindow?.layout).toBe('vertical')
  })

  it('T-I-023 a page change from outside (the agent, ⌃⌘C links) moves the window\'s highlight', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    await popOut()
    expect(childItem(1)!.getAttribute('aria-current')).toBe('page')
    await act(async () => { requestDocumentPage('deck', 6) })
    expect(pages()).toContain('6 / 8')
    expect(childItem(6)!.getAttribute('aria-current')).toBe('page')
    expect(childItem(1)!.getAttribute('aria-current')).toBeNull()
  })

  it('T-I-024 a reload shows the new count and the kept page; a failed reload leaves the window open and empty with no text; the next good reload brings the pages back', async () => {
    seed([pdfPanel('deck', { initialPage: 6 })]); mount(); await flush()
    await popOut()
    fsReadBinary.mockResolvedValue(pdfBytes(5))
    await act(async () => { await documentReloaderFor('deck')!() }); await flush()
    expect(pages()).toContain('5 / 5')
    expect(childDoc().querySelectorAll('[role="option"]')).toHaveLength(5)
    expect(childItem(5)!.getAttribute('aria-current')).toBe('page')
    // A read failure: the panel shows its error, the window stays, empty.
    fsReadBinary.mockRejectedValueOnce(new Error('disk gone'))
    await act(async () => { await documentReloaderFor('deck')!() }); await flush()
    expect(children[0].close).not.toHaveBeenCalled()
    expect(childDoc().querySelectorAll('[role="option"]')).toHaveLength(0)
    expect(childDoc().querySelector('[data-pdf-pages-body]')!.textContent).toBe('')
    expect(record().pdfThumbnails).toBe('popped')
    // A good reload: the same window shows the pages again.
    fsReadBinary.mockResolvedValue(pdfBytes(7))
    await act(async () => { await documentReloaderFor('deck')!() }); await flush()
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(childDoc().querySelectorAll('[role="option"]')).toHaveLength(7)
  })
})

describe('lifecycle and saved state (REQ-014)', () => {
  it('T-I-026 closing the panel closes the window; a close while the app quits keeps the panel popped', async () => {
    seed([pdfPanel('deck')]); mount(); await flush()
    await popOut()
    act(() => { children[0].win.close() })
    await act(async () => { api.closed.forEach(cb => cb({ panelId: 'deck', quitting: true })) })
    expect(record().pdfThumbnails).toBe('popped')
    act(() => root.unmount())
    root = createRoot(host)
    seed([pdfPanel('deck', { pdfThumbnails: 'popped' })]); mount(); await flush()
    expect(children).toHaveLength(2)
    act(() => root.unmount())
    root = createRoot(host)
    expect(children[1].close).toHaveBeenCalled()
    expect(record().pdfThumbnails).toBe('popped')
  })

  it('T-I-027 a restored popped panel reopens at its saved bounds when they are usable, else at the default size; if it can\'t open it docks', async () => {
    const bounds = { x: 40, y: 50, width: 800, height: 520 }
    seed([pdfPanel('deck', { pdfThumbnails: 'popped', pdfPagesWindow: { layout: 'vertical', size: 200, bounds, displayId: 2 } })]); mount(); await flush()
    expect(api.restorable).toHaveBeenCalledWith({ bounds, displayId: 2 })
    expect(openSpy).toHaveBeenLastCalledWith('', 'cate-pdf-pages:deck', 'width=800,height=520,left=40,top=50')
    expect(childList()?.dataset.layout).toBe('vertical')
    act(() => root.unmount()); root = createRoot(host)

    api.restorable.mockResolvedValue(null)
    seed([pdfPanel('deck', { pdfThumbnails: 'popped', pdfPagesWindow: { layout: 'grid', size: 200, bounds } })]); mount(); await flush()
    expect(openSpy).toHaveBeenLastCalledWith('', 'cate-pdf-pages:deck', 'width=760,height=600')
    act(() => root.unmount()); root = createRoot(host)

    nextOpenFails = true
    seed([pdfPanel('deck', { pdfThumbnails: 'popped' })]); mount(); await flush()
    expect(record().pdfThumbnails).toBe('docked')
    expect(panelEl().querySelector('[data-pdf-strip]')).not.toBeNull()
    // Bounds reported by main are saved with the panel.
    nextOpenFails = false
    await popOut()
    await act(async () => { api.bounds.forEach(cb => cb({ panelId: 'deck', bounds: { x: 1, y: 2, width: 640, height: 480 }, displayId: 3 })) })
    expect(record().pdfPagesWindow).toMatchObject({ bounds: { x: 1, y: 2, width: 640, height: 480 }, displayId: 3 })
  })
})
