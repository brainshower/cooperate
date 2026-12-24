// @vitest-environment jsdom
// Previous quick chats — history availability in the tabs pane
// Test Plan: provenance-foundations §4.5.4
import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import type { Chat } from '../../../shared/types'
import { AttachedChatPane } from '../AttachedChatPane'

const initial = useChatsStore.getState()
afterEach(() => { useChatsStore.setState(initial, true); vi.unstubAllGlobals() })

// Requirement: REQ-021 AC5: The history button shall appear only for earlier button chats on the same subject, even after the note changes windows.
test('T-U-25.2.04 a reopened note shows history only for its own previous quick chats', () => {
  vi.stubGlobal('electronAPI', { ...window.electronAPI, fsWatchStart: async () => {}, fsWatchStop: async () => {}, onFsWatchEvent: () => () => {}, agentListModels: async () => [] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const note = { kind: 'file', id: '/synthetic/Notes.md', name: 'Notes.md' } as const
  const current: Chat = { id: 'now', title: 'Notes', createdAt: 4, updatedAt: 4, quick: true,
    quickSubject: note, attachedToPanelId: 'new', quickOriginPanelId: 'new' }
  const earlier: Chat = { id: 'then', title: 'Prior', createdAt: 1, updatedAt: 2, lastMessageAt: 2,
    quick: true, quickOriginPanelId: 'old', archivedAt: 3, quickSubject: note }
  const other = { ...earlier, id: 'other', quickSubject: { ...note, id: '/different/Notes.md' } }
  const set = (rows: Chat[]) => useChatsStore.setState({ chatsByRoot: { '/synthetic': rows }, loadedRoots: { '/synthetic': true } })
  set([current, other])
  const view = render(<AttachedChatPane workspaceId="ws" rootPath="/synthetic" chatId="now" sourcePanelId="new"
    entries={[{ id: 'now', title: 'Notes', status: 'done' }]} onPick={() => {}} focusRequest={0} closing={false} onClose={() => {}} />)
  const name = 'Previous quick chats'
  expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  act(() => set([current, other, earlier]))
  expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false')
  act(() => set([current, other]))
  expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  view.unmount()
})
