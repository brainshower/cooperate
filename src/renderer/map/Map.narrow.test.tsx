// Narrow Panels, Map: details and settings fill a narrow panel (Build Spec REQ-003, REQ-004, REQ-007).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import MapView from './MapView'
import { mapActors, mapSnapshot, node } from './fixtures.test-support'
import { requestResourceRevealConfirmed } from '../shared/resourceReveal'
import { installInnerWidth } from '../shared/innerWidth.test-support'
import type { MapSnapshot } from '../../shared/maps'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.scrollIntoView ??= () => {}
let host: HTMLDivElement, root: Root, inner: ReturnType<typeof installInnerWidth>, data: MapSnapshot
const action = vi.fn()
const render = () => act(async () => root.render(<MapView workspaceId="ws" panelId="narrow-map" snapshot={data} actors={mapActors} writable sessionKey="narrow" onAction={action} onMarkRead={vi.fn()} />))

beforeEach(async () => {
  window.electronAPI = {} as never
  action.mockReset().mockResolvedValue({ ok: true })
  inner = installInnerWidth(); inner.set(358)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  data = mapSnapshot([node('alpha'), node('beta', 'alpha'), node('gamma', 'beta'), node('zeta')])
  await render()
})
afterEach(() => { act(() => root.unmount()); host.remove(); inner.restore() })

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const panel = () => $('[data-panel-key-scope]')
const content = () => $('[data-map-scroll]')
const pane = () => $('[aria-label="Node details"]')
const sheet = () => $('[data-settings-sheet]')
const gear = () => $('[aria-label="Map settings"]')
const face = (id: string) => $(`[data-map-scroll] [data-node-id="${id}"]`)
const selected = (id: string) => face(id)?.getAttribute('aria-selected')
const button = (text: string, within: ParentNode = host) => [...within.querySelectorAll('button')].find(element => element.textContent?.includes(text))!
const click = (element: Element) => act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve() })
const key = (target: Element, name: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}
const fills = (element: HTMLElement) => element.classList.contains('inset-0')

test('T-U-102 node details and settings fill a narrow map and make it inert; a wide map stays beside them', async () => {
  await click(face('alpha'))
  expect(fills(pane())).toBe(true); expect(content().hasAttribute('inert')).toBe(true); expect(content().className).toContain('p-[14px]')
  await click(gear())
  expect(fills(sheet())).toBe(true); expect(content().hasAttribute('inert')).toBe(true)
  inner.set(612)
  expect(sheet().style.width).toBe('330px'); expect(content().hasAttribute('inert')).toBe(false)
  await click(face('alpha'))
  expect(fills(pane())).toBe(false); expect(pane().style.width).toBe('340px'); expect(content().className).toContain('p-[11px]')
})
test.each(['Close', 'Escape'])('T-U-103 %s closes filling node details, keeps the selection and focuses the panel', async way => {
  await click(face('alpha'))
  if (way === 'Close') await click($('[aria-label="Close node details"]'))
  else key(pane(), 'Escape')
  expect(pane()).toBeNull(); expect(content().hasAttribute('inert')).toBe(false)
  expect(selected('alpha')).toBe('true'); expect(document.activeElement).toBe(panel())
  key(panel(), 'Escape')
  expect(selected('alpha')).not.toBe('true')
})
test.each(['Close', 'Escape', 'Escape on the gear'])('T-U-103 %s closes filling settings and focuses the panel', async way => {
  if (way === 'Escape on the gear') gear().focus()
  await click(gear())
  if (way === 'Close') await click($('[aria-label="Close map settings"]'))
  else key(document.activeElement!, 'Escape')
  expect(sheet()).toBeNull(); expect(content().hasAttribute('inert')).toBe(false); expect(document.activeElement).toBe(panel())
})
test('T-U-103 Escape in the title being edited only cancels the edit; a covered new-node draft is kept', async () => {
  await click(face('alpha'))
  const title = pane().querySelector<HTMLInputElement>('input')!
  title.focus(); key(title, 'Escape')
  expect(pane()).not.toBeNull()
  key(pane(), 'Escape')
  await click(face('alpha').querySelector('button[aria-label^="Add"]')!)
  expect($('[data-map-scroll] form input')).not.toBeNull()
  await click(face('zeta')); key(pane(), 'Escape')
  expect(pane()).toBeNull(); expect($('[data-map-scroll] form input')).not.toBeNull()
})
test('T-U-104 T-U-105 the gear swaps panes; covered focus moves in, title-control focus stays', async () => {
  face('alpha').focus(); await click(face('alpha'))
  expect(document.activeElement).toBe(pane())
  gear().focus(); await click(gear())
  expect(pane()).toBeNull(); expect(sheet()).not.toBeNull(); expect(document.activeElement).toBe(gear())
  await click(face('zeta'))
  expect(sheet()).toBeNull(); expect(fills(pane())).toBe(true)
  inner.set(800); face('zeta').querySelector('button')!.focus(); inner.set(358)
  expect(document.activeElement).toBe(pane())
  await click(gear()); await click(gear())
  expect(sheet()).toBeNull(); expect(content().hasAttribute('inert')).toBe(false)
})
test('T-U-106 unsaved text survives crossing the width, in the same field, without saving', async () => {
  await click(face('alpha'))
  const comment = pane().querySelector<HTMLTextAreaElement>('form textarea')!
  act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(comment, 'Unsaved\nsecond line'); comment.dispatchEvent(new Event('input', { bubbles: true })) })
  for (const width of [800, 358]) {
    inner.set(width)
    expect(pane().querySelector('form textarea')).toBe(comment); expect(comment.value).toBe('Unsaved\nsecond line')
  }
  expect(action).not.toHaveBeenCalled()
})
test('T-U-107 keys that would change the covered map do nothing', async () => {
  await click(face('alpha'))
  const before = host.querySelectorAll('[data-map-scroll] [data-node-id]').length
  for (const [name, init] of [['ArrowDown', {}], ['ArrowLeft', {}], ['Enter', {}], ['0', {}], ['1', {}], ['2', {}], ['3', {}], ['[', { metaKey: true }]] as const) {
    const event = key(pane(), name, init)
    expect(event.defaultPrevented, name).toBe(false)
    expect(pane(), name).not.toBeNull(); expect(selected('alpha'), name).toBe('true')
    expect(host.querySelectorAll('[data-map-scroll] [data-node-id]'), name).toHaveLength(before)
  }
  expect(key(pane().querySelector('form textarea')!, '1').defaultPrevented).toBe(false)
  key(pane(), 'f', { metaKey: true })
  expect($('input[aria-label="Search cards"]')).not.toBeNull()
})
test('T-U-108 a wide map keeps 272 px beside a dragged pane', async () => {
  inner.set(1008); await click(face('alpha'))
  const mouse = (kind: string, target: EventTarget, x: number) => act(() => { target.dispatchEvent(new MouseEvent(kind, { bubbles: true, clientX: x, button: 0 })) })
  mouse('mousedown', pane().querySelector('.cursor-col-resize')!, 500); mouse('mousemove', document, 340); mouse('mouseup', document, 340)
  expect(pane().style.width).toBe('500px')
  inner.set(358)
  expect(pane().style.width).toBe(''); expect(pane().querySelector('.cursor-col-resize')).toBeNull()
  inner.set(700)
  expect(pane().style.width).toBe('428px')
  inner.set(1008)
  expect(pane().style.width).toBe('500px')
})
test('T-U-109 a child and a search result close the pane and select the place', async () => {
  await click(face('alpha'))
  await click(button('beta', pane().querySelector('[aria-label="Children"]') ?? pane()))
  expect(pane()).toBeNull(); expect(selected('beta')).toBe('true'); expect(content().hasAttribute('inert')).toBe(false)
  await click(gear()); key(gear(), 'f', { metaKey: true })
  const search = $<HTMLInputElement>('input[aria-label="Search cards"]')
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'zeta'); search.dispatchEvent(new Event('input', { bubbles: true })) })
  key(search, 'Enter')
  expect(sheet()).toBeNull(); expect(selected('zeta')).toBe('true')
})
test('T-U-109 wide, going to a place leaves settings open', async () => {
  inner.set(800); await click(gear()); key(gear(), 'f', { metaKey: true })
  const search = $<HTMLInputElement>('input[aria-label="Search cards"]')
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'zeta'); search.dispatchEvent(new Event('input', { bubbles: true })) })
  key(search, 'Enter')
  expect(sheet()).not.toBeNull(); expect(selected('zeta')).toBe('true')
})
test('T-U-109 Back and a path step close filling settings', async () => {
  await act(async () => { face('alpha').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  await click(gear()); await click($('[aria-label="Map path"] nav button, nav[aria-label="Map path"] button'))
  expect(sheet()).toBeNull()
  await click(gear()); await click($('[aria-label="Back"]'))
  expect(sheet()).toBeNull()
  await click(host.querySelector('[data-map-scroll] [data-node-id]')!)
  expect(pane()).not.toBeNull()
  await click($('[aria-label="Back"]'))
  expect(pane()).toBeNull()
})
test('T-U-109 bringing a node into view closes the pane; a comment opens its details; wide opens details', async () => {
  await click(face('zeta'))
  const show = async (id: string, options?: { comment: number }) => { await act(async () => { void requestResourceRevealConfirmed('narrow-map', id, options); await Promise.resolve() }) }
  await show('alpha')
  expect(pane()).toBeNull(); expect(selected('alpha')).toBe('true')
  await show('zeta', { comment: 0 })
  expect(pane().querySelector<HTMLInputElement>('input')!.value).toBe('zeta')
  inner.set(800)
  await show('alpha')
  expect(pane()).not.toBeNull()
})
test('T-U-109 a node removed while its details fill leaves nothing inert', async () => {
  await click(face('zeta'))
  data = { ...data, nodes: data.nodes.filter(item => item.id !== 'zeta') }
  await render()
  expect(pane()).toBeNull(); expect(content().hasAttribute('inert')).toBe(false); expect(document.activeElement).toBe(panel())
})
test('REQ-007 the archive box opened from filling details is outside the inert map, and Cancel returns to the pane', async () => {
  await click(face('alpha'))
  await click(button('Archive', pane()))
  const box = $('[role="dialog"]')
  expect(box.closest('[inert]')).toBeNull(); expect(box.className).toContain('inset-x-3'); expect(pane()).not.toBeNull()
  await click(button('Cancel', box))
  expect($('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(pane()); expect(action).not.toHaveBeenCalled()
  inner.set(800); await click(button('Archive', pane()))
  expect(content().contains($('[role="dialog"]'))).toBe(true)
})
test('REQ-007 confirming from filling details returns focus to the pane', async () => {
  await click(face('alpha')); await click(button('Archive', pane()))
  const confirm = $('[role="dialog"] button'); confirm.focus(); await click(confirm)
  expect(action).toHaveBeenCalledWith({ operation: 'archive', args: { id: 'alpha' } }); expect(document.activeElement).toBe(pane())
})
test('T-U-109 a related node closes the pane and is selected; a strip item ends on its details', async () => {
  data = { ...data, nodes: data.nodes.map(item => item.id === 'alpha' ? { ...item, related: [{ id: 'zeta', title: 'zeta', path: 'Research › zeta', note: '' }] as never } : item), handoff: { incoming: { id: 'changes', cursor: 'c', actor: 'agent:one', count: 1, items: [{ id: 'zeta', title: 'zeta', verb: 'edited' }] } } as never }
  await render()
  await click(face('alpha'))
  await click([...pane().querySelectorAll('button')].find(item => item.textContent === 'zeta')!)
  expect(pane()).toBeNull(); expect(selected('zeta')).toBe('true')
  await click(button('Review'))
  expect(pane().querySelector<HTMLInputElement>('input')!.value).toBe('zeta')
})
