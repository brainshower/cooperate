// @vitest-environment jsdom
// Test Plan: map-panel §4.3.3, map-panel §4.3.6
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import PendingStrip, { handoffDirection } from './PendingStrip'
import type { HandoffBatch } from '../../shared/handoff'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const panelKey = vi.fn()
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const verbs = ['commented', 'moved', 'added', 'edited', 'archived', 'linked'] as const
const batch = (count = 7): HandoffBatch => ({ id: 'batch', cursor: 'cursor', actor: 'pi', count, items: Array.from({ length: count }, (_, i) => ({ id: `node-${i}`, title: `A long title for node ${i}`, verb: verbs[i % 6] })) })
const release = vi.fn(), seen = vi.fn(), review = vi.fn()
function render(outgoing?: HandoffBatch, incoming?: HandoffBatch) { act(() => root.render(<section tabIndex={-1} onKeyDown={panelKey}><PendingStrip outgoing={outgoing} incoming={incoming} actorName={id => id} onRelease={release} onSeen={seen} onReview={review} /></section>)) }
function click(label: string) { act(() => ([...host.querySelectorAll('button')].find(button => button.textContent === label) ?? host.querySelector(`[aria-label="${label}"]`))!.dispatchEvent(new MouseEvent('click', { bubbles: true }))) }
function key(key: string, options: KeyboardEventInit = {}) { act(() => (host.querySelector('input') ?? host.querySelector('section')!).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...options }))) }
test('T-U-5B.3.15 omits an empty strip', () => { render(); expect(host.querySelector('[data-pending-strip]')).toBeNull(); render(batch(0)); expect(host.querySelector('[data-pending-strip]')).toBeNull() })
test('dismisses only the outgoing batch and keeps the note available after a failure', async () => {
  const dismiss = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const send = vi.fn()
  act(() => root.render(<PendingStrip outgoing={batch()} incoming={batch()} actorName={id => id} onRelease={send} onSeen={seen} onReview={review} onDismiss={dismiss} />))
  expect(host.querySelector('[data-pending-strip="incoming"]')?.textContent).not.toContain('Dismiss')
  click('Release')
  const input = host.querySelector('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Keep this until dismissal succeeds')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => click('Dismiss'))
  expect(dismiss).toHaveBeenCalledExactlyOnceWith('cursor')
  expect(host.querySelector('input')?.value).toBe('Keep this until dismissal succeeds')
  await act(async () => click('Dismiss'))
  expect(host.querySelector('input')).toBeNull()
  expect(send).not.toHaveBeenCalled()
})
for (const direction of ['outgoing', 'incoming'] as const) describe(direction, () => {
  const show = (value: HandoffBatch) => render(direction === 'outgoing' ? value : undefined, direction === 'incoming' ? value : undefined)
  it('T-U-5B.3.16 T-U-5B.3.17 T-U-5B.3.18 T-U-5B.3.19 lists every change newest first in a bounded scroll region', () => {
    show(batch()); expect(host.querySelectorAll('[data-pending-summary]')).toHaveLength(1); expect(host.querySelector('[data-pending-breakdown]')).toBeNull(); expect(host.textContent).toContain('7 changes'); expect(host.textContent).toContain('Review')
    if (direction === 'outgoing') expect(host.textContent).toContain('Release')
    click(`Expand ${direction} changes`); expect(host.querySelectorAll('[data-pending-verb]')).toHaveLength(7)
    show(batch(200)); expect(host.querySelectorAll('[data-pending-change]')).toHaveLength(200); expect(host.textContent).not.toContain('…and'); expect(host.querySelector('[data-pending-change]')?.getAttribute('data-pending-change')).toBe('node-199'); expect(host.querySelector('[data-pending-breakdown]')?.className).toContain('overflow-y-auto'); review.mockClear(); act(() => host.querySelector<HTMLButtonElement>('[data-pending-change]')!.click()); expect(review).toHaveBeenCalledExactlyOnceWith('node-199')
  })
  it('T-U-5B.3.52 top edge resizes within one line and 60 percent, retaining height across collapse', () => {
    show(batch(200)); click(`Expand ${direction} changes`)
    const strip = host.querySelector<HTMLElement>('[data-pending-strip]')!
    const handle = () => host.querySelector('[data-pending-resize] > div')!
    function resize(y: number) {
      act(() => handle().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientY: 100 })))
      act(() => document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientY: y })))
      act(() => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
    }
    expect(strip.style.height).toBe('200px')
    resize(-1000); expect(strip.style.height).toBe('360px')
    click(`Collapse ${direction} changes`); click(`Expand ${direction} changes`); expect(strip.style.height).toBe('360px')
    resize(1000); expect(strip.style.height).toBe('44px')
  })
  it('T-U-5B.3.20 collapses each new batch in either direction', () => { show(batch()); click(`Expand ${direction} changes`); show({ ...batch(), id: 'next', cursor: 'next-cursor' }); expect(host.querySelector('[data-pending-breakdown]')).toBeNull() })
  it('Review walks distinct records and marks only the completed incoming batch seen', () => { review.mockClear(); seen.mockClear(); show(batch(2)); click('Review'); expect(review).toHaveBeenLastCalledWith('node-0'); expect(seen).not.toHaveBeenCalled(); click('Review'); expect(review).toHaveBeenLastCalledWith('node-1'); expect(seen).toHaveBeenCalledTimes(direction === 'incoming' ? 1 : 0) })
})
test('T-U-5B.3.36 T-U-5B.3.37 focuses an inline optional note without mounting a dialog', () => { release.mockClear(); render(batch()); click('Release'); const input = host.querySelector('input')!; expect(document.activeElement).toBe(input); expect(input.placeholder).toBe('Anything to add? (optional)'); expect(host.textContent).toContain('Send'); expect(document.querySelector('[role="dialog"]')).toBeNull(); key('Enter'); expect(release).toHaveBeenCalledWith(undefined); expect(host.querySelector('input')).toBeNull() })
test('sends the typed note and Esc cancels before the panel handles it', () => { release.mockClear(); render(batch()); click('Release'); const input = host.querySelector('input')!; act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Please review'); input.dispatchEvent(new Event('input', { bubbles: true })) }); key('Enter'); expect(release).toHaveBeenCalledWith('Please review'); release.mockClear(); click('Release'); panelKey.mockClear(); key('Escape'); expect(release).not.toHaveBeenCalled(); expect(panelKey).not.toHaveBeenCalled(); expect(host.querySelector('input')).toBeNull() })
test.each(['metaKey', 'ctrlKey'])('requires two %s Shift Enter presses', modifier => { release.mockClear(); render(batch()); key('Enter', { [modifier]: true, shiftKey: true }); expect(release).not.toHaveBeenCalled(); expect(host.querySelector('input')).not.toBeNull(); key('Enter', { [modifier]: true, shiftKey: true }); expect(release).toHaveBeenCalledTimes(1) })
test('Mark seen clears an incoming batch without reviewing its nodes', () => { seen.mockClear(); review.mockClear(); render(undefined, batch()); click('Mark seen'); expect(seen).toHaveBeenCalledExactlyOnceWith('cursor'); expect(review).not.toHaveBeenCalled() })

test('distinguishes directions, including both and structural section marks', () => {
  expect(handoffDirection(undefined, 'node-0')).toBeNull()
  expect(handoffDirection({ outgoing: batch(1) }, 'node-0')).toBe('outgoing')
  expect(handoffDirection({ incoming: batch(1) }, 'node-0')).toBe('incoming')
  expect(handoffDirection({ outgoing: batch(1), incoming: batch(1) }, 'node-0')).toBe('both')
  expect(handoffDirection({ outgoing: { ...batch(1), items: [], sectionMarks: { parent: ['children'] } } }, 'parent')).toBe('outgoing')
})
test('keeps outgoing verbs grey and incoming verbs accented without changing buttons', () => {
  render(batch(1), batch(1))
  click('Expand outgoing changes'); click('Expand incoming changes')
  for (const direction of ['outgoing', 'incoming']) {
    const strip = host.querySelector<HTMLElement>(`[data-pending-strip="${direction}"]`)!
    expect(strip.querySelector<HTMLElement>('[data-pending-verb] > span:nth-child(2)')!.style.color).toBe(direction === 'outgoing' ? 'var(--text-muted)' : 'var(--panel-kanban)')
  }
})

// Artifacts REQ-029.1–.3, .7 (T-U-060, Build Spec C-19): the reduced strip an
// artifact viewer shows, and proof that board and map strips are as they were.
describe('artifact mode', () => {
  const send = vi.fn()
  const SUMMARY = 'Changes since the agent last looked'
  function show(sending = false) { act(() => root.render(<section tabIndex={-1} onKeyDown={panelKey}><PendingStrip accent="var(--panel-artifact)" summary={SUMMARY} sending={sending} onRelease={send} /></section>)) }
  const buttons = () => [...host.querySelectorAll('button')]
  const type = (text: string) => act(() => { const input = host.querySelector('input')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
  beforeEach(() => { send.mockClear(); panelKey.mockClear() })

  it('T-U-060 shows the summary and one button: no count, hint, Review, caret or breakdown', () => {
    show()
    const strip = host.querySelector<HTMLElement>('[data-pending-strip="outgoing"]')!
    expect(host.querySelectorAll('[data-pending-strip]')).toHaveLength(1)
    const row = strip.querySelector('[data-pending-summary]')!
    expect(row.textContent).toBe(`${SUMMARY}Release`)
    expect([...row.children].map(child => child.tagName)).toStrictEqual(['SPAN', 'BUTTON'])
    expect(row.children[0].className).toBe('min-w-0 flex-1 truncate text-[11px] text-primary')
    expect(buttons().map(button => button.textContent)).toStrictEqual(['Release'])
    expect(strip.querySelector('svg')).toBeNull()
    expect(strip.querySelector('[aria-expanded]')).toBeNull()
    expect(strip.querySelector('[data-pending-breakdown]')).toBeNull()
    expect(strip.querySelector('[data-pending-resize]')).toBeNull()
    expect(strip.textContent).not.toMatch(/\d|Review|Mark seen|·/)
    expect(strip.style.height).toBe('')
  })

  it('T-U-060 is the shipped strip box, with its button in the artifact colour', () => {
    show()
    expect(host.querySelector('[data-pending-strip]')!.className).toBe('relative min-h-0 shrink-0 flex flex-col gap-[9px] border-t border-subtle bg-surface-1 px-[13px] py-[10px] text-[11px] text-secondary')
    const button = buttons()[0]
    expect(button.style.background).toBe('var(--panel-artifact)')
    expect(button.style.color).toBe('var(--text-on-accent)')
    expect(button.disabled).toBe(false)
  })

  it('T-U-060 Release opens the focused note field with its shortcut shown, and the button reads Send', () => {
    show(); click('Release')
    const input = host.querySelector('input')!
    expect(document.activeElement).toBe(input)
    expect(input.placeholder).toBe('Anything to add? (optional)')
    expect(host.querySelector('kbd')!.textContent).toBe('⌘⇧⏎')
    expect(buttons().map(button => button.textContent)).toStrictEqual(['Send'])
    expect(send).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    act(() => input.dispatchEvent(new FocusEvent('focusin', { bubbles: true })))
    expect(input.style.caretColor).toBe('var(--panel-artifact)')
  })

  it('T-U-060 Send hands over the typed note, trimmed, or nothing when the field is empty', () => {
    show(); click('Release'); type('  Ravi confirmed the review  '); click('Send')
    expect(send).toHaveBeenCalledExactlyOnceWith('Ravi confirmed the review')
    send.mockClear(); type('   '); key('Enter')
    expect(send).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('T-U-060 the strip and the note stay until the owner takes the strip away, so a failed send can be sent again', () => {
    show(); click('Release'); type('Keep this'); click('Send')
    expect(host.querySelector('input')!.value).toBe('Keep this')
    expect(buttons().map(button => button.textContent)).toStrictEqual(['Send'])
    click('Send')
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('Keep this')
  })

  it('T-U-060 Send is disabled while sending, and neither a click, Enter nor the shortcut sends again', () => {
    show(); click('Release'); type('note'); show(true)
    expect(buttons()[0].disabled).toBe(true)
    expect(host.querySelector('input')!.value).toBe('note')
    click('Send'); key('Enter'); key('Enter', { metaKey: true, shiftKey: true })
    expect(send).not.toHaveBeenCalled()
    show(false)
    expect(buttons()[0].disabled).toBe(false)
    click('Send')
    expect(send).toHaveBeenCalledExactlyOnceWith('note')
  })

  it('T-U-060 the note field sits in a key scope of its own, so Escape there is not taken as leaving the panel', () => {
    show(); click('Release')
    expect(host.querySelector('input')!.closest('[data-panel-key-scope]')).not.toBeNull()
    expect(host.querySelector('[data-pending-summary]')!.closest('[data-panel-key-scope]')).toBeNull()
  })

  it('T-U-060 Escape closes the note field without sending, before the panel handles it', () => {
    show(); click('Release'); type('never mind'); key('Escape')
    expect(host.querySelector('input')).toBeNull()
    expect(buttons().map(button => button.textContent)).toStrictEqual(['Release'])
    expect(send).not.toHaveBeenCalled()
    expect(panelKey).not.toHaveBeenCalled()
    click('Release')
    expect(host.querySelector('input')!.value).toBe('')
  })

  it.each(['metaKey', 'ctrlKey'])('T-U-060 %s Shift Enter releases, then sends', modifier => {
    show()
    key('Enter', { [modifier]: true, shiftKey: true })
    expect(send).not.toHaveBeenCalled()
    expect(host.querySelector('input')).not.toBeNull()
    key('Enter', { [modifier]: true, shiftKey: true })
    expect(send).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('T-U-060 a failed send\'s reason shows under the summary, with the note still there, and goes when the owner clears it', () => {
    const render = (error?: string) => act(() => root.render(<section><PendingStrip summary={SUMMARY} error={error} onRelease={send} /></section>))
    render()
    expect(host.querySelector('[data-pending-error]')).toBeNull()
    act(() => { buttons()[0].click() })
    const input = host.querySelector('input')!
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'keep me'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    render("Couldn't send your changes. Try again.")
    const error = host.querySelector('[data-pending-error]')!
    expect(error.textContent).toBe("Couldn't send your changes. Try again.")
    expect(error.getAttribute('role')).toBe('alert')
    expect(host.querySelector('input')!.value).toBe('keep me')
    expect(buttons()[0].textContent).toBe('Send')
    render()
    expect(host.querySelector('[data-pending-error]')).toBeNull()
  })

  it('T-U-060 an empty summary still shows the strip: the owner decides when there are changes', () => {
    act(() => root.render(<section><PendingStrip summary="" onRelease={send} /></section>))
    expect(host.querySelector('[data-pending-strip]')).not.toBeNull()
    expect(buttons()[0].style.background).toBe('var(--panel-kanban)')
  })
})

describe('board and map modes', () => {
  // The markup the board strip had before the artifact mode existed, to the byte.
  const BOARD = '<div data-pending-strip="outgoing" class="relative min-h-0 shrink-0 flex flex-col gap-[9px] border-t border-subtle bg-surface-1 px-[13px] py-[10px] text-[11px] text-secondary"><div data-pending-summary="true" class="flex min-w-0 shrink-0 items-center gap-2"><span class="flex w-[9px] shrink-0 justify-center"><button aria-label="Expand outgoing changes" aria-expanded="false"><svg aria-hidden="true" width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="var(--text-muted)" stroke-width="2" style="flex-shrink: 0; transform: rotate(0deg);"><path d="M6 4l4 4-4 4"></path></svg></button></span><span class="min-w-0 flex-1 truncate text-[11px] text-primary">7 changes since pi last looked<span class="text-[10px] text-muted"> · 2 replies, 1 moved, 1 added, 1 edits, 1 archived, 1 linked</span></span><button type="button" class="whitespace-nowrap rounded-[5px] py-[3px] text-[10.5px] leading-[1.35] disabled:opacity-50 border border-subtle px-[10px] text-muted " style="background: transparent;">Review</button><button type="button" class="whitespace-nowrap rounded-[5px] py-[3px] text-[10.5px] leading-[1.35] disabled:opacity-50 px-[11px] " style="background: var(--panel-kanban); color: var(--text-on-accent);">Release</button></div></div>'

  it('T-U-060 board and map modes unchanged: the board strip\'s markup is what it was', () => {
    render(batch())
    expect(host.querySelector('section')!.innerHTML).toBe(BOARD)
  })

  it('T-U-060 board and map modes unchanged: the map strip differs from the board\'s only in its accent', () => {
    act(() => root.render(<section tabIndex={-1}><PendingStrip accent="var(--panel-map)" outgoing={batch()} actorName={id => id} onRelease={release} onSeen={seen} onReview={review} /></section>))
    expect(host.querySelector('section')!.innerHTML).toBe(BOARD.replace('var(--panel-kanban)', 'var(--panel-map)'))
  })

  it('T-U-060 board and map modes unchanged: count, hint, Review and caret show, Send closes the note field at once and is never disabled', () => {
    release.mockClear(); render(batch())
    const strip = host.querySelector('[data-pending-strip="outgoing"]')!
    expect(strip.textContent).toContain('7 changes since pi last looked')
    expect(strip.querySelector('[aria-expanded="false"]')).not.toBeNull()
    click('Expand outgoing changes'); expect(strip.querySelectorAll('[data-pending-change]')).toHaveLength(7); click('Collapse outgoing changes')
    click('Release')
    const send = [...host.querySelectorAll('button')].find(button => button.textContent === 'Send')!
    expect(send.disabled).toBe(false)
    expect(send.hasAttribute('disabled')).toBe(false)
    click('Send')
    expect(release).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(host.querySelector('input')).toBeNull()
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toContain('Review')
  })
})
