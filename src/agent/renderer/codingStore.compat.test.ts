// Test Plan: phase-3b-pi-runtime §4.1
import { beforeEach, describe, expect, it, vi, test } from 'vitest'

vi.mock('../../renderer/lib/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

import log from '../../renderer/lib/logger'
import { forgetOwnSend, handleCodingEvent, useCodingStore } from './codingStore'

describe('Pi compatibility events', () => {
  beforeEach(() => {
    useCodingStore.setState({ panels: {} })
    vi.clearAllMocks()
  })

  it('T-U-3b.1.22 mirrors thinking_level_changed', () => {
    handleCodingEvent('panel', { type: 'thinking_level_changed', level: 'high' })
    expect(useCodingStore.getState().panels.panel.thinkingLevel).toBe('high')
  })

  it('T-U-3b.1.23 leaves active work unchanged for summarization retry events', () => {
    handleCodingEvent('panel', { type: 'agent_start' })
    const before = useCodingStore.getState().panels.panel
    for (const type of [
      'summarization_retry_scheduled',
      'summarization_retry_attempt_start',
      'summarization_retry_finished',
    ]) handleCodingEvent('panel', { type })
    expect(useCodingStore.getState().panels.panel).toEqual(before)
  })

  it('T-U-3b.1.24 silently ignores informational compatibility events', () => {
    handleCodingEvent('panel', { type: 'agent_start' })
    const before = useCodingStore.getState().panels.panel
    for (const type of ['bash_execution_update', 'entry_appended', 'session_info_changed']) {
      handleCodingEvent('panel', { type })
    }
    expect(useCodingStore.getState().panels.panel).toEqual(before)
    expect(log.warn).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })
})

test('phase17 keeps a failure tied to the request connection when selection changes mid-turn', () => {
  const store=useCodingStore.getState()
  store.init('failure-model')
  const original={provider:'openai',model:'original',method:'api_key' as const}
  store.setModel('failure-model',original)
  store.appendUser('failure-model','try this')
  handleCodingEvent('failure-model',{type:'agent_start'})
  store.setModel('failure-model',{provider:'anthropic',model:'other',method:'oauth'})
  handleCodingEvent('failure-model',{type:'cate_agent_state',state:'failed',errorMessage:'HTTP 402 insufficient_quota'})
  expect(useCodingStore.getState().panels['failure-model'].messages.at(-1)).toMatchObject({type:'system',failingModel:original})
})

describe('REQ-006 AC4 a prompt sent from another screen shows here live (Always-On Server step 17)', () => {
  beforeEach(() => {
    useCodingStore.setState({ panels: {} })
  })
  const userStart = (text: string) => ({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }] } })
  const userRows = (panelId: string) => useCodingStore.getState().panels[panelId].messages.filter(m => m.type === 'user').map(m => (m as { text: string }).text)

  it('a watching window shows the other screen\'s prompt as a user row, ahead of the answer', () => {
    handleCodingEvent('watcher', { type: 'agent_start' })
    handleCodingEvent('watcher', userStart('Summarise the build log'))
    handleCodingEvent('watcher', { type: 'message_start', message: { role: 'assistant' } })
    expect(userRows('watcher')).toEqual(['Summarise the build log'])
    const types = useCodingStore.getState().panels.watcher.messages.map(m => m.type)
    expect(types.indexOf('user')).toBeLessThan(types.indexOf('assistant'))
  })

  it('the window that sent it shows it once (its own row is already there)', () => {
    useCodingStore.getState().init('sender')
    useCodingStore.getState().appendUser('sender', 'Summarise the build log')
    handleCodingEvent('sender', userStart('Summarise the build log'))
    expect(userRows('sender')).toEqual(['Summarise the build log'])
    // Its next prompt from elsewhere shows: the own-row count was used up.
    handleCodingEvent('sender', userStart('And the tests?'))
    expect(userRows('sender')).toEqual(['Summarise the build log', 'And the tests?'])
  })

  it('a send that failed is forgotten: the next prompt from another screen still shows (step 17b)', () => {
    useCodingStore.getState().init('failed-send')
    useCodingStore.getState().appendUser('failed-send', 'Never arrived')
    forgetOwnSend('failed-send')
    handleCodingEvent('failed-send', userStart('From the laptop'))
    expect(userRows('failed-send')).toEqual(['Never arrived', 'From the laptop'])
  })

  it('a command or an empty message shows no row', () => {
    useCodingStore.getState().init('cmd')
    handleCodingEvent('cmd', userStart('/plan'))
    handleCodingEvent('cmd', { type: 'message_start', message: { role: 'user', content: '' } })
    expect(userRows('cmd')).toEqual([])
  })
})
