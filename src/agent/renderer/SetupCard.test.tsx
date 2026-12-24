// @vitest-environment jsdom
// Test Plan: external-tools §4.8.1, external-tools §4.8.2
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi, test } from 'vitest'
import type { ToolProposalState, ToolRecord } from '../../shared/externalTools/types'
import { useUIStore } from '../../renderer/stores/uiStore'
import { SetupCard, SetupCardRow } from './SetupCard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('T-I-21b.4.01 shows web and program details, keeps keys in a password field and shows the declined outcome', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const respondProposal = vi.fn(async () => {})
  vi.stubGlobal('electronAPI', { externalTools: { respondProposal } })
  const fixture = (connection: Partial<ToolRecord>): ToolProposalState => ({
    id: 'proposal', workspaceId: 'work', actorId: 'agent', callRef: 'call', status: 'pending',
    draft: { kind: 'tool', programFound: true,
      record: { id: 'issues', name: 'Issues', enabled: true, actions: {}, kind: 'web', signIn: 'none', ...connection } },
  })
  try {
    await act(async () => root.render(<SetupCard item={fixture({ url: 'https://example.invalid/mcp', signIn: 'key' })} />))
    expect(container.textContent).toContain('Online — https://example.invalid/mcp')
    expect(container.textContent).toContain('Nothing is installed or started on your computer.')
    expect(container.textContent).toContain('Stored encrypted. Typed here, never in the chat.')
    expect(container.textContent).toContain('WorkspacesAll of them. You can switch it off per workspace.')
    expect(container.textContent).toContain("What it may doListed once you've signed in. Sends and deletes start on Ask first.")
    const secret = container.querySelector<HTMLInputElement>('input[type=password]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(secret, 'fixture-private-key')
      secret.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(secret.value).toBe('fixture-private-key')
    expect(respondProposal).not.toHaveBeenCalled()
    const add = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Test and add')!
    await act(async () => add.click())
    expect(respondProposal).toHaveBeenLastCalledWith('proposal', { decision: 'add', keys: { key: 'fixture-private-key' } })
    const decline = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Not now')!
    await act(async () => decline.click())
    expect(respondProposal).toHaveBeenLastCalledWith('proposal', { decision: 'not-now' })
    await act(async () => root.render(<SetupCard item={{ ...fixture({}), status: 'not-now' }} />))
    expect(container.querySelector('[role=status]')?.textContent).toBe('Not added. Nothing was saved.')
    expect(container.innerHTML).not.toContain('fixture-private-key')
    await act(async () => root.render(<SetupCard item={fixture({ url: 'https://example.invalid/mcp', signIn: 'browser' })} />))
    expect(container.textContent).toContain('Sign-inYou sign in to Issues in your browser after Add. The agent never sees your password or token.')
    await act(async () => root.render(<SetupCard item={fixture({ kind: 'program', command: 'node', args: ['fixture.js'] })} />))
    expect(container.textContent).toContain('Node on this computer — found')
    expect(container.textContent).toContain('node fixture.js')
    expect(container.textContent).toContain('starts it the first time the agent uses it.')
    expect(container.querySelector('input[type=password]')).toBeNull()
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

test('T-I-21b.4.03 reconstructs settled setup rows from their transcript result after restart', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const record: ToolRecord = {
    id: 'issues', name: 'Issues', kind: 'web', url: 'https://example.invalid', signIn: 'none', enabled: true,
    actions: {}, knownActions: [{ name: 'send_notice', inputSchema: { type: 'object' } }],
  }
  vi.stubGlobal('electronAPI', { externalTools: { get: async () => record, proposals: async () => [], onProposalsChanged: () => () => {} } })
  try {
    await act(async () => root.render(<SetupCardRow callId="stored-add" result='{"outcome":"added","toolId":"issues"}' />))
    expect(host.querySelector('[data-added]')?.textContent).toContain('Issues added · 1 action · 1 ask first')
    expect(host.querySelector('button')?.textContent).toBe('Open in External tools')
    await act(async () => root.render(<SetupCardRow key="declined" callId="stored-decline" result='{"outcome":"not-now"}' />))
    expect(host.querySelector('[role=status]')?.textContent).toBe('Not added. Nothing was saved.')
    await act(async () => root.render(<SetupCardRow key="imported" callId="stored-import" result='{"outcome":"imported","toolIds":["issues","docs"]}' />))
    expect(host.querySelector('[role=status] span')?.textContent).toBe('Imported 2 tools')
    const open = host.querySelector('button')!
    expect(open.textContent).toBe('Open in External tools')
    act(() => open.click())
    expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'global', section: 'external-tools', anchor: undefined })
  } finally {
    act(() => root.unmount())
    useUIStore.getState().closeSettings()
    vi.unstubAllGlobals()
  }
})

test('T-I-21b.4.04 opens an agent-led import in the chat and passes the selected tools back to the proposal', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const respondProposal = vi.fn(async () => {})
  vi.stubGlobal('electronAPI', { externalTools: { respondProposal } })
  try {
    await act(async () => root.render(<SetupCard item={{
      id: 'proposal', workspaceId: 'work', actorId: 'agent', callRef: 'call', status: 'pending',
      draft: { kind: 'import', scan: { id: 'scan', groups: [{ source: 'cursor', tools: [
        { id: 'cursor:0', kind: 'program', name: 'Sample', status: 'no-sign-in', connection: 'node sample.mjs' },
      ] }] } },
    }} />))
    expect(host.querySelector('h3')?.textContent).toBe('Import tools from other apps')
    expect(host.querySelector('h4')?.textContent).toBe('Cursor')
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Sample"]')?.checked).toBe(true)
    await act(async () => host.querySelector<HTMLButtonElement>('[data-primary]')!.click())
    expect(respondProposal).toHaveBeenCalledWith('proposal', { decision: 'import', selection: ['cursor:0'] })
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
