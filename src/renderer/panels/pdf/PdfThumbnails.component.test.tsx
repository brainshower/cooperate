// @vitest-environment jsdom
// PDF Thumbnails Test Plan §4.1.2–§4.1.4 — the thumbnail list (Spec §6.1.2 REQ-002, §6.1.3 REQ-003, §6.1.4 REQ-004).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as pdfjsLib from 'pdfjs-dist'
import { stripSpacing } from './stripLayout'
import { PdfThumbnails, type PdfThumbnailsProps } from './PdfThumbnails'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type RenderCall = { page: number; scale: number; resolve: () => void; reject: (e: unknown) => void; cancelled: boolean }

/** A pdf.js stand-in: per-page sizes, and renders the test settles by hand. */
function fakePdf(sizes: Array<[number, number]>) {
  const renders: RenderCall[] = []
  const pdf = {
    numPages: sizes.length,
    getPage: vi.fn(async (n: number) => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: sizes[n - 1][0] * scale, height: sizes[n - 1][1] * scale }),
      render: () => {
        let resolve!: () => void, reject!: (e: unknown) => void
        const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
        const call: RenderCall = { page: n, scale: 0, resolve, reject, cancelled: false }
        renders.push(call)
        return { promise, cancel: () => { call.cancelled = true; reject(Object.assign(new Error('c'), { name: 'RenderingCancelledException' })) } }
      },
    })),
  }
  return { pdf: pdf as unknown as pdfjsLib.PDFDocumentProxy, renders }
}

let observed: Element[] = []
let ioCallback: ((entries: { target: Element; isIntersecting: boolean }[]) => void) | null = null
let ioOptions: { root?: Element | null; rootMargin?: string } | undefined
function intersect(pages: number[], on = true) {
  const entries = observed.filter(el => pages.includes(Number((el as HTMLElement).dataset.page))).map(target => ({ target, isIntersecting: on }))
  act(() => { ioCallback?.(entries) })
}

let host: HTMLDivElement
let root: Root
const flush = async () => { await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }) }

beforeEach(() => {
  observed = []
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: typeof ioCallback, options?: typeof ioOptions) { ioCallback = cb; ioOptions = options }
    observe(el: Element) { observed.push(el) }
    disconnect() { observed = [] }
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function mount(over: Partial<PdfThumbnailsProps> & { pdf: pdfjsLib.PDFDocumentProxy; numPages: number }) {
  const props: PdfThumbnailsProps = {
    currentPage: 1, onShowPage: vi.fn(), layout: 'vertical', variant: 'strip',
    box: { kind: 'width', value: 136 }, renderBox: { kind: 'width', value: 136 }, ...over,
  }
  act(() => { root.render(<PdfThumbnails {...props} />) })
  return { props, rerender: (more: Partial<PdfThumbnailsProps>) => { Object.assign(props, more); act(() => { root.render(<PdfThumbnails {...props} />) }) } }
}
const list = () => host.querySelector<HTMLElement>('[role="listbox"]')!
const items = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')]
const item = (n: number) => host.querySelector<HTMLElement>(`[data-page="${n}"]`)!
const key = (k: string, extra: KeyboardEventInit = {}) => act(() => { list().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra })) })
const landscape = (n: number) => Array.from({ length: n }, () => [1280, 720] as [number, number])
const selectedPage = () => host.querySelector<HTMLElement>('[data-selected]')?.dataset.page
const MAT = 'color-mix(in srgb, var(--focus-blue) 28%, transparent)'
const matted = () => items().filter(i => i.style.background === MAT).map(i => i.dataset.page)

describe('PdfThumbnails — items and page on show (REQ-002)', () => {
  it('T-I-001 lists every page as an option labelled "Page N" with its number, in a "Page thumbnails" listbox', async () => {
    const { pdf } = fakePdf(landscape(5))
    mount({ pdf, numPages: 5 })
    await flush()
    expect(list().getAttribute('aria-label')).toBe('Page thumbnails')
    expect(items().map(i => i.getAttribute('aria-label'))).toStrictEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4', 'Page 5'])
    expect(items().map(i => i.textContent)).toStrictEqual(['1', '2', '3', '4', '5'])
  })

  it('T-I-037 the page number sits on the card, bottom right, with no row of its own; the page on show\'s number takes the accent', async () => {
    const { pdf } = fakePdf(landscape(3))
    mount({ pdf, numPages: 3, currentPage: 2 })
    await flush()
    for (const n of [1, 2, 3]) {
      const number = item(n).querySelector<HTMLElement>('[data-thumbnail-number]')!
      expect(number.textContent).toBe(String(n))
      // On the card itself, so the item is the card plus its padding, nothing below it.
      expect(number.parentElement).toBe(item(n).firstElementChild)
      expect(number.className).toContain('absolute')
      expect([number.style.right, number.style.bottom]).toStrictEqual(['5px', '5px'])
      expect(item(n).children).toHaveLength(1)
    }
    expect(item(2).querySelector<HTMLElement>('[data-thumbnail-number]')!.style.background).toBe('var(--link)')
    for (const n of [1, 2]) expect(item(n).querySelector<HTMLElement>('[data-thumbnail-number]')!.style.boxShadow).toBe('0 0 0 1px var(--border-strong)')
    expect(item(1).querySelector<HTMLElement>('[data-thumbnail-number]')!.style.background).toBe('var(--surface-2)')
  })

  it('T-I-039 in the docked strip the gaps, paddings and number chip follow the strip\'s width; the page window keeps its own', async () => {
    const { pdf } = fakePdf(landscape(3))
    const { rerender } = mount({ pdf, numPages: 3, spacing: stripSpacing(96) })
    await flush()
    const chip = () => item(1).querySelector<HTMLElement>('[data-thumbnail-number]')!
    // At the minimum width: small gaps and paddings, a smaller chip.
    expect(list().style.gap).toBe('4px')
    expect(list().style.padding).toBe('8px 8px 10px')
    expect(item(1).style.padding).toBe('3px')
    expect([chip().style.height, chip().style.fontSize, chip().style.right]).toStrictEqual(['14px', '9.5px', '3px'])
    // At the default width: today's spacing.
    rerender({ spacing: stripSpacing(168) })
    expect(list().style.gap).toBe('10px')
    expect(list().style.padding).toBe('12px 10px 16px')
    expect(item(1).style.padding).toBe('6px')
    expect([chip().style.height, chip().style.fontSize, chip().style.right]).toStrictEqual(['16px', '10.5px', '5px'])
    // The page window ignores strip spacing.
    rerender({ variant: 'window', layout: 'grid', spacing: stripSpacing(96) })
    expect(list().style.gap).toBe('10px')
    expect(item(1).style.padding).toBe('6px')
    expect(chip().style.height).toBe('16px')
  })

  it('T-I-044 the window grid has columns as wide as the card plus its padding, centred; each size step widens them', async () => {
    const { pdf } = fakePdf(landscape(6))
    const { rerender } = mount({ pdf, numPages: 6, variant: 'window', layout: 'grid', columns: 4, box: { kind: 'width', value: 200 }, renderBox: { kind: 'width', value: 200 } })
    await flush()
    expect(list().style.gridTemplateColumns).toBe('repeat(4, 212px)')
    expect(list().style.justifyContent).toBe('center')
    rerender({ box: { kind: 'width', value: 210 }, renderBox: { kind: 'width', value: 210 } })
    expect(list().style.gridTemplateColumns).toBe('repeat(4, 222px)')
    // Other layouts have no grid template.
    rerender({ layout: 'vertical', columns: 1 })
    expect(list().style.gridTemplateColumns).toBe('')
  })

  it('T-I-002 exactly one item is the page on show, and it moves with currentPage', async () => {
    const { pdf } = fakePdf(landscape(5))
    const { rerender } = mount({ pdf, numPages: 5, currentPage: 3 })
    await flush()
    expect(items().filter(i => i.getAttribute('aria-current') === 'page').map(i => i.dataset.page)).toStrictEqual(['3'])
    // The page on show sits on an accent mat, framed in the accent; no other item has a tile.
    expect(matted()).toStrictEqual(['3'])
    expect(item(3).style.boxShadow).toBe('inset 0 0 0 2px var(--focus-blue)')
    expect(items().filter(i => i.dataset.page !== '3').every(i => i.style.background === '' && i.style.boxShadow === '')).toBe(true)
    rerender({ currentPage: 5 })
    expect(items().filter(i => i.getAttribute('aria-current') === 'page').map(i => i.dataset.page)).toStrictEqual(['5'])
    expect(matted()).toStrictEqual(['5'])
    expect(item(3).style.background).toBe('')
  })

  it('T-I-003 a page change scrolls its item into view; a wheel scroll alone is left alone', async () => {
    const { pdf } = fakePdf(landscape(10))
    const { rerender } = mount({ pdf, numPages: 10, currentPage: 1 })
    await flush()
    Object.defineProperty(list(), 'clientHeight', { configurable: true, value: 300 })
    items().forEach((el, i) => {
      Object.defineProperty(el, 'offsetTop', { configurable: true, value: i * 100 })
      Object.defineProperty(el, 'offsetHeight', { configurable: true, value: 100 })
    })
    rerender({ currentPage: 8 })
    expect(list().scrollTop).toBe(500)
    // Already in view: nothing moves.
    rerender({ currentPage: 7 })
    expect(list().scrollTop).toBe(500)
    // The user wheels away; re-rendering the same page must not pull the list back.
    list().scrollTop = 0
    rerender({ box: { kind: 'width', value: 140 } })
    expect(list().scrollTop).toBe(0)
    rerender({ currentPage: 1 })
    expect(list().scrollTop).toBe(0)
    // REQ-007 AC3: a reload (a new document) on the same page still reveals it.
    rerender({ currentPage: 9 })
    list().scrollTop = 0
    rerender({ pdf: fakePdf(landscape(10)).pdf })
    expect(list().scrollTop).toBe(600)
  })
})

describe('PdfThumbnails — mouse and keyboard (REQ-003)', () => {
  it('T-I-004 a click shows that page and moves the selection to it', async () => {
    const { pdf } = fakePdf(landscape(6))
    const { props } = mount({ pdf, numPages: 6, currentPage: 1 })
    await flush()
    act(() => { item(4).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); item(4).click() })
    expect(props.onShowPage).toHaveBeenCalledWith(4)
    expect(document.activeElement).toBe(list())
    expect(selectedPage()).toBe('4')
  })

  it('T-I-005 ↑ ↓ Home End show each selected page; modified arrows are ignored', async () => {
    const { pdf } = fakePdf(landscape(6))
    const { props } = mount({ pdf, numPages: 6, currentPage: 3 })
    await flush()
    act(() => list().focus())
    key('ArrowDown'); key('ArrowDown')
    expect(selectedPage()).toBe('5')
    // The page has not changed yet (onShowPage is a stub): the selection shows the grey
    // selection tile and the mat stays on the page on show.
    expect(item(5).style.background).toBe('var(--surface-hover-strong)')
    expect(item(5).style.boxShadow).toBe('inset 0 0 0 1px var(--border-strong)')
    expect(matted()).toStrictEqual(['3'])
    key('ArrowUp')
    expect(selectedPage()).toBe('4')
    key('End')
    expect(selectedPage()).toBe('6')
    key('ArrowDown')
    expect(selectedPage()).toBe('6')
    key('Home')
    expect(selectedPage()).toBe('1')
    for (const mod of [{ shiftKey: true }, { metaKey: true }, { altKey: true }, { ctrlKey: true }]) {
      const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true, ...mod })
      act(() => { list().dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false)
    }
    expect(selectedPage()).toBe('1')
    expect(vi.mocked(props.onShowPage).mock.calls.map(([page]) => page)).toStrictEqual([4, 5, 4, 6, 1])
    // Gaps GAP-020: not a data-keynav list, so the app's ⇧/⌘+arrow canvas shortcuts still work from it.
    expect(list().hasAttribute('data-keynav')).toBe(false)
  })

  it('shows pages immediately in horizontal and grid layouts', async () => {
    const { pdf } = fakePdf(landscape(8))
    const { props, rerender } = mount({ pdf, numPages: 8, currentPage: 3, variant: 'window', layout: 'horizontal' })
    await flush()
    act(() => list().focus())
    key('ArrowRight')
    expect(props.onShowPage).toHaveBeenLastCalledWith(4)
    rerender({ currentPage: 4, layout: 'grid', columns: 3 })
    key('ArrowDown')
    expect(props.onShowPage).toHaveBeenLastCalledWith(7)
    key('ArrowLeft')
    expect(props.onShowPage).toHaveBeenLastCalledWith(6)
  })

  it('T-I-006 Enter and Space show the selection; focus starts it on the page on show; it follows outside changes', async () => {
    const { pdf } = fakePdf(landscape(8))
    const { props, rerender } = mount({ pdf, numPages: 8, currentPage: 3 })
    await flush()
    act(() => list().focus())
    expect(selectedPage()).toBe('3')
    key('ArrowDown'); key('ArrowDown')
    key('Enter')
    expect(props.onShowPage).toHaveBeenLastCalledWith(5)
    rerender({ currentPage: 5 })
    key('ArrowUp')
    key(' ')
    expect(props.onShowPage).toHaveBeenLastCalledWith(4)
    // The page changes another way (header, agent): the selection follows.
    rerender({ currentPage: 7 })
    expect(selectedPage()).toBe('7')
    // Leaving and coming back starts on the page on show again.
    key('ArrowUp')
    act(() => list().blur())
    rerender({ currentPage: 2 })
    act(() => list().focus())
    expect(selectedPage()).toBe('2')
  })

  it('T-I-029 hover marks only the hovered item and changes neither the page nor the selection; a selected item shows only the selection', async () => {
    const { pdf } = fakePdf(landscape(6))
    const { props } = mount({ pdf, numPages: 6, currentPage: 2 })
    await flush()
    act(() => { item(4).dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
    expect(item(4).dataset.hovered).toBe('true')
    expect(item(4).style.background).toBe('var(--surface-hover)')
    expect(items().filter(i => i.dataset.hovered)).toHaveLength(1)
    expect(props.onShowPage).not.toHaveBeenCalled()
    expect(item(2).getAttribute('aria-current')).toBe('page')
    // Hovering the page on show keeps its mat.
    act(() => { item(2).dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
    expect(item(2).style.background).toBe(MAT)
    act(() => list().focus())
    expect(selectedPage()).toBe('2')
    act(() => { item(2).dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
    expect(item(2).dataset.hovered).toBeUndefined()
    // Selected and on show: the mat wins over the selection and the hover tiles.
    expect(item(2).style.background).toBe(MAT)
    expect(selectedPage()).toBe('2')
    act(() => { list().dispatchEvent(new PointerEvent('pointerout', { bubbles: true })) })
  })
})

describe('PdfThumbnails — the page on show orbits when the mouse starts moving', () => {
  let now = 10_000
  beforeEach(() => { now = 10_000; vi.spyOn(performance, 'now').mockImplementation(() => now) })
  afterEach(() => { vi.restoreAllMocks() })
  const move = (pointerType = 'mouse') => act(() => { item(1).dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType })) })
  const orbits = () => host.querySelectorAll<HTMLElement>('[data-thumbnail-orbit]')
  const orbitPage = () => orbits()[0]?.closest<HTMLElement>('[data-page]')?.dataset.page

  it('the first move over the list runs one orbit on the page on show; it ends when its animation does', async () => {
    const { pdf } = fakePdf(landscape(5))
    mount({ pdf, numPages: 5, currentPage: 3 })
    await flush()
    expect(orbits()).toHaveLength(0)
    move()
    expect(orbits()).toHaveLength(1)
    expect(orbitPage()).toBe('3')
    expect(orbits()[0].className).toContain('pdf-thumbnail-orbit')
    expect(orbits()[0].getAttribute('aria-hidden')).toBe('true')
    act(() => { orbits()[0].dispatchEvent(new Event('animationend', { bubbles: true })) })
    expect(orbits()).toHaveLength(0)
  })

  it('moving on without a pause keeps the running orbit; a move after a pause starts a new one', async () => {
    const { pdf } = fakePdf(landscape(5))
    mount({ pdf, numPages: 5, currentPage: 2 })
    await flush()
    move()
    const first = orbits()[0]
    now += 500; move()
    now += 1000; move()
    expect(orbits()[0]).toBe(first)
    act(() => { first.dispatchEvent(new Event('animationend', { bubbles: true })) })
    now += 1000; move()
    expect(orbits()).toHaveLength(0)
    now += 1300; move()
    expect(orbits()).toHaveLength(1)
    expect(orbitPage()).toBe('2')
  })

  it('leaving the list and coming back starts a new orbit at once', async () => {
    const { pdf } = fakePdf(landscape(5))
    mount({ pdf, numPages: 5, currentPage: 2 })
    await flush()
    move()
    const first = orbits()[0]
    act(() => { list().dispatchEvent(new PointerEvent('pointerout', { bubbles: true })) })
    now += 100; move()
    expect(orbits()).toHaveLength(1)
    expect(orbits()[0]).not.toBe(first)
  })

  it('a touch, or no page on show in the list, starts no orbit; a page change ends a running one', async () => {
    const { pdf } = fakePdf(landscape(5))
    const { rerender } = mount({ pdf, numPages: 5, currentPage: 2 })
    await flush()
    move('touch')
    expect(orbits()).toHaveLength(0)
    move()
    expect(orbitPage()).toBe('2')
    rerender({ currentPage: 4 })
    expect(orbits()).toHaveLength(0)
    rerender({ currentPage: 9 })
    now += 2000; move()
    expect(orbits()).toHaveLength(0)
  })
})

describe('PdfThumbnails — lazy rendering (REQ-004)', () => {
  it('T-I-007 a still-rendering card already has its page\'s size; a failed page shows the mark and stays clickable and selectable', async () => {
    const { pdf, renders } = fakePdf([[1280, 720], [612, 792], [1280, 720]])
    const { props } = mount({ pdf, numPages: 3 })
    await flush()
    const card = (n: number) => item(n).firstElementChild as HTMLElement
    expect(item(2).dataset.state).toBe('pending')
    expect([card(2).style.width, card(2).style.height]).toStrictEqual(['84px', '109px'])
    expect([card(1).style.width, card(1).style.height]).toStrictEqual(['136px', '77px'])
    intersect([1, 2, 3])
    await flush()
    act(() => { renders.find(r => r.page === 2)!.reject(new Error('broken page')) })
    await flush()
    expect(item(2).dataset.state).toBe('failed')
    expect(item(2).querySelector('[data-thumbnail-failed]')).not.toBeNull()
    expect(item(1).querySelector('[data-thumbnail-failed]')).toBeNull()
    expect(item(2).textContent).toBe('2')
    act(() => { item(2).click() })
    expect(props.onShowPage).toHaveBeenCalledWith(2)
    act(() => list().focus()); key('Home'); key('ArrowDown')
    expect(selectedPage()).toBe('2')
  })

  it('T-I-008 only items near view render; scrolling renders more; 300 pages render only what was in view', async () => {
    const { pdf, renders } = fakePdf(landscape(300))
    const { rerender } = mount({ pdf, numPages: 300 })
    await flush()
    expect(renders).toHaveLength(0)
    // AC1: the strip is the root, and "near" is one strip-length beyond each edge.
    expect(ioOptions?.root).toBe(list())
    expect(ioOptions?.rootMargin).toBe('100% 0px')
    expect(list().dataset.idle).toBe('true')
    intersect([1, 2, 3, 4, 5, 6])
    await flush()
    expect(new Set(renders.map(r => r.page)).size).toBeLessThanOrEqual(4)
    for (const r of [...renders]) act(() => r.resolve())
    await flush()
    for (const r of [...renders]) act(() => r.resolve())
    await flush()
    expect([...new Set(renders.map(r => r.page))].sort((a, b) => a - b)).toStrictEqual([1, 2, 3, 4, 5, 6])
    expect(item(1).dataset.state).toBe('drawn')
    intersect([1, 2, 3, 4, 5, 6], false)
    intersect([150, 151])
    await flush()
    expect(renders.map(r => r.page).filter(p => p > 6).sort()).toStrictEqual([150, 151])
    expect(Math.max(...renders.map(r => r.page))).toBeLessThan(300)
    // Scrolling back doesn't re-render a drawn page (AC4).
    intersect([1])
    await flush()
    expect(renders.filter(r => r.page === 1)).toHaveLength(1)
    // A new document (a reload) starts with nothing drawn and draws again.
    const next = fakePdf(landscape(300))
    rerender({ pdf: next.pdf })
    await flush()
    expect(item(1).dataset.state).toBe('pending')
    intersect([1])
    await flush()
    expect(next.renders.map(r => r.page)).toContain(1)
    expect(list().dataset.idle).toBe('false')
  })
})
