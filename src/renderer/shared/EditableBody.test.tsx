// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import EditableBody from './EditableBody'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
test.each(['map', 'kanban'])('%s body Save and blur commit once; Cancel and Escape discard', surface => {
  const onCommit = vi.fn()
  act(() => root.render(<EditableBody text="Original" writable onCommit={onCommit} accent={`var(--panel-${surface})`} />))
  function edit() {
    act(() => (host.querySelector('[data-body-preview]') as HTMLElement).click())
    const field = host.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Changed'); field.dispatchEvent(new Event('input', { bubbles: true })) })
    return field
  }
  function button(text: string) { return [...host.querySelectorAll('button')].find(b => b.textContent === text)! }
  edit(); expect(host.textContent).toContain('⌘⏎ save · Esc cancel'); expect(button('Save').style.background).toBe(`var(--panel-${surface})`)
  act(() => button('Save').click()); expect(onCommit).toHaveBeenCalledExactlyOnceWith('Changed')
  onCommit.mockClear(); edit(); act(() => button('Cancel').focus()); expect(onCommit).not.toHaveBeenCalled(); act(() => button('Cancel').click()); expect(onCommit).not.toHaveBeenCalled()
  const field = edit(); act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); expect(onCommit).not.toHaveBeenCalled()
  edit(); const outside = document.createElement('button'); document.body.append(outside); act(() => outside.focus()); expect(onCommit).toHaveBeenCalledExactlyOnceWith('Changed'); outside.remove()
})

test('offers a description pencil only to writers and focuses the existing text', () => {
  const onCommit = vi.fn()
  const pencil = () => host.querySelector<HTMLButtonElement>('button[aria-label="Edit description"]')
  act(() => root.render(<EditableBody text="Original" writable={false} onCommit={onCommit} />))
  expect(pencil()).toBeNull()
  act(() => root.render(<EditableBody text="Original" writable onCommit={onCommit} />))
  expect(pencil()).toBeTruthy()
  act(() => pencil()!.click())
  const field = host.querySelector('textarea')!
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('Original')
  act(() => field.blur())
  expect(onCommit).not.toHaveBeenCalled()
})
