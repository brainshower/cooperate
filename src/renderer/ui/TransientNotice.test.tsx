// jsdom: T-I-013 (REQ-034, Build Spec C-9) — the transient notice's timeline,
// replacement, non-interactivity and the three texts.
// Test Plans: context-service §4.2.3, always-on-server-fixes §4.6.7, optimization-capture §4.5.2, optimization-capture §4.5.6
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { copiedNotice, copyFailedNotice, noticeLabel, readoutFocusedNotice } from '../context/copyNotice'
import { readFileSync } from 'node:fs'
import { TransientNoticeHost, leadFit } from './TransientNotice'
import { showTransientNotice, useTransientNoticeStore } from './transientNoticeStore'
import { useControlStore } from '../lib/workspace/workspaceControl'
import { IS_MAC } from '../lib/platform'
import { useUIStore } from '../stores/uiStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  useTransientNoticeStore.setState({ notice: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => { root.render(<TransientNoticeHost />) })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const pill = (): HTMLElement | null => document.querySelector('[data-testid="transient-notice"]')
const advance = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }

function envelope(label: string): ContextEnvelope {
  return {
    capturedAt: '2026-09-22T10:00:00.000Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id: 'k-73', label, detail: { truncated: false } }],
    rendering: { windowId: 1, panel: { id: 'p', type: 'kanban' }, location: null },
  }
}

describe('TransientNoticeHost (REQ-034)', () => {
  it('T-I-013 fades in over 120 ms, holds 1.6 s, fades out over 200 ms, then is gone', () => {
    expect(pill()).toBeNull()
    act(() => { showTransientNotice(copiedNotice(envelope('Wire PTT turn boundary'))) })
    expect(pill()?.dataset.phase).toBe('in')
    advance(119)
    expect(pill()?.dataset.phase).toBe('in')
    advance(1)
    expect(pill()?.dataset.phase).toBe('hold')
    advance(1599)
    expect(pill()?.dataset.phase).toBe('hold')
    advance(1)
    expect(pill()?.dataset.phase).toBe('out')
    advance(199)
    expect(pill()?.dataset.phase).toBe('out')
    advance(1)
    expect(pill()).toBeNull()
    expect(useTransientNoticeStore.getState().notice).toBeNull()
  })

  it('T-I-23.3.32 a notice with its own hold (the discarded-edits note: 6 s) holds that long, then fades out as usual', () => {
    act(() => { showTransientNotice({ state: 'warning', lead: 'draft.txt was closed on Made-up Studio', what: 'Its unsaved edits here were discarded.', text: 'x', holdMs: 6_000 }) })
    advance(120)
    expect(pill()?.dataset.phase).toBe('hold')
    advance(5_999)
    expect(pill()?.dataset.phase, 'still showing after nearly 6 s').toBe('hold')
    advance(1)
    expect(pill()?.dataset.phase).toBe('out')
    advance(200)
    expect(pill()).toBeNull()
  })

  it('T-I-013 a second notice replaces the first and restarts the timer rather than stacking', () => {
    act(() => { showTransientNotice(copiedNotice(envelope('First'))) })
    advance(1000)
    const firstId = pill()?.dataset.noticeId
    act(() => { showTransientNotice(copiedNotice(envelope('Second'))) })
    expect(document.querySelectorAll('[data-testid="transient-notice"]')).toHaveLength(1)
    expect(pill()?.dataset.noticeId).not.toBe(firstId)
    expect(pill()?.getAttribute('aria-label')).toBe('Context copied · card Second')
    expect(pill()?.dataset.phase).toBe('in')
    // The first notice's timers no longer apply: 1000 ms later we are still holding.
    advance(1000)
    expect(pill()?.dataset.phase).toBe('hold')
    advance(720)
    expect(pill()?.dataset.phase).toBe('out')
    advance(200)
    expect(pill()).toBeNull()
  })

  it('T-I-013 takes no pointer events and is never focused', () => {
    const active = document.createElement('input')
    document.body.appendChild(active)
    active.focus()
    act(() => { showTransientNotice(copiedNotice(envelope('Wire'))) })
    const element = pill()!
    expect(getComputedStyle(element).pointerEvents).toBe('none')
    expect(element.hasAttribute('tabindex')).toBe(false)
    expect(element.querySelectorAll('button, a, input, [tabindex]')).toHaveLength(0)
    expect(document.activeElement).toBe(active)
    active.remove()
  })

  it('T-I-013 success shows the kind as a small uppercase label plus the display label cut at 40 with an ellipsis; warning and error texts', () => {
    const long = 'A'.repeat(39) + 'BCDE'
    act(() => { showTransientNotice(copiedNotice(envelope(long))) })
    const element = pill()!
    expect(element.dataset.state).toBe('success')
    expect(element.querySelector('[data-testid="transient-notice-kind"]')?.textContent).toBe('card')
    // The uppercase transform is a stylesheet rule (checked computed in T-E-036); here the class carries it.
    expect(element.querySelector('[data-testid="transient-notice-kind"]')?.className).toBe('tn-kind')
    const what = element.querySelector('[data-testid="transient-notice-what"]')?.textContent
    expect(what).toBe(`${'A'.repeat(39)}B…`)
    expect(Array.from(what!.slice(0, -1))).toHaveLength(40)
    expect(element.textContent).not.toContain('"')
    expect(element.getAttribute('aria-label')).toBe(`Context copied · card ${'A'.repeat(39)}B…`)
    expect(noticeLabel('x'.repeat(40))).toBe('x'.repeat(40))
    expect(noticeLabel('🚀'.repeat(41))).toBe(`${'🚀'.repeat(40)}…`)

    act(() => { showTransientNotice(readoutFocusedNotice()) })
    expect(pill()?.dataset.state).toBe('warning')
    expect(pill()?.getAttribute('aria-label')).toBe('Nothing copied. The debug readout is focused.')
    expect(pill()?.querySelector('[data-testid="transient-notice-kind"]')).toBeNull()
    expect(pill()?.querySelector('[data-testid="transient-notice-what"]')?.textContent).toBe('The debug readout is focused.')

    act(() => { showTransientNotice(copyFailedNotice()) })
    expect(pill()?.dataset.state).toBe('error')
    expect(pill()?.getAttribute('aria-label')).toBe("Couldn't copy context")
    expect(pill()?.textContent).toBe("Couldn't copy context")
  })
})

// T-I-23.3.34 (Always-On Server Fixes C-22, DGAP-018, DGAP-019): the pill never runs past its
// window, and while the control strip shows it sits 12 px below the strip. jsdom has no layout,
// so the stylesheet's rules are read computed (the widths are measured in the app) and the
// strip's bottom is given.
describe('T-I-23.3.34 the notice fits its window and clears the control strip', () => {
  const discarded = { state: 'warning' as const, lead: 'draft.txt was closed on Made-up Studio', what: 'Its unsaved edits here were discarded.', text: 'x', holdMs: 6_000, keepWhat: true }
  const hostTop = (): number => parseFloat((document.querySelector('[data-testid="transient-notice-host"]') as HTMLElement).style.top)
  let strip: HTMLElement | null = null
  const showStrip = (bottom: number): void => {
    strip = document.createElement('div')
    strip.setAttribute('data-control-strip', '')
    strip.getBoundingClientRect = () => ({ top: 0, bottom, left: 0, right: 800, width: 800, height: bottom, x: 0, y: 0, toJSON: () => ({}) })
    document.body.appendChild(strip)
  }
  afterEach(() => { strip?.remove(); strip = null; act(() => { useControlStore.setState({ views: {} }) }) })

  it('T-I-23.3.34 with no control strip the pill keeps its place under the title strip; with the strip it sits 12 px below the strip, and moves when the strip comes or goes', () => {
    act(() => { showTransientNotice(discarded) })
    const underTitle = hostTop()
    expect(underTitle, 'the title strip (macOS 36 px, else 28 px) plus 12').toBe(IS_MAC ? 48 : 40)

    act(() => { useTransientNoticeStore.setState({ notice: null }) })
    showStrip(44)
    act(() => { showTransientNotice(discarded) })
    expect(hostTop(), 'the strip\'s bottom plus 12').toBe(56)

    // The strip goes with control while the note holds: the note goes back under the title strip.
    strip!.remove()
    act(() => { useControlStore.getState().set('/made-up', { inControl: true, holderName: null, lost: false }) })
    expect(hostTop()).toBe(underTitle)
    // And a strip that comes while it holds moves it down.
    showStrip(44)
    act(() => { useControlStore.getState().set('/made-up', { inControl: false, holderName: 'Made-up Studio', lost: true }) })
    expect(hostTop()).toBe(56)
  })

  it('T-I-23.3.34 a strip that ends above the title strip never pulls the pill closer than the title strip allows', () => {
    showStrip(10)
    act(() => { showTransientNotice(discarded) })
    expect(hostTop()).toBeGreaterThanOrEqual(40)
  })

  it('T-I-23.3.34 the pill is at most its window less 24 px a side; the lead and the rest end in "…" rather than overflow; the icon never gives way; a notice that keeps what was lost cuts only its lead, and a file name in the lead first', () => {
    const style = document.createElement('style')
    style.textContent = readFileSync('src/renderer/ui/transientNotice.css', 'utf8')
    document.head.appendChild(style)
    try {
      act(() => { showTransientNotice({ state: 'error', lead: 'Couldn\'t save', what: 'a made-up reason', text: 'x' }) })
      const host = document.querySelector('[data-testid="transient-notice-host"]') as HTMLElement
      const computed = getComputedStyle(host)
      expect([computed.left, computed.right, computed.paddingLeft, computed.paddingRight, computed.transform || 'none']).toStrictEqual(['0px', '0px', '24px', '24px', 'none'])
      expect(computed.justifyContent).toBe('center')
      const element = pill()!
      expect(getComputedStyle(element).maxWidth).toBe('100%')
      expect(getComputedStyle(element).minWidth).toBe('0px')
      for (const part of [element.querySelector('.tn-lead')!, element.querySelector('.tn-what')!]) {
        const css = getComputedStyle(part)
        expect([css.minWidth, css.overflow, css.textOverflow, css.flexShrink]).toStrictEqual(['0px', 'hidden', 'ellipsis', '1'])
      }
      expect(getComputedStyle(element.querySelector('.tn-icon')!).flexShrink).toBe('0')
      expect(getComputedStyle(element.querySelector('.tn-sep')!).flexShrink).toBe('0')
      expect(element.hasAttribute('data-keep-what')).toBe(false)

      act(() => { showTransientNotice(discarded) })
      expect(pill()!.hasAttribute('data-keep-what')).toBe(true)
      expect(getComputedStyle(pill()!.querySelector('.tn-lead')!).flexShrink).toBe('1')
      expect(getComputedStyle(pill()!.querySelector('.tn-what')!).flexShrink, 'what was lost stays whole').toBe('0')

      // A file name in the lead gives way first, cut at its end; the words after it only once it is spent.
      act(() => { showTransientNotice({ ...discarded, leadName: 'draft.txt' }) })
      const lead = pill()!.querySelector('.tn-lead')!
      expect(lead.textContent).toBe('draft.txt was closed on Made-up Studio')
      expect(getComputedStyle(lead).display).toBe('flex')
      const name = lead.querySelector('[data-testid="transient-notice-name"]')!
      expect(name.textContent).toBe('draft.txt')
      const nameCss = getComputedStyle(name)
      expect([nameCss.minWidth, nameCss.overflow, nameCss.textOverflow, nameCss.flexShrink], 'spent, the name still shows "…"').toStrictEqual(['1em', 'hidden', 'ellipsis', '1'])
      const rest = lead.querySelector('.tn-lead-rest')!
      expect(rest.textContent).toBe(' was closed on Made-up Studio')
      const restCss = getComputedStyle(rest)
      expect([restCss.flexShrink, restCss.textOverflow, restCss.whiteSpace]).toStrictEqual(['0', 'ellipsis', 'pre'])
      expect(restCss.maxWidth, 'after a spent name, the rest takes what is left').toBe('calc(100% - 1em)')
      // A name the lead doesn't hold: the lead as one text.
      act(() => { showTransientNotice({ ...discarded, leadName: 'other.txt' }) })
      expect(pill()!.querySelector('.tn-lead')!.hasAttribute('data-split')).toBe(false)
      expect(pill()!.querySelector('[data-testid="transient-notice-name"]')).toBeNull()
    } finally {
      style.remove()
    }
  })
})

// T-I-23.3.35 (Always-On Server Fixes C-22, DGAP-021, Matt's ruling A, 2026-12-12): a notice that
// keeps what was lost measures its lead's room (the window less the rest of the pill, the "·"
// counted). Giving way, its file name keeps 2 em so a letter and its "…" show; with room for that
// but not the words after it too, the name alone; under 2 em the lead is a lone "…" and the "·"
// goes; with no room even for that, the icon and what was lost alone. Never a clipped letter with
// no "…", never wrapped; other notices are untouched. jsdom has no layout, so a small stand-in
// lays the pill out from its parts' widths (measured in the app at UI zoom 1.2, 12 px type).
describe('T-I-23.3.35 a notice that keeps what was lost never shows a clipped letter for its lead', () => {
  const NAME = 'a-rather-long-made-up-file-name-for-the-discarded-note-check.txt'
  const single = { state: 'warning' as const, lead: `${NAME} was closed on Made-up Studio`, leadName: NAME, what: 'Its unsaved edits here were discarded.', text: `${NAME} was closed on Made-up Studio. Its unsaved edits here were discarded.`, holdMs: 6_000, keepWhat: true }
  const plural = { state: 'warning' as const, lead: '2 files were closed on Made-up Studio', what: 'Their unsaved edits here were discarded.', text: 'x', holdMs: 6_000, keepWhat: true }
  // Widths in CSS px, as measured: the pill's padding and border 24, icon 13, "·" 3.6, gaps 8.
  const PARTS = { chrome: 24, icon: 13, sep: 3.6, gap: 8, ellipsis: 9.7, name: 386, rest: 178, pluralLead: 217, what: 217, pluralWhat: 233 }
  let hostWidth = 800
  const observers: Array<() => void> = []
  let style: HTMLStyleElement
  const restore: Array<() => void> = []

  /** The lead's natural width and what's width for the notice showing. */
  const widths = (pill: Element): { natural: number; what: number } => pill.querySelector('[data-testid="transient-notice-name"]') || pill.getAttribute('aria-label') === single.text
    ? { natural: PARTS.name + PARTS.rest, what: PARTS.what }
    : { natural: PARTS.pluralLead, what: PARTS.pluralWhat }
  /** The stand-in layout: the pill is its parts, the lead what is left (at most its natural width). */
  const layout = (element: Element): number => {
    const pill = element.closest('.tn-pill')
    if (!pill) return 0
    const { natural, what } = widths(pill)
    const sep = pill.querySelector('.tn-sep') ? PARTS.sep : 0
    const lead = pill.querySelector('.tn-lead') as HTMLElement
    const leadShown = getComputedStyle(lead).display !== 'none'
    const parts = 1 + (leadShown ? 1 : 0) + (sep ? 1 : 0) + 1
    const link = pill.querySelector('.tn-link') ? 80 + 5 + 2 * PARTS.gap : 0
    const fixed = link + PARTS.chrome + PARTS.icon + what + sep + (parts - 1) * PARTS.gap
    const room = hostWidth - 48 - fixed
    const leadWidth = !leadShown ? 0 : lead.hasAttribute('data-cut') ? Math.max(0, Math.min(PARTS.ellipsis, room)) : Math.max(0, Math.min(natural, room))
    if (element.classList.contains('tn-lead')) return leadWidth
    if (element.classList.contains('tn-sep')) return sep
    if (element.classList.contains('tn-pill')) return fixed + leadWidth
    return 0
  }

  beforeEach(() => {
    hostWidth = 800
    observers.length = 0
    style = document.createElement('style')
    style.textContent = readFileSync('src/renderer/ui/transientNotice.css', 'utf8')
    document.head.appendChild(style)
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const width = layout(this)
      return { top: 0, bottom: 31, left: 0, right: width, width, height: 31, x: 0, y: 0, toJSON: () => ({}) }
    })
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      const shown = getComputedStyle(this).display !== 'none'
      return (shown ? [this.getBoundingClientRect()] : []) as unknown as DOMRectList
    })
    const client = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!
    Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get(this: Element) { return this.classList.contains('tn-host') ? hostWidth : 0 } })
    const scroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth')!
    Object.defineProperty(Element.prototype, 'scrollWidth', {
      configurable: true,
      get(this: Element) {
        if (this.classList.contains('tn-lead-name')) return PARTS.name
        if (this.classList.contains('tn-lead-rest')) return PARTS.rest
        if (this.classList.contains('tn-lead')) return PARTS.pluralLead
        return 0
      },
    })
    // jsdom doesn't resolve the stylesheet's `gap` to a length: give the pill's.
    const computed = window.getComputedStyle.bind(window)
    const gap = vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const css = computed(element, pseudo)
      if (!element.classList.contains('tn-pill')) return css
      return new Proxy(css, { get: (target, key) => (key === 'columnGap' ? `${PARTS.gap}px` : Reflect.get(target, key)) })
    })
    const Observer = class { constructor(private readonly callback: () => void) { observers.push(() => this.callback()) } observe(): void {} disconnect(): void {} }
    const hadObserver = 'ResizeObserver' in globalThis
    ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = Observer
    restore.push(() => {
      rect.mockRestore(); rects.mockRestore(); gap.mockRestore()
      Object.defineProperty(Element.prototype, 'clientWidth', client)
      Object.defineProperty(Element.prototype, 'scrollWidth', scroll)
      if (!hadObserver) delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver
    })
  })
  afterEach(() => { while (restore.length) restore.pop()!(); style.remove() })

  /** The window is narrowed (or widened) to `width` CSS px while the note shows. */
  const resize = (width: number): void => { hostWidth = width; act(() => { for (const observer of observers) observer() }) }
  const fitOf = (): string | null => pill()!.getAttribute('data-lead-fit')
  const lead = (): HTMLElement => pill()!.querySelector('.tn-lead') as HTMLElement

  it('T-I-24.1.28 a narrow linked notice gives up the lead before its Settings button', () => {
    const target = { screen: 'global', section: 'advanced', anchor: 'optimization-capture-folder' } as const
    const open = vi.spyOn(useUIStore.getState(), 'openSettings').mockImplementation(() => {})
    try {
      act(() => { showTransientNotice({ ...plural, link: { label: 'Open settings', target } }) })
      expect(fitOf()).toBeNull()
      resize(460)
      expect(fitOf()).toBe('cut')
      const button = pill()!.querySelector('button')!
      expect(getComputedStyle(button).flexShrink).toBe('0')
      expect(pill()!.getBoundingClientRect().width).toBeLessThanOrEqual(460 - 48)
      act(() => { button.click() })
      expect(open).toHaveBeenCalledExactlyOnceWith(target)
      expect(pill()).toBeNull()
    } finally {
      open.mockRestore()
    }
  })

  it('T-I-23.3.35 the fit for a room: whole when the lead fits; narrow at 4 em and up; a split lead between 2 and 4 em is its name alone; under 2 em a lone "…", or nothing once even that has no room', () => {
    expect(leadFit(500, 400, 12, true, 11.6)).toBe('whole')
    expect(leadFit(20, 20, 12, true, 11.6), 'a lead that fits is whole, however small').toBe('whole')
    expect(leadFit(470, 564, 12, true, 11.6)).toBe('narrow')
    expect(leadFit(48, 564, 12, true, 11.6)).toBe('narrow')
    expect(leadFit(47.9, 564, 12, true, 11.6)).toBe('tight')
    expect(leadFit(24, 564, 12, true, 11.6)).toBe('tight')
    expect(leadFit(30, 217, 12, false, 11.6), 'a lead with no file name in it has nothing to show alone').toBe('narrow')
    expect(leadFit(23.9, 564, 12, true, 11.6)).toBe('cut')
    expect(leadFit(0.4, 564, 12, true, 0)).toBe('gone')
    expect(leadFit(0.4, 564, 12, true, 11.6), 'the "·" and its gap give back 11.6 px: room for the "…"').toBe('cut')
    expect(leadFit(-0.7, 217, 12, false, 11.6), 'not even 1 em with the "·" gone').toBe('gone')
  })

  it('T-I-23.3.35 at 800 and 400 px the file name gives way first, keeping 2 em so a letter and its "…" show, then the words after it; the icon, "·" and what was lost stay whole', () => {
    act(() => { showTransientNotice(single) })
    expect(fitOf()).toBe('narrow')
    const name = pill()!.querySelector('[data-testid="transient-notice-name"]')!
    expect([getComputedStyle(name).minWidth, getComputedStyle(name).textOverflow]).toStrictEqual(['2em', 'ellipsis'])
    const rest = pill()!.querySelector('.tn-lead-rest')!
    expect([getComputedStyle(rest).maxWidth, getComputedStyle(rest).display], 'the words after it take what is left after 2 em').toStrictEqual(['calc(100% - 2em)', 'inline'])
    expect(pill()!.querySelector('.tn-sep')).not.toBeNull()
    expect(getComputedStyle(pill()!.querySelector('.tn-what')!).flexShrink).toBe('0')
    resize(400)
    expect(fitOf(), 'about 70 px for the lead: "z…" and "was clo…"').toBe('narrow')
    expect(lead().textContent).toBe(single.lead)
  })

  it('T-I-23.3.35 at 333 px (a 400 px dock window at UI zoom 1.2) the lead is a lone "…" in place of the name and the "·"; the icon and what was lost stay whole, the accessible name names the file; one line', () => {
    hostWidth = 333
    act(() => { showTransientNotice(single) })
    expect(fitOf()).toBe('cut')
    expect(lead().hasAttribute('data-cut')).toBe(true)
    expect(lead().textContent, 'no letter of the name').toBe('')
    expect(pill()!.querySelector('[data-testid="transient-notice-name"]')).toBeNull()
    expect(pill()!.querySelector('.tn-sep'), 'the "·" goes with the lead').toBeNull()
    expect(style.textContent).toMatch(/\.tn-lead\[data-cut\]::before\s*\{\s*content:\s*"…";\s*\}/)
    expect(lead().getBoundingClientRect().width, 'room for the whole "…"').toBeCloseTo(PARTS.ellipsis)
    expect(pill()!.querySelector('[data-testid="transient-notice-what"]')!.textContent).toBe('Its unsaved edits here were discarded.')
    expect(pill()!.getAttribute('aria-label')).toBe(single.text)
    expect(getComputedStyle(pill()!).whiteSpace, 'never wraps').toBe('nowrap')
    expect(pill()!.querySelector('.tn-icon')).not.toBeNull()
  })

  it('T-I-23.3.35 between 2 and 4 em the name shows alone (no clipped words after it); the fit follows the window both ways without flipping', () => {
    hostWidth = 370
    act(() => { showTransientNotice(single) })
    expect(fitOf()).toBe('tight')
    expect(getComputedStyle(pill()!.querySelector('.tn-lead-rest')!).display).toBe('none')
    expect(getComputedStyle(pill()!.querySelector('[data-testid="transient-notice-name"]')!).minWidth).toBe('2em')
    resize(333)
    expect(fitOf()).toBe('cut')
    resize(333)
    expect(fitOf(), 'measured again at the same width: the same fit').toBe('cut')
    resize(800)
    expect(fitOf(), 'widened, the name comes back').toBe('narrow')
    expect(lead().textContent).toBe(single.lead)
    expect(pill()!.querySelector('.tn-sep')).not.toBeNull()
    resize(1600)
    expect(fitOf(), 'with room for all of it, nothing is cut').toBeNull()
  })

  it('T-I-23.3.35 several files at 333 px: no room even for the "…" once the "·" goes, so the icon and what was lost show alone', () => {
    hostWidth = 333
    act(() => { showTransientNotice(plural) })
    expect(fitOf()).toBe('gone')
    expect(getComputedStyle(lead()).display).toBe('none')
    expect(pill()!.querySelector('.tn-sep')).toBeNull()
    expect(pill()!.querySelector('[data-testid="transient-notice-what"]')!.textContent).toBe('Their unsaved edits here were discarded.')
    resize(360)
    expect(fitOf(), 'a little wider: the lone "…"').toBe('cut')
    resize(400)
    expect(fitOf()).toBe('narrow')
    expect(lead().textContent).toBe(plural.lead)
  })

  it('T-I-23.3.35 a short name and other notices keep their look: no fit is set, the "·" shows, the 1 em rules stand', () => {
    // The stand-in gives a split lead the long name's width, which fits a 1600 px window.
    hostWidth = 1600
    act(() => { showTransientNotice({ ...single, lead: 'draft.txt was closed on Made-up Studio', leadName: 'draft.txt', text: 'x' }) })
    expect(fitOf()).toBeNull()
    expect(getComputedStyle(pill()!.querySelector('[data-testid="transient-notice-name"]')!).minWidth).toBe('1em')
    hostWidth = 333
    act(() => { showTransientNotice({ state: 'error', lead: 'Couldn\'t save a made-up file', what: 'a made-up reason', text: 'x' }) })
    expect(fitOf(), 'a notice that doesn\'t keep what it says is never measured').toBeNull()
    expect(lead().textContent).toBe('Couldn\'t save a made-up file')
    expect(pill()!.querySelector('.tn-sep')).not.toBeNull()
    resize(300)
    expect(fitOf()).toBeNull()
  })
})

describe('paused flag notice', () => {
  const lead = "Couldn't flag this moment"
  const what = "The journal folder isn't available."
  const text = lead + '. ' + what
  const label = 'Open settings'

  const target = { screen: 'global', section: 'advanced', anchor: 'optimization-capture-folder' } as const
  function show() {
    act(() => { showTransientNotice({ state: 'warning', lead, what, text, link: { label, target } }) })
  }

  it('T-U-24.1.57 holds for six seconds and resumes only after hover and focus both leave', () => {
    show()
    advance(5000)
    expect(pill()?.dataset.phase).toBe('hold')
    const body = pill()!
    const button = body.querySelector('button')!
    act(() => {
      body.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      button.focus()
    })
    advance(6200)
    expect(pill()?.dataset.phase).toBe('hold')
    act(() => { body.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    advance(6200)
    expect(pill()?.dataset.phase).toBe('hold')
    act(() => { button.blur() })
    advance(5999)
    expect(pill()?.dataset.phase).toBe('hold')
    advance(1)
    expect(pill()?.dataset.phase).toBe('out')
    advance(200)
    expect(pill()).toBeNull()
  })

  it('T-I-24.1.28 exposes an interactive pill with a named button that opens its Settings place and clears it on activation', () => {
    const openSettings = vi.fn()
    const before = useUIStore.getState().openSettings
    useUIStore.setState({ openSettings })
    show()
    const body = pill()!
    const button = body.querySelector('button')!
    expect(body.style.pointerEvents).toBe('auto')
    expect(body.parentElement?.style.pointerEvents).toBe('none')
    expect(body.querySelector('.tn-divider')?.getAttribute('aria-hidden')).toBe('true')
    expect(body.getAttribute('aria-label')).toBe(text + ' ' + label)
    expect(useTransientNoticeStore.getState().notice?.text).toBe(text)
    expect(button.tabIndex).toBe(0)
    expect(document.activeElement).not.toBe(button)
    act(() => { button.click() })
    expect(openSettings).toHaveBeenCalledExactlyOnceWith(target)
    expect(pill()).toBeNull()
    useUIStore.setState({ openSettings: before })
  })
})


test('T-I-24.1.24 uses a distinct check only for success notices that ask for it', () => {
  const glyph = () => pill()?.querySelector('.tn-icon svg')?.innerHTML
  act(() => { showTransientNotice(copiedNotice(envelope('Synthetic copy'))) })
  const clipboard = glyph()
  expect(clipboard).toBeTruthy()
  act(() => { showTransientNotice({ state: 'success', icon: 'check', lead: 'Flag saved', text: 'Flag saved' }) })
  const check = glyph()
  expect(check).toBeTruthy()
  expect(check).not.toBe(clipboard)
  act(() => { showTransientNotice({ state: 'warning', lead: 'Synthetic warning', text: 'Synthetic warning' }) })
  const warning = glyph()
  expect(warning).toBeTruthy()
  expect(warning).not.toBe(check)
  act(() => { showTransientNotice({ state: 'warning', icon: 'check', lead: 'Synthetic warning', text: 'Synthetic warning' }) })
  expect(glyph()).toBe(warning)
})

describe('the notice above an open modal dialog (Sections Build Spec C-02 over C-03)', () => {
  it('T-I-013 the host is shown as a manual popover in the top layer, and hidden when the notice goes', () => {
    // jsdom has no popover API: stand in for Chromium's, which puts the element in the top layer.
    const open = new Set<Element>()
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>
    const saved = { show: proto.showPopover, hide: proto.hidePopover }
    proto.showPopover = function (this: HTMLElement) { open.add(this) }
    proto.hidePopover = function (this: HTMLElement) { open.delete(this) }
    const matches = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':popover-open' ? open.has(this) : false
    })
    try {
      act(() => { showTransientNotice({ state: 'warning', lead: 'Blocked', text: 'Blocked' }) })
      const hostEl = document.querySelector<HTMLElement>('[data-testid="transient-notice-host"]')!
      expect(hostEl.getAttribute('popover')).toBe('manual')
      expect(open.has(hostEl)).toBe(true)
      act(() => { useTransientNoticeStore.setState({ notice: null }) })
      expect(open.size).toBe(0)
    } finally {
      matches.mockRestore()
      proto.showPopover = saved.show
      proto.hidePopover = saved.hide
    }
  })
})
