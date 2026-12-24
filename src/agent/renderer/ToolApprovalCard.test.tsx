// @vitest-environment jsdom
// Test Plan: optimization-capture §4.7.9
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import type { Interrupt } from '../../shared/types'
import type { ToolApproval } from '../../shared/externalTools/types'
import { ToolApprovalCard } from './ToolApprovalCard'

test('T-I-24.2.08 the journal chat card discloses its scope and offers one read or a decline', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const respond = vi.fn(async () => {})
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('electronAPI', { interruptRespond: respond })
  const toolApproval: ToolApproval = {
    variant: 'journal', callerKind: 'agent', toolId: 'cooperate-journal', service: 'CoOperate',
    action: 'read-journal', group: 'reads', catchAll: false,
    items: [{ id: 'only', args: {}, schemaRef: { type: 'object' }, summary: 'cooperate dev journal summary' }]
  }
  const record: Interrupt = {
    id: 'journal', workspaceId: 'fixture', actor: { id: 'agent', kind: 'agent', displayName: 'Synthetic', color: '#445577' },
    createdAt: 1, state: 'pending', source: 'external-tool', reason: 'authorize', blocking: true,
    reversibility: 'reversible', tier: 'timeSensitive', affordances: { accept: true, decline: true, cancel: true },
    payload: { toolApproval }
  }
  try {
    await act(async () => root.render(<ToolApprovalCard record={record} />))
    expect(host.querySelector('h3')?.lastChild?.textContent).toBe('Read the optimization journal?')
    expect(host.querySelector('p')?.textContent).toBe('It covers every workspace on this computer.')
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.map(button => button.textContent)).toStrictEqual(['Review…', 'Allow this once', "Don't allow"])
    await act(async () => buttons[1].click())
    expect(respond).toHaveBeenCalledWith({ id: record.id, resolution: 'accept', answer: { toolApproval: { choice: 'allow-once' } } })
    await act(async () => root.render(<ToolApprovalCard record={{ ...record, payload: { toolApproval: { ...toolApproval, callerKind: 'terminal' } } }} />))
    expect(host.querySelector('[data-tool-approval]')).toBeNull()
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

test('T-I-24.2.08 on a joined screen the journal chat card names the server whose journal is read', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const joined = vi.fn(async (workspaceId: string) => workspaceId === 'joined-ws' ? { server: 'Synthetic Studio' } : null)
  vi.stubGlobal('electronAPI', { interruptRespond: vi.fn(), serveJoinedServer: joined })
  const toolApproval: ToolApproval = {
    variant: 'journal', callerKind: 'agent', toolId: 'cooperate-journal', service: 'CoOperate',
    action: 'read-journal', group: 'reads', catchAll: false,
    items: [{ id: 'only', args: {}, schemaRef: { type: 'object' }, summary: 'cooperate dev journal summary' }]
  }
  const record: Interrupt = {
    id: 'journal', workspaceId: 'joined-ws', actor: { id: 'agent', kind: 'agent', displayName: 'Synthetic', color: '#445577' },
    createdAt: 1, state: 'pending', source: 'external-tool', reason: 'authorize', blocking: true,
    reversibility: 'reversible', tier: 'timeSensitive', affordances: { accept: true, decline: true, cancel: true },
    payload: { toolApproval }
  }
  try {
    await act(async () => root.render(<ToolApprovalCard record={record} />))
    expect(joined).toHaveBeenCalledWith('joined-ws')
    expect(host.querySelector('p')?.textContent).toBe('It covers every workspace on Synthetic Studio.')
    // The server's own screen, where this computer is the server, keeps the approved line.
    await act(async () => root.render(<ToolApprovalCard key="local" record={{ ...record, workspaceId: 'local-ws' }} />))
    expect(host.querySelector('p')?.textContent).toBe('It covers every workspace on this computer.')
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
