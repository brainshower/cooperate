import { afterEach, beforeEach, expect, vi, test } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ ipcRenderer: { send, on: vi.fn() }, webFrame: { insertCSS: vi.fn() } }))
const listeners = new Map<string, EventListener>()
const bubbleListeners = new Set<EventListener>()
beforeEach(async () => {
  vi.resetModules(); send.mockClear(); listeners.clear(); bubbleListeners.clear()
  vi.spyOn(window, 'addEventListener').mockImplementation((name, listener) => { if (name === 'click') bubbleListeners.add(listener as EventListener) })
  vi.spyOn(window, 'removeEventListener').mockImplementation((name, listener) => { if (name === 'click') bubbleListeners.delete(listener as EventListener) })
  vi.spyOn(document, 'addEventListener').mockImplementation((name, listener) => { listeners.set(name, listener as EventListener) })
  await import('./browserGuest')
  document.body.innerHTML = '<input id="text"><input id="check" type="checkbox"><textarea></textarea><select><option>A</option></select><div contenteditable="true">Editable</div><button id="custom">Inspect</button><a href="https://example.com">Go</a><form><input><button type="submit">Save</button></form>'
})
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })
function emit(type: string, selector: string, fields: Record<string, unknown> = {}) {
  const target = document.querySelector(selector)!
  const event = { type, isTrusted: true, target, composedPath: () => [target], ...fields } as unknown as Event
  listeners.get(type)?.(event)
  if (type === 'click') for (const listener of [...bubbleListeners]) listener(event)
}
function actions() { return send.mock.calls.filter(call => call[1] === 'cate-browser-human-write').map(call => call[2].action) }

test('plain clicks, selection keys, focus and custom buttons are read-only', async () => {
  emit('click', '#text'); emit('click', '#custom'); emit('keydown', '#text', { key: 'ArrowLeft' }); emit('focusin', '#text')
  await Promise.resolve()
  expect(actions()).toStrictEqual([])
})
test('reports actual edits including paste and IME, and every subsequent edit', () => {
  emit('input', '#text', { inputType: 'insertFromPaste' })
  emit('input', '#text', { inputType: 'insertCompositionText', isComposing: true })
  emit('input', 'textarea'); emit('input', '[contenteditable]')
  expect(actions()).toStrictEqual(['type', 'type', 'type', 'type'])
})
test('ignores canceled edit attempts, read-only targets and synthetic events', () => {
  emit('beforeinput', '#text', { defaultPrevented: true })
  document.querySelector<HTMLInputElement>('#text')!.readOnly = true
  emit('input', '#text'); emit('input', 'textarea', { isTrusted: false })
  emit('click', 'a', { isTrusted: false })
  expect(actions()).toStrictEqual([])
})
test('changed controls and human form submissions are writes', () => {
  emit('change', '#check'); emit('change', 'select')
  emit('click', 'form button', { button: 0 }); emit('submit', 'form')
  expect(actions()).toStrictEqual(['change', 'change', 'submit'])
})
test('programmatic form submission alone is not human activity', () => {
  emit('submit', 'form')
  expect(actions()).toStrictEqual([])
})
test('trusted link activation navigates, canceled and ambiguous clicks do not', async () => {
  emit('click', 'a', { button: 0 }); await new Promise(resolve => setTimeout(resolve, 0))
  emit('click', 'a', { button: 0, defaultPrevented: true }); await new Promise(resolve => setTimeout(resolve, 0))
  expect(actions()).toStrictEqual(['navigate'])
})
