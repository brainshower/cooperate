// Reopened chats — Continue and archived Restore actions
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plans: pi-agent-panel §4.2.10, provenance-foundations §4.5.3
import React, { act } from 'react'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock(import('./AgentChatView'), () => ({ CateAgentChatView: ({ readOnlySlot }: { readOnlySlot?: React.ReactNode }) => <div data-chat-view>{readOnlySlot ?? <textarea aria-label="composer" />}</div> }))
vi.mock(import('../../renderer/stores/providerReadinessStore'), () => ({ useCateAgentReady: () => 'ok' }))
vi.mock(import('../../renderer/lib/takeOver'), () => ({ takeOverPanel: vi.fn(async () => {}), useTakeOver: () => () => {} }))
vi.mock(import('../../renderer/lib/agent/useRestoreWorkerPanel'), () => ({ useRestoreWorkerPanel: () => {} }))
vi.mock(import('./directChatSession'), async importOriginal => ({ ...await importOriginal<typeof import('./directChatSession')>(), ensureDirectChatSession: vi.fn(async () => false) }))
import CateAgentPanel from './AgentPanel'
import { ensureDirectChatSession } from './directChatSession'
import { takeOverPanel } from '../../renderer/lib/takeOver'
import { useAppStore } from '../../renderer/stores/appStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useCateAgentStore } from './agentChatStore'
import { useCodingStore } from './codingStore'
import { useWindowPanelStore } from '../../renderer/stores/windowPanelStore'
import { useTeamStore } from '../../renderer/stores/teamStore'
import { WS, overview, render, seed, stubElectron, type Rendered } from './test-support/overviewFixtures'

let view: Rendered | undefined
beforeEach(() => {
  stubElectron({ projectChatsSave: vi.fn(async () => {}), workerPanelRestore: vi.fn(async () => ({ ok: true })) })
  useAppStore.setState({ workspaces: [{ id: WS, rootPath: '/repo', panels: { panel: { id: 'panel', type: 'cateAgent', title: 'Worker', reopenedReadOnly: true, creatorActorId: 'human:process' } } }] as never })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'chat', title: 'Worker', hostPanelId: 'panel', workerManaged: true, workerIdentity: { actorId: 'worker', panelId: 'panel', sessionId: 'cate-direct:chat', displayName: 'Worker', parentActorId: 'lead' }, createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } } as never)
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: { panel: 'chat' } })
  useCodingStore.setState({ panels: {} })
  // Main already lists the reopened panel, so Continue can claim it at once.
  useWindowPanelStore.setState({ panels: [{ panelId: 'panel', workspaceId: WS, type: 'cateAgent', title: 'Worker', ownerWindowId: 1 }] } as never)
  useTeamStore.setState({ workspaces: { [WS]: { roots: [{ actor: { id: 'worker', displayName: 'Worker' }, children: [{ actor: { id: 'grandchild', displayName: 'Grandchild' }, children: [] }] }] } } } as never)
  seed(overview({ id: 'worker', name: 'Worker', status: 'closed', outcome: 'done', actor: { id: 'worker', name: 'Worker', host: 'pi', parentId: 'lead', workspaceId: WS, panelId: 'panel', color: '#3b82f6' } }))
})
afterEach(() => { view?.unmount(); view = undefined })

test('T-U-080 a failing Continue keeps the panel read-only and shows the error beside a still-enabled button', async () => {
  view = render(<CateAgentPanel panelId="panel" workspaceId={WS} />)
  await act(async () => {})
  const host = view.host
  expect(host.querySelector('[data-reopened-banner]')!.textContent).toBe('Reopened read-only — this agent session ended. Continuing starts it again with its history.')
  expect(host.querySelector('[aria-label="composer"]')).toBeNull()
  expect(host.querySelector('[data-read-only-composer]')!.textContent).toContain('Read-only')
  expect(host.querySelector('[aria-label="Pause team"], [aria-label="Resume team"]')).toBeNull()
  expect(host.querySelector('[data-header-goal][data-editable="true"], [data-goal-pencil]')).toBeNull()
  const button = [...host.querySelectorAll('button')].find(candidate => candidate.textContent === 'Continue this agent')!
  await act(async () => { button.click() })
  expect(takeOverPanel).toHaveBeenCalledWith(WS, 'panel')
  expect(ensureDirectChatSession).toHaveBeenCalledWith(expect.objectContaining({ id: 'chat' }), WS, '/repo', '/repo', 'Worker', true)
  expect(host.querySelector('[data-continue-error]')!.textContent).toBe('Could not resume this agent chat.')
  expect(button.disabled).toBe(false)
  expect(host.querySelector('[data-reopened-banner]')).not.toBeNull()
  expect(useAppStore.getState().workspaces[0].panels.panel.reopenedReadOnly).toBe(true)

  // A successful retry lifts read-only and the composer returns.
  vi.mocked(ensureDirectChatSession).mockResolvedValueOnce(true)
  await act(async () => { button.click() })
  expect(useAppStore.getState().workspaces[0].panels.panel.reopenedReadOnly).toBeUndefined()
  expect(host.querySelector('[data-reopened-banner]')).toBeNull()
  expect(host.querySelector('[aria-label="composer"]')).not.toBeNull()
})

test('a regular reopened chat keeps its composer hidden until a successful Continue retry', async () => {
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'chat', title: 'Investigation subject', hostPanelId: 'panel', sessionFile: '/repo/saved.jsonl', createdAt: 1, updatedAt: 1 }] } })
  useTeamStore.setState({ workspaces: {} })
  seed(overview({ id: `cate-agent:${WS}:cate-direct:chat`, name: 'Investigation', status: 'closed', outcome: 'stopped' }))
  vi.mocked(ensureDirectChatSession).mockClear()
  vi.mocked(ensureDirectChatSession).mockResolvedValue(false)
  view = render(<CateAgentPanel panelId="panel" workspaceId={WS} />)
  await act(async () => {})
  const host = view.host
  expect(host.querySelector('[data-reopened-banner]')).not.toBeNull()
  expect(host.querySelector('[aria-label="composer"]')).toBeNull()
  expect(ensureDirectChatSession).not.toHaveBeenCalled()
  const button = [...host.querySelectorAll('button')].find(candidate => candidate.textContent === 'Continue this agent')!
  await act(async () => button.click())
  expect(host.querySelector('[data-continue-error]')).not.toBeNull()
  expect(host.querySelector('[aria-label="composer"]')).toBeNull()
  expect(useAppStore.getState().workspaces[0].panels.panel.reopenedReadOnly).toBe(true)
  vi.mocked(ensureDirectChatSession).mockResolvedValueOnce(true)
  await act(async () => button.click())
  expect(ensureDirectChatSession).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'chat', sessionFile: '/repo/saved.jsonl' }), WS, '/repo', '/repo', 'Investigation', true)
  expect(host.querySelector('[data-reopened-banner]')).toBeNull()
  expect(host.querySelector('[aria-label="composer"]')).not.toBeNull()
})

test('only the reopened tab shows a read-only banner', async () => {
  useAppStore.setState(state => ({ workspaces: state.workspaces.map(ws => ({ ...ws, panels: {
    ...ws.panels, panel: { ...ws.panels.panel, initialChatId: 'chat' },
    other: { id: 'other', type: 'cateAgent', title: 'Other agent', isDirty: false, owner: null, creatorActorId: 'human:test' },
  } })) }))
  useChatsStore.setState(state => ({ chatsByRoot: { ...state.chatsByRoot, '/repo': [
    ...state.chatsByRoot['/repo'], { id: 'other-chat', title: 'Other subject', hostPanelId: 'other', createdAt: 2, updatedAt: 2 },
  ] } }))
  view = render(<CateAgentPanel panelId="panel" workspaceId={WS} />)
  await act(async () => {})
  expect(view.host.querySelector('[data-reopened-banner]')).not.toBeNull()
  expect(view.host.querySelector('[aria-label="composer"]')).toBeNull()
  view.unmount()
  view = render(<CateAgentPanel panelId="other" workspaceId={WS} />)
  await act(async () => {})
  expect(view.host.querySelector('[data-reopened-banner]')).toBeNull()
  expect(view.host.querySelector('[aria-label="composer"]')).not.toBeNull()
  expect(useAppStore.getState().workspaces[0].panels.panel.reopenedReadOnly).toBe(true)
})

// Requirement: REQ-020 AC3: An open chat shall lose its composer and refuse a start when archived.
test('T-I-25.2.01 archiving in place prevents starting even from a stale chat reference', async () => {
  const chat = { id: 'chat', title: 'Plans', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 }
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat] } })
  useAppStore.getState().setPanelReopenedReadOnly(WS, 'panel', false)
  view = render(<CateAgentPanel panelId="panel" workspaceId={WS} />)
  expect(view.host.querySelector('textarea')).not.toBeNull()
  await act(async () => useChatsStore.getState().patchChat('/repo', chat.id, { archivedAt: 3 }))
  expect(view.host.querySelector('textarea')).toBeNull()
  const session = await vi.importActual<typeof import('./directChatSession')>('./directChatSession')
  const start = vi.fn<Window['electronAPI']['agentCreate']>()
  Object.assign(window.electronAPI, { agentCreate: start })
  await expect(session.ensureDirectChatSession(chat, WS, '/repo', '/repo')).resolves.toBe(false)
  expect(start).not.toHaveBeenCalled()
})

// Requirement: REQ-020 AC7: The archive bar shall replace the reopened banner and Continue action.
test('T-U-25.2.06 an archived reopened worker offers only Restore for its team', async () => {
  useChatsStore.getState().patchChat('/repo', 'chat', { archivedAt: 123 })
  view = render(<CateAgentPanel panelId="panel" workspaceId={WS} />)
  expect(view.host.textContent).toContain('This chat is archived')
  expect(view.host.textContent).toContain('Restore')
  expect(view.host.textContent).not.toContain('Continue this agent')
  expect(view.host.querySelector('[data-reopened-banner]')).toBeNull()
})
