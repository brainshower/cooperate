// Always-On Server Fixes REQ-002 AC2: an answer is labelled with the model that produced it,
// as the agent's own events say, never with the model the viewing screen has picked.
// Test Plan: always-on-server-fixes §4.1.2
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../renderer/lib/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

import { handleCodingEvent, useCodingStore, type CodingMessage } from './codingStore'

const PANEL = 'cate-direct:chat-1'
const assistants = () => useCodingStore.getState().panels[PANEL].messages.filter(m => m.type === 'assistant') as Array<Extract<CodingMessage, { type: 'assistant' }>>
const delta = (text: string) => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })

describe('an answer\'s model label', () => {
  beforeEach(() => {
    useCodingStore.setState({ panels: {} })
    useCodingStore.getState().init(PANEL)
    // This screen's pick, which differs from the model that answers.
    useCodingStore.getState().setModel(PANEL, { provider: 'anthropic', model: 'claude-haiku-4-5' })
  })

  it('T-U-23.3.02 a live answer takes its label from its own message_start, not the screen\'s pick', () => {
    handleCodingEvent(PANEL, { type: 'message_start', message: { role: 'assistant', model: 'qwen3-coder' } })
    handleCodingEvent(PANEL, delta('Hello'))
    expect(assistants()[0].model).toBe('qwen3-coder')
    handleCodingEvent(PANEL, { type: 'message_end', message: { role: 'assistant', model: 'qwen3-coder', stopReason: 'stop' } })
    expect(assistants()[0].model).toBe('qwen3-coder')
  })

  it('T-U-23.3.02 an answer whose start names no model is labelled at its end; until then it has no label', () => {
    handleCodingEvent(PANEL, { type: 'message_start', message: { role: 'assistant' } })
    handleCodingEvent(PANEL, delta('Hi'))
    expect(assistants()[0].model).toBeUndefined()
    handleCodingEvent(PANEL, { type: 'message_end', message: { role: 'assistant', model: 'qwen3-coder', stopReason: 'stop' } })
    expect(assistants()[0].model).toBe('qwen3-coder')
  })

  it('T-U-23.3.02 a row made by a delta alone (a watching screen joined mid-answer) has no picked label', () => {
    handleCodingEvent(PANEL, delta('mid-answer'))
    expect(assistants()[0].text).toBe('mid-answer')
    expect(assistants()[0].model).toBeUndefined()
  })

  it('T-U-23.3.02 a transcript row keeps its own model when the pick changes', () => {
    useCodingStore.getState().loadMessages(PANEL, [{ type: 'assistant', id: 'a1', text: 'old', streaming: false, model: 'gpt-5', createdAt: 1 }])
    useCodingStore.getState().setModel(PANEL, { provider: 'anthropic', model: 'claude-opus-4' })
    handleCodingEvent(PANEL, { type: 'cate_model_changed', model: { provider: 'lab', model: 'qwen3-coder' } })
    expect(assistants()[0].model).toBe('gpt-5')
  })

  it('T-U-23.3.02 the model event sets the chat\'s model on this screen; a malformed one is ignored', () => {
    handleCodingEvent(PANEL, { type: 'cate_model_changed', model: { provider: 'lab', model: 'qwen3-coder' } })
    expect(useCodingStore.getState().panels[PANEL].model).toEqual({ provider: 'lab', model: 'qwen3-coder' })
    handleCodingEvent(PANEL, { type: 'cate_model_changed', model: { provider: 'lab' } })
    expect(useCodingStore.getState().panels[PANEL].model).toEqual({ provider: 'lab', model: 'qwen3-coder' })
  })
})
