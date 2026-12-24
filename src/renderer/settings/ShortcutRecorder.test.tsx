// Phase 13 REQ-004 — recording a chord that uses Escape.
// Test Plan: canvas-keyboard-navigation §4.1.4
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { storedShortcut } from '../../shared/types'
import { ShortcutRecorder } from './ShortcutRecorder'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const onRecord = vi.fn()

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  onRecord.mockClear()
  act(() => root.render(<ShortcutRecorder currentShortcut={storedShortcut('t', { command: true })} onRecord={onRecord} />))
})
afterEach(() => { act(() => root.unmount()); host.remove() })

function startRecording(): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('button')!
  act(() => button.click())
  expect(button.textContent).toBe('Press keys\u2026')
  return button
}

function key(init: KeyboardEventInit & { key: string }): void {
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) })
}

test('T-U-009 a bare Escape while recording cancels and leaves the binding unchanged', () => {
  const button = startRecording()
  key({ key: 'Escape' })
  expect(onRecord).not.toHaveBeenCalled()
  expect(button.textContent).not.toBe('Press keys\u2026')
})

test('T-U-010 Cmd+Escape while recording records {key:Escape, command:true}', () => {
  const button = startRecording()
  key({ key: 'Escape', metaKey: true })
  expect(onRecord).toHaveBeenCalledTimes(1)
  expect(onRecord).toHaveBeenCalledWith(storedShortcut('Escape', { command: true }))
  expect(button.textContent).not.toBe('Press keys\u2026')
})

test('T-U-011 Shift+Escape neither records nor cancels', () => {
  const button = startRecording()
  key({ key: 'Escape', shiftKey: true })
  expect(onRecord).not.toHaveBeenCalled()
  expect(button.textContent).toBe('Press keys\u2026')
})
