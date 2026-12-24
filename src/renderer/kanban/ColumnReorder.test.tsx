// Test Plan: panel-consistency §4.5.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi, test } from 'vitest'
import { BoardColumnsSettings } from './BoardColumnsSettings'
import { snapshot } from './fixtures.test-support'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div'); document.body.append(host)
let root = createRoot(host)
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })
const order = () => [...host.querySelectorAll('[data-column-row]')].map(el => el.getAttribute('data-column-row'))
const down = () => act(() => host.querySelector('[data-column-row]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })))
test('T-I-047 / T-I-048: Alt arrows stage order; Save dispatches once; cancel restores', async () => {
  const data = snapshot(); const action = vi.fn().mockResolvedValue({ ok: true })
  act(() => root.render(<BoardColumnsSettings snapshot={data} writable onAction={action} />))
  down()
  expect(order()).toStrictEqual(['flight', 'todo', 'done'])
  expect(data.board.columns.map(column => column.id)).toStrictEqual(['todo', 'flight', 'done'])
  expect(action).not.toHaveBeenCalled()
  await act(async () => [...host.querySelectorAll('button')].find(el => el.textContent === 'Save order')!.click())
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'columnReorder', args: { board: data.board.id, columns: ['flight', 'todo', 'done'] } })
})
test('T-I-049 unmount discards staged order and read-only has no handles', () => {
  const props = { snapshot: snapshot(), writable: true, onAction: vi.fn() }
  act(() => root.render(<BoardColumnsSettings {...props} />)); down()
  act(() => root.render(null)); act(() => root.render(<BoardColumnsSettings {...props} />))
  expect(order()).toStrictEqual(['todo', 'flight', 'done']); expect(host.textContent).not.toContain('Save order')
  act(() => root.render(<BoardColumnsSettings {...props} writable={false} />))
  expect(host.querySelector('[draggable="true"]')).toBeNull()
})
test('T-I-048 moving back to original removes Save; Cancel restores', () => {
  act(() => root.render(<BoardColumnsSettings snapshot={snapshot()} writable onAction={vi.fn()} />)); down(); down()
  expect(order()).toStrictEqual(['todo', 'flight', 'done']); expect(host.textContent).not.toContain('Save order')
  down(); act(() => [...host.querySelectorAll('button')].find(el => el.textContent === 'Cancel')!.click())
  expect(order()).toStrictEqual(['todo', 'flight', 'done'])
})
test('T-I-046 / T-I-049: drag stages locally; a concurrent column change rejects save without dispatch', async () => {
  const data = snapshot(); const action = vi.fn()
  act(() => root.render(<BoardColumnsSettings snapshot={data} writable onAction={action} />))
  const transfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '' }
  const drag = (element: Element, type: string) => act(() => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: transfer }); element.dispatchEvent(event) })
  drag(host.querySelector('[draggable]')!, 'dragstart')
  drag(host.querySelectorAll('[data-column-row]')[2], 'dragover')
  drag(host.querySelectorAll('[data-column-row]')[2], 'drop')
  drag(host.querySelector('[draggable]')!, 'dragend')
  expect(order()).toStrictEqual(['flight', 'todo', 'done']); expect(action).not.toHaveBeenCalled()
  act(() => root.render(<BoardColumnsSettings snapshot={{ ...data, board: { ...data.board, columns: [...data.board.columns, { id: 'new', name: 'New', order: 3 }] } }} writable onAction={action} />))
  await act(async () => [...host.querySelectorAll('button')].find(el => el.textContent === 'Save order')!.click())
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Columns changed')
  expect(action).not.toHaveBeenCalled()
})

test('T-I-046 upward and end-of-list drops match the separate inset indicator, dim and lift', () => {
  act(() => root.render(<BoardColumnsSettings snapshot={snapshot()} writable onAction={vi.fn()} />))
  const transfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '' }
  const drag = (element: Element, type: string) => act(() => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: transfer }); element.dispatchEvent(event) })
  drag(host.querySelector('[data-column-row="done"] [draggable]')!, 'dragstart')
  expect((host.querySelector('[data-column-row="done"]') as HTMLElement).style.opacity).toBe('0.35')
  const preview = transfer.setDragImage.mock.calls[0][0] as HTMLElement
  // Chromium ignores the drag-image root's transform when rasterizing it.
  // Rotate the row inside an untransformed padded capture surface instead.
  const lifted = preview.querySelector<HTMLElement>('[data-column-row]')!
  expect(lifted).not.toBeNull()
  expect(lifted.style.transform).toBe('rotate(-1.5deg)')
  expect(lifted.style.opacity).toBe('0.95')
  expect(lifted.style.color).toBe('var(--text-primary)')
  expect(preview.style.transform).toBe('')
  drag(host.querySelector('[data-column-row="todo"]')!, 'dragover')
  expect(host.querySelector('[data-column-row="todo"] [data-column-drop-indicator]')).not.toBeNull()
  drag(host.querySelector('[data-column-row="todo"]')!, 'drop')
  expect(order()).toStrictEqual(['done', 'todo', 'flight'])
  drag(host.querySelector('[data-column-row="done"] [draggable]')!, 'dragend')
  expect(preview.isConnected).toBe(false)
  drag(host.querySelector('[data-column-row="done"] [draggable]')!, 'dragstart')
  drag(host.querySelector('[data-column-drop-end]')!, 'dragover')
  expect(host.querySelector('[data-column-drop-end] [data-column-drop-indicator]')).not.toBeNull()
  drag(host.querySelector('[data-column-drop-end]')!, 'drop')
  expect(order()).toStrictEqual(['todo', 'flight', 'done'])
  drag(host.querySelector('[data-column-row="done"] [draggable]')!, 'dragend')
})

test('T-I-043 only empty non-last columns can be removed and blank renames dispatch nothing', async () => {
  const data = snapshot(); const action = vi.fn()
  act(() => root.render(<BoardColumnsSettings snapshot={data} writable onAction={action} />))
  expect(host.querySelector('[aria-label="Remove column To-do"]')).toBeNull()
  expect(host.querySelector('[aria-label="Remove column In-flight"]')).not.toBeNull()
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Column name To-do"]')!.click())
  const input = host.querySelector<HTMLInputElement>('input')!; input.value = '   '
  await act(async () => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  expect(action).not.toHaveBeenCalled()
  act(() => root.render(<BoardColumnsSettings snapshot={{ ...data, board: { ...data.board, columns: [data.board.columns[1]] } }} writable onAction={action} />))
  expect(host.querySelector('[aria-label^="Remove column"]')).toBeNull()
})

test('T-I-047 two consecutive Alt+Down presses retain focus on the moved row; Alt+Up reverses', () => {
  act(() => root.render(<BoardColumnsSettings snapshot={snapshot()} writable onAction={vi.fn()} />))
  const row = host.querySelector<HTMLElement>('[data-column-row="todo"]')!; row.focus()
  const key = (value: string) => act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, altKey: true, bubbles: true })))
  key('ArrowDown'); expect(document.activeElement).toBe(row)
  key('ArrowDown'); expect(document.activeElement).toBe(row); expect(order()).toStrictEqual(['flight', 'done', 'todo'])
  key('ArrowUp'); expect(document.activeElement).toBe(row); expect(order()).toStrictEqual(['flight', 'todo', 'done'])
})
