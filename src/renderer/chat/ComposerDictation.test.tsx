import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

const voice = vi.hoisted(() => ({ state: { kind: 'idle' } as any, listeners: new Set<() => void>(), action: vi.fn(), pending: null as HTMLElement | null }))
vi.mock('../voice/voiceRuntime', () => ({
  voiceController: { subscribe: (fn: () => void) => { voice.listeners.add(fn); return () => voice.listeners.delete(fn) }, getSnapshot: () => voice.state },
  runVoiceAction: voice.action,
  usePendingDictation: (field: { current: HTMLElement | null }) => !!voice.pending && field.current === voice.pending,
}))
import { ChatComposer } from './ChatComposer'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
let keys: { deepgram: string; groq: string }, mic: string
const update = async () => { await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve() }) }
beforeEach(() => {
  keys = { deepgram: 'stored', groq: 'stored' }; mic = 'granted'; voice.state = { kind: 'idle' }; voice.action.mockClear()
  voice.pending = null
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    voiceKeyStatus: vi.fn(async () => keys), voiceMicAccess: vi.fn(async () => mic), onVoiceKeyStatusChanged: vi.fn(() => () => {}),
  } })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
async function render(optIn = true) {
  await act(async () => { root.render(<ChatComposer draft="hello world" onChange={() => {}} onSubmit={vi.fn()} onStop={() => {}} disabled={false} running={false} dictation={optIn} />); await Promise.resolve() })
}
const button = () => host.querySelector<HTMLButtonElement>('[data-composer-dictation]')
function state(value: any) { act(() => { voice.state = value; voice.listeners.forEach(fn => fn()) }) }

test('opts in and preserves the prompt selection when starting and stopping', async () => {
  await render(false); expect(button()).toBeNull()
  await render(); const textarea = host.querySelector('textarea')!; textarea.focus(); textarea.setSelectionRange(2, 5)
  act(() => { button()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); button()!.click() })
  expect(document.activeElement).toBe(textarea); expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 5]); expect(voice.action).toHaveBeenCalledWith('dictate')
  state({ kind: 'recording', mode: 'dictate', target: { target: { kind: 'field', element: textarea } } })
  expect(button()!.getAttribute('aria-label')).toBe('Stop dictation')
  act(() => button()!.click()); expect(voice.action).toHaveBeenCalledTimes(2)
  state({ kind: 'idle' }); expect(button()!.disabled).toBe(false)
})
test('disables another prompt while recording and during finalization', async () => {
  await render(); state({ kind: 'recording', mode: 'dictate', target: { target: { kind: 'field', element: document.createElement('textarea') } } })
  expect(button()!.disabled).toBe(true)
  state({ kind: 'finalizing', mode: 'dictate' }); expect(button()!.disabled).toBe(true)
})
test('shows the progress spinner only for the matching prompt and still lets a new recording stop', async () => {
  await render()
  const textarea = host.querySelector('textarea')!
  voice.pending = document.createElement('textarea')
  state({ kind: 'finalizing', mode: 'dictate' })
  expect(button()!.getAttribute('aria-label')).toBe('Dictate')

  voice.pending = textarea
  state({ kind: 'finalizing', mode: 'dictate' })
  expect(button()!.getAttribute('aria-label')).toBe('Turning speech into text…')
  expect(button()!.querySelector('svg.motion-safe\\:animate-spin')).not.toBeNull()
  expect(button()!.disabled).toBe(true)

  state({ kind: 'recording', mode: 'dictate', target: { target: { kind: 'field', element: textarea } } })
  expect(button()!.getAttribute('aria-label')).toBe('Stop dictation')
  expect(button()!.disabled).toBe(false)

  voice.pending = null
  state({ kind: 'idle' })
  expect(button()!.getAttribute('aria-label')).toBe('Dictate')
})
test('updates availability for missing keys and blocked microphone, and permits unrequested access', async () => {
  await render(); expect(button()).not.toBeNull()
  keys = { deepgram: 'missing', groq: 'missing' }; await update(); expect(button()).toBeNull()
  keys = { deepgram: 'stored', groq: 'stored' }; mic = 'denied'; await update(); expect(button()).toBeNull()
  mic = 'not-determined'; await update(); expect(button()).not.toBeNull()
})
