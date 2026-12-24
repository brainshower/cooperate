// Test Plan: phase-3b-pi-runtime §4.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { beforeEach, expect, vi, test } from 'vitest'
import { handleCodingEvent, useCodingStore } from './codingStore'
import { MessageRow } from './ChatMessageRow'
import { RetryIndicator } from './ChatThread'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const emit = (event: Record<string, unknown> & { type: string }, key = 'chat') => handleCodingEvent(key, event)
const lifecycle = (state: string, openDialogs = 0, errorMessage?: string) => emit({ type: 'cate_agent_state', state, openDialogs, errorMessage })
const slice = () => useCodingStore.getState().panels.chat
const request = (id: string, title = 'Choose') => ({ type: 'extension_ui_request', method: 'input', id, title })
const notify = vi.fn()
beforeEach(() => {
  useCodingStore.setState({ panels: {} })
  Object.assign(window.electronAPI, { notifyOS: notify })
  notify.mockClear()
})
test('T-U-3b.2.19 preserves running through turn and agent end, ending only at settle/error', () => {
  emit({ type: 'agent_start' })
  for (const type of ['turn_end', 'agent_end']) { emit({ type }); expect(slice().running).toBe(true) }
  emit({ type: 'agent_settled' }); expect(slice().running).toBe(false)
  emit({ type: 'agent_start' }); emit({ type: 'error', message: 'exit' }); expect(slice().running).toBe(false)
})
test('T-U-3b.2.20 mirrors lifecycle and keeps running consistent after every event', () => {
  for (const state of ['idle', 'working', 'waiting', 'working', 'settled', 'working', 'aborted', 'failed']) {
    lifecycle(state, state === 'waiting' ? 1 : 0)
    expect(slice().lifecycle.state).toBe(state)
    expect(slice().running).toBe(['working', 'waiting'].includes(state))
    emit({ type: 'agent_end' }); expect(slice().running).toBe(['working', 'waiting'].includes(state))
  }
})
test('T-U-3b.2.21 removes only the expired queued dialog', () => {
  emit(request('a')); emit(request('b')); emit({ type: 'cate_ui_request_expired', id: 'b' })
  expect(slice().uiRequests.map(r => r.id)).toStrictEqual(['a'])
})
test('T-U-3b.2.22 delegates dialog timeouts exclusively to main', () => {
  expect(readFileSync('src/agent/renderer/AgentPanelChrome.tsx', 'utf8')).not.toMatch(/setTimeout\([\s\S]{0,100}cancelled/)
})
test('AUX-4.1.53 renderer dialog lifecycle has no notification producer after per-record delivery takes ownership', () => {
  emit(request('a'), 'inactive'); emit({ type: 'cate_agent_state', state: 'waiting', openDialogs: 1 }, 'inactive')
  emit(request('b'), 'inactive'); emit({ type: 'cate_agent_state', state: 'waiting', openDialogs: 2 }, 'inactive')
  emit({ type: 'cate_ui_request_expired', id: 'a' }, 'inactive'); emit({ type: 'cate_ui_request_expired', id: 'b' }, 'inactive')
  emit({ type: 'cate_agent_state', state: 'working', openDialogs: 0 }, 'inactive')
  emit(request('c', 'cate-ask-user:' + JSON.stringify({ questions: [{ question: 'Question '.repeat(30) }] })), 'inactive')
  emit({ type: 'cate_agent_state', state: 'waiting', openDialogs: 1 }, 'inactive')
  expect(notify).not.toHaveBeenCalled()
  expect(readFileSync('src/agent/renderer/codingStore.ts', 'utf8'))
    .not.toMatch(/notifyWaiting|waitingNotified|Cate Agent needs your input/)
})
test('T-U-3b.2.51 explains unknown failures and preserves selectable raw details', () => {
  const raw = '403 {"code":"loopback-only","error":"plaintext requests are accepted only from loopback…"}' + ' detail'.repeat(50)
  const host = document.createElement('div'); const root = createRoot(host)
  lifecycle('failed', 0, raw)
  const msg = slice().messages.at(-1)!
  expect(msg).toMatchObject({ type: 'system', text: raw, kind: 'error' })
  act(() => root.render(<MessageRow msg={msg} />))
  expect(host.querySelector('[data-activity-family="error"][data-activity-failed]')).not.toBeNull()
  expect(host.textContent).toContain('unknown reason')
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Expand details"]')!.click())
  expect(host.querySelector('pre')!.textContent).toBe(raw); expect(host.querySelector('.select-text')).not.toBeNull()
  emit({ type: 'auto_retry_end', success: false, finalError: raw })
  act(() => root.render(<RetryIndicator state={slice().retry} />))
  expect(host.textContent).toContain(raw); expect(host.querySelector('.select-text')).not.toBeNull()
  lifecycle('working'); lifecycle('failed')
  expect(slice().messages.at(-1)).toMatchObject({ text: 'agent error' })
  act(() => root.unmount())
})
test('classifies the live tool-call failure while preserving the original message', () => {
  const raw = 'Model output contains an unrecoverable tool call. Previously delivered tool calls must not be executed again on retry.'
  lifecycle('failed', 0, raw)
  expect(slice().messages.at(-1)).toMatchObject({ type: 'system', kind: 'error', text: raw, failureCode: 'unrecoverableToolCall' })
})
test('a new turn clears an earlier turn\'s exhausted-retry banner (Phase 11.2-A cold pass)', () => {
  emit({ type: 'auto_retry_end', success: false, finalError: '500 upstream' })
  expect(slice().retry.finalError).toBe('500 upstream')
  emit({ type: 'agent_start' })
  expect(slice().retry.finalError).toBeUndefined()
})

test('a coded failure is worded from its resource, with the same English as before, and keeps its code', () => {
  const exited = { code: 'processExited', messageRef: { key: 'agent:errors.processExitedWithDetail', params: { code: 1, detail: 'TypeError: x' } } }
  emit({ type: 'cate_agent_state', state: 'failed', openDialogs: 0, errorMessage: 'ignored English copy', errorCode: exited.code, errorRef: exited.messageRef })
  expect(slice().messages.at(-1)).toMatchObject({ type: 'system', kind: 'error', text: 'Agent process exited (code 1).\nTypeError: x' })
  expect(slice().lifecycle).toMatchObject({ state: 'failed', errorMessage: 'Agent process exited (code 1).\nTypeError: x', errorCode: 'processExited' })
  // The error event that follows the same failure adds no second row.
  const rows = slice().messages.length
  emit({ type: 'error', message: 'ignored English copy', ...exited })
  expect(slice().messages).toHaveLength(rows)
  emit({ type: 'error', message: 'Process ended', code: 'processEnded', messageRef: { key: 'agent:errors.processEnded' } })
  expect(slice().messages.at(-1)).toMatchObject({ text: 'Process ended' })
  emit({ type: 'error', message: 'x', modelUnavailable: true, code: 'modelGone', messageRef: { key: 'agent:errors.modelGone', params: { provider: 'faux', model: 'gone' } } })
  expect(slice().messages.at(-1)).toMatchObject({ text: 'Model faux/gone is no longer available. Choose another model.' })
  expect(slice().lifecycle.errorCode).toBe('modelGone')
  emit({ type: 'error', message: 'x', code: 'startFailedResend', messageRef: { key: 'agent:errors.startFailedResend' } })
  expect(slice().messages.at(-1)!).toMatchObject({ text: expect.stringContaining("couldn't start the agent. Try sending your message again.") })
  // A failure with no code is shown as it arrived.
  emit({ type: 'error', message: '500 from provider' })
  expect(slice().messages.at(-1)).toMatchObject({ text: '500 from provider' })
  expect(slice().lifecycle.errorCode).toBeUndefined()
})

test('lets the startup result present one recovery notice while retaining lifecycle failures', () => {
  useCodingStore.getState().init('chat')
  useCodingStore.setState(state => ({ panels: { ...state.panels, chat: { ...state.panels.chat, sessionStarting: true } } }))
  lifecycle('failed', 0, 'startup diagnostic')
  emit({ type: 'error', message: 'startup diagnostic' })
  expect(slice().lifecycle.state).toBe('failed')
  expect(slice().messages).toHaveLength(0)
  useCodingStore.setState(state => ({ panels: { ...state.panels, chat: { ...state.panels.chat, sessionStarting: false } } }))
  emit({ type: 'error', message: 'later failure' })
  expect(slice().messages).toHaveLength(1)
})
