// Narrow Panels, Board: details and settings fill a narrow panel (Build Spec REQ-003, REQ-004).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import KanbanPanel from './KanbanPanel'
import { card, detail, payload } from '../kanban/fixtures.test-support'
import { useBoardStore } from '../kanban/boardStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { installInnerWidth } from '../shared/innerWidth.test-support'

const app = vi.hoisted(() => ({ updatePanelTitle: vi.fn(), createKanban: vi.fn(), workspaces: [] }))
vi.mock('../stores/appStore', () => ({ useAppStore: Object.assign((selector: (state: typeof app) => unknown) => selector(app), { getState: () => app, setState: vi.fn() }) }))
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ revealInterrupt: vi.fn() }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.scrollIntoView ??= () => {}
let host: HTMLDivElement, root: Root, inner: ReturnType<typeof installInnerWidth>

beforeEach(async () => {
  inner = installInnerWidth()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const state = payload([card(), card({ id: 'second', title: 'Second' })])
  useBoardStore.setState({ workspaces: { ws: state } })
  window.electronAPI = {
    boardState: vi.fn().mockResolvedValue(state), onBoardState: vi.fn(() => () => {}),
    boardDetail: vi.fn(({ card: id }: { card: string }) => Promise.resolve(detail({ id }))), boardOp: vi.fn().mockResolvedValue({ ok: true }),
  } as never
  inner.set(358)
  // The window's title bar, with the folded controls' button, beside the panel as DockTabStack draws them.
  await act(async () => { root.render(<div><div className="dock-tab-bar"><button data-title-overflow /></div><KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" /></div>); await Promise.resolve() })
})
afterEach(() => { act(() => root.unmount()); host.remove(); inner.restore(); useInterruptStore.setState({ pending: [], resolvedIds: [] }) })

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const panel = () => $('[data-panel-key-scope]')
const content = () => $('[data-board-scroll]')
const pane = () => $('[aria-label="Card details"]')
const sheet = () => $('[data-settings-sheet]')
const gear = () => $('[aria-label="Board settings"]')
const face = (id = 'card-hidden-id') => $(`[data-board-scroll] [data-card-id="${id}"]`)
const click = (element: Element) => act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve() })
const key = (target: Element, name: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}
const fills = (element: HTMLElement) => element.classList.contains('inset-0')
const commentField = () => pane().querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => { Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) })
}

test('T-U-101 card details and settings fill a narrow board and make it inert; a wide board stays beside them', async () => {
  expect(content().hasAttribute('inert')).toBe(false)
  await click(face())
  expect(fills(pane())).toBe(true); expect(content().hasAttribute('inert')).toBe(true)
  await click(gear())
  expect(fills(sheet())).toBe(true); expect(sheet().style.width).toBe(''); expect(content().hasAttribute('inert')).toBe(true)
  inner.set(612)
  expect(fills(sheet())).toBe(false); expect(sheet().style.width).toBe('330px'); expect(content().hasAttribute('inert')).toBe(false)
  await click(face())
  expect(fills(pane())).toBe(false); expect(pane().style.width).toBe('340px'); expect(content().hasAttribute('inert')).toBe(false)
})
test.each(['Close', 'Escape'])('T-U-103 %s closes filling card details, keeps the selection and focuses the panel', async way => {
  await click(face())
  if (way === 'Close') await click($('[aria-label="Close card details"]'))
  else key(pane(), 'Escape')
  expect(pane()).toBeNull(); expect(content().hasAttribute('inert')).toBe(false)
  expect(face().dataset.selected).toBe('true'); expect(document.activeElement).toBe(panel())
  key(panel(), 'Escape')
  expect(face().dataset.selected).not.toBe('true')
})
test('T-U-103 Escape in the title being edited only cancels the edit', async () => {
  await click(face())
  const title = pane().querySelector<HTMLInputElement>('input')!
  title.focus(); title.value = 'Draft'
  key(title, 'Escape')
  expect(pane()).not.toBeNull(); expect(title.value).toBe('Read X')
})
test.each(['Close', 'Escape'])('T-U-103 %s closes filling settings and focuses the panel', async way => {
  await click(gear())
  if (way === 'Close') await click($('[aria-label="Close board settings"]'))
  else key(document.activeElement!, 'Escape')
  expect(sheet()).toBeNull(); expect(content().hasAttribute('inert')).toBe(false); expect(document.activeElement).toBe(panel())
})
test('T-U-104 only one pane is open at a time, and the gear swaps and closes', async () => {
  await click(face()); await click(gear())
  expect(pane()).toBeNull(); expect(sheet()).not.toBeNull()
  await click(face())
  expect(sheet()).toBeNull(); expect(fills(pane())).toBe(true)
  await click(gear()); await click(gear())
  expect(sheet()).toBeNull(); expect(content().hasAttribute('inert')).toBe(false)
})
test('T-U-103 Escape with focus on the gear closes settings and focuses the panel', async () => {
  gear().focus(); await click(gear())
  key(gear(), 'Escape')
  expect(sheet()).toBeNull(); expect(document.activeElement).toBe(panel())
})
test('T-U-105 settings opened from the folded controls take focus on Close, so Escape works', async () => {
  $('[data-title-overflow]').focus(); await click(gear())
  expect(document.activeElement).toBe($('[aria-label="Close board settings"]'))
  face().focus(); inner.set(800); face().focus(); inner.set(358)
  expect(document.activeElement).toBe($('[aria-label="Close board settings"]'))
})
test('T-U-105 becoming narrow takes no focus when nothing was focused', async () => {
  inner.set(800); await click(face()); (document.activeElement as HTMLElement | null)?.blur()
  inner.set(358)
  expect(document.activeElement).toBe(document.body)
})
test('T-U-109 a search result closes filling settings and shows the card', async () => {
  await click(gear()); key(gear(), 'f', { metaKey: true })
  type($<HTMLInputElement>('input[aria-label="Search cards"]'), 'Second')
  key($('input[aria-label="Search cards"]'), 'Enter')
  expect(sheet()).toBeNull(); expect(face('second').dataset.selected).toBe('true')
})
test('T-U-105 focus in covered content moves into the pane; focus on a title control stays', async () => {
  face().focus()
  await click(face())
  expect(document.activeElement).toBe(pane())
  gear().focus(); await click(gear())
  expect(document.activeElement).toBe(gear())
  await click(gear())
  inner.set(800); await click(face()); face().focus()
  expect(document.activeElement).toBe(face())
  inner.set(358)
  expect(document.activeElement).toBe(pane())
})
test('T-U-106 unsaved text survives crossing the width both ways, in the same field, without saving', async () => {
  await click(face())
  const comment = commentField(), title = pane().querySelector<HTMLInputElement>('input')!
  type(comment, 'Unsaved comment'); title.value = 'Unsaved title'
  for (const width of [800, 358, 800]) {
    inner.set(width)
    expect(commentField()).toBe(comment); expect(comment.value).toBe('Unsaved comment')
    expect(pane().querySelector('input')).toBe(title); expect(title.value).toBe('Unsaved title')
  }
  await click(gear())
  const name = $<HTMLInputElement>('[aria-label="Board name"]'); name.value = 'Unsaved name'
  inner.set(358)
  expect($('[aria-label="Board name"]')).toBe(name); expect(name.value).toBe('Unsaved name')
  expect(window.electronAPI.boardOp).not.toHaveBeenCalled()
})
test('T-U-106 an unsaved body edit survives crossing the width', async () => {
  await click(face())
  const body = pane().querySelector<HTMLElement>('[aria-label="Body"]') ?? pane()
  await act(async () => { body.querySelector<HTMLElement>('.cursor-text, [role="button"], p')?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  const area = pane().querySelector('textarea')!
  act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Unsaved body'); area.dispatchEvent(new Event('input', { bubbles: true })) })
  area.focus()
  inner.set(800); inner.set(358)
  expect(pane().querySelector('textarea')).toBe(area); expect(area.value).toBe('Unsaved body'); expect(document.activeElement).toBe(area)
})
test('T-U-107 keys that would change the covered board do nothing and are left to the pane', async () => {
  await click(face())
  for (const name of ['ArrowDown', 'ArrowRight', 'Enter']) {
    const event = key(pane(), name)
    expect(event.defaultPrevented, name).toBe(false); expect(face().dataset.selected, name).toBe('true'); expect(pane(), name).not.toBeNull()
  }
  key(pane(), 'f', { metaKey: true })
  expect($('input[aria-label="Search cards"]')).not.toBeNull()
  key(pane(), 'Escape')
  expect(key(commentField(), '0').defaultPrevented).toBe(false)
  expect(pane()).not.toBeNull()
  key(pane(), '0')
  expect(pane()).toBeNull()
  await click(gear()); key(sheet(), 'ArrowDown')
  expect(sheet()).not.toBeNull()
  key(sheet(), '0')
  expect(sheet()).toBeNull()
})
test('T-U-108 a dragged width is kept but not used while filling; a wide board keeps 272 px', async () => {
  inner.set(1008); await click(face())
  const handle = pane().querySelector('.cursor-col-resize')!
  const mouse = (kind: string, target: EventTarget, x: number) => act(() => { target.dispatchEvent(new MouseEvent(kind, { bubbles: true, clientX: x, button: 0 })) })
  mouse('mousedown', handle, 500); mouse('mousemove', document, 340); mouse('mouseup', document, 340)
  expect(pane().style.width).toBe('500px')
  inner.set(358)
  expect(pane().style.width).toBe(''); expect(pane().querySelector('.cursor-col-resize')).toBeNull()
  inner.set(700)
  expect(pane().style.width).toBe('428px')
  inner.set(1008)
  expect(pane().style.width).toBe('500px')
})
test('REQ-005 narrow columns are a fixed width, wide ones are not', async () => {
  const column = () => $('[data-board-columns] > section')
  expect(column().className).toContain('w-[264px]')
  inner.set(612)
  expect(column().className).toContain('min-w-[150px]')
})
