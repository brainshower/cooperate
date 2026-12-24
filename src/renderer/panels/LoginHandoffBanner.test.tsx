// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import type { Interrupt } from '../../shared/types'
import { SingleGroupSlideout as AnswerForm } from '../questionSlideout/singleGroupTestHarness'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('T-I-098 / T-U-4.2.01 slideout offers only Done and Decline with the attributed login handoff text', () => {
  const interrupt: Interrupt = {
    id: 'login', actor: { id: 'agent', displayName: 'Ada', kind: 'agent', color: '#123456' },
    workspaceId: 'ws', surfaceId: 'browser', source: 'cate-ask', reason: 'acquire',
    blocking: true, reversibility: 'reversible', tier: 'timeSensitive',
    affordances: { accept: true, decline: true, cancel: true },
    payload: { site: 'archive.example', panelId: 'browser' }, createdAt: 1, state: 'pending',
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  const onRespond = vi.fn()
  try {
    act(() => root.render(<AnswerForm interrupt={interrupt} onRespond={onRespond} />))
    expect(host.textContent).toContain('Ada needs you to log in to archive.example. Agents will keep this session.')
    expect(host.querySelectorAll('input, textarea, select, [contenteditable]')).toHaveLength(0)
    const buttons = [...host.querySelectorAll('button')]
    expect(buttons.map(button => button.textContent)).toStrictEqual(['Decline', 'Done'])
    act(() => buttons[1].click())
    act(() => buttons[0].click())
    expect(onRespond.mock.calls).toStrictEqual([[{ id: 'login', resolution: 'accept' }], [{ id: 'login', resolution: 'decline' }]])
  } finally { act(() => root.unmount()) }
})

test('T-U-5.1.52 shows the complete narrative at the acquire answer surface', () => {
  const interrupt: Interrupt = { id: 'login-narrative', actor: { id: 'agent', displayName: 'Ada', kind: 'agent', color: '#123456' },
    workspaceId: 'ws', source: 'ask_user', reason: 'acquire', blocking: true, reversibility: 'reversible', tier: 'timeSensitive',
    affordances: { accept: true, decline: true }, payload: { site: 'archive.example', panelId: 'browser' },
    createdAt: 1, state: 'pending', narrative: 'The archive needs your login.\nThe paper is only available there.' }
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    act(() => root.render(<AnswerForm interrupt={interrupt} onRespond={vi.fn()} />))
    expect(host.querySelector('[data-agent-note]')?.textContent).toBe(interrupt.narrative)
    expect(host.querySelector('[data-agent-note]')?.className).not.toContain('line-clamp')
  } finally { act(() => root.unmount()) }
})
