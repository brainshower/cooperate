// QuickMessages — action and result cards in conversations and reports
// NO-TRACE: Quick Chat regression for missing result cards and extension approvals.
import React from 'react'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useExtensionsStore } from '../../../renderer/stores/extensionsStore'
import type { StoredApproval } from '../../../shared/extensionData'
import { initI18n } from '../../../shared/i18n'
import type { ToolMessage } from '../codingStore'
import { ActivityNavigationProvider } from '../activityNavigation'
import { QuickChatReport } from './QuickChatReport'
import { QuickMessages } from './QuickMessages'

beforeAll(() => { initI18n() })
afterEach(() => {
  useExtensionsStore.setState(useExtensionsStore.getInitialState(), true)
})

function tool(name: string, args: unknown, result: unknown = {}): ToolMessage {
  return { type: 'tool', id: name, toolCallId: name, name, args, status: 'success', result: JSON.stringify(result) }
}

test.each(['conversation', 'report'])('a quick %s lets the user approve a pending extension update during work', async mode => {
  const user = userEvent.setup()
  const approval: StoredApproval = {
    requestId: 'req', kind: 'replace', extensionId: 'notes', name: 'Notes', icon: 'note', source: '/apps/notes',
    fingerprint: 'f1', installedVersion: 1, newVersion: 2, accessEntries: [], chat: 'chat', actorId: 'actor',
    workspaceId: 'ws', createdAt: '2026-11-12T00:00:00Z', state: 'pending', resolvedAt: null,
  }
  const answer = vi.fn<typeof window.electronAPI.extensionApprovalAnswer>(async () => ({ ok: true, state: 'approved' }))
  vi.stubGlobal('electronAPI', { extensionApprovalAnswer: answer, extensionList: async () => [], extensionApprovals: async () => [approval], extensionInstalled: async () => [] })
  useExtensionsStore.setState({ approvals: [approval], installedLoaded: true })
  const messages = [tool('extension_add', {}, { ...approval, status: 'pending', extension: { id: 'notes', name: 'Notes' } })]
  render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws">
    {mode === 'report' ? <QuickChatReport messages={messages} quote="Update" rootPath="/ws" working/>
      : <QuickMessages messages={messages} running/>}
  </ActivityNavigationProvider>)
  expect(screen.getByRole('button', { name: 'Not now' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Replace' }))
  expect(answer).toHaveBeenCalledExactlyOnceWith('req', 'install')
})

test('continued answers show their own result once and omit redundant file paragraphs', () => {
  render(<QuickMessages running={false} fromIndex={1} messages={[
    tool('write', { path: 'Earlier.md' }),
    { type: 'user', id: 'question', text: 'Write the brief' },
    { ...tool('write', { path: 'Brief.md' }), id: 'new' },
    { type: 'assistant', id: 'reply', streaming: false, text: 'Ready.\n\nBrief.md' },
  ]}/>)
  expect(screen.getByRole('button', { name: 'Open Brief.md' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Open Earlier.md' })).toBeNull()
  expect(screen.getByTestId('message-role-assistant').textContent).toBe('Ready.')
})

test('file references stay visible while routine activity is folded under Details', async () => {
  const user = userEvent.setup()
  render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws">
    <QuickMessages running={false} messages={[
      tool('read', { path: 'Brief.md' }),
      tool('show_target', { kind: 'file', id: 'Brief.md' }, { targetShown: true }),
    ]}/>
  </ActivityNavigationProvider>)
  expect(screen.getByRole('button', { name: 'Show it again' })).toBeVisible()
  expect(screen.queryByTestId('activity-text')).toBeNull()
  await user.click(screen.getByText('Details'))
  expect(screen.getByTestId('activity-text').textContent).toContain('Brief.md')
})

test('report Sources exclude reads from the continued conversation even if a call ID repeats', async () => {
  const user = userEvent.setup()
  const records = ['report', 'continued'].map(id => ({
    activity: { toolCallId: id, entryId: id }, source: { kind: 'file', path: id + '.md' },
  }))
  vi.stubGlobal('electronAPI', { projectChatReads: async () => records })
  const messages = [
    { ...tool('read', { path: 'report.md' }), entryId: 'report', toolCallId: 'report' },
    { ...tool('read', { path: 'other.md' }), id: 'other', entryId: 'other', toolCallId: 'continued' },
  ]
  render(<QuickChatReport messages={messages} quote="Review" rootPath="/ws" chatId="chat" working={false}/>)
  await user.click(await screen.findByTestId('answer-sources-toggle'))
  expect(screen.getByRole('button', { name: /report\.md/ })).toBeVisible()
  expect(screen.queryByRole('button', { name: /continued\.md/ })).toBeNull()
})

test('an empty assistant message after a plan leaves its Implement action available', async () => {
  const user = userEvent.setup()
  const implement = vi.fn<() => void>()
  render(<QuickMessages running={false} onImplementPlan={implement} messages={[
    tool('plan_complete', { summary: 'Build the launch board' }),
    { id: 'stub', type: 'assistant', text: '', streaming: false },
  ]}/>)
  await user.click(screen.getByRole('button', { name: 'Implement' }))
  expect(implement).toHaveBeenCalledExactlyOnceWith()
})
