// @vitest-environment jsdom
// Navigation Consolidation, "Chats: model and lifecycle": a voice conversation
// dragged into a Pi window shows there, and goes back to the Voice view (its
// cards and the watched conversation) when that window closes.
import { beforeEach, expect, vi, test } from 'vitest'
import type { Chat, VoiceChatRecord } from '../../../shared/types'
import { releasePanelChatsToSidebar, useChatsStore } from '../../../renderer/stores/chatsStore'
import { cardModels } from './conversationCards'
import { resolveWatched } from './watched'

const ROOT = '/repo'
const voice = (lastActiveAt: number): VoiceChatRecord => ({ model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt, overviewAutoOpened: false })
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, ...patch })
const chats = () => useChatsStore.getState().getChats(ROOT)
const cardIds = () => cardModels(chats(), [], 'ws').map(card => card.chat.id)
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  ;(globalThis as unknown as { window: unknown }).window = {
    electronAPI: { projectChatsSave: vi.fn(), projectChatsLoad: vi.fn(async () => []), agentDispose: vi.fn(async () => {}), agentGetState: vi.fn(async () => ({})) },
  }
  useChatsStore.setState({ chatsByRoot: { [ROOT]: [
    chat('dragged', { voice: voice(9), sessionFile: '/repo/d.jsonl' }),
    chat('stays', { voice: voice(1) }),
    chat('typed', { hostPanelId: 'typed-panel' }),
  ] }, loadedRoots: { [ROOT]: true } })
})

test('a voice conversation in a Pi window has no Voice card and cannot be watched', () => {
  useChatsStore.getState().moveChat(ROOT, 'dragged', 'pi-1')
  expect(cardIds()).toStrictEqual(['stays'])
  expect(resolveWatched(chats(), 'dragged', null)).toBe('stays')
})

test('when that window closes it is back among the Voice cards and can be watched again', async () => {
  useChatsStore.getState().moveChat(ROOT, 'dragged', 'pi-1')
  releasePanelChatsToSidebar(ROOT, ['pi-1'])
  await flush()
  expect(cardIds()).toStrictEqual(['dragged', 'stays'])
  // The most recently active voice conversation is watched again.
  expect(resolveWatched(chats(), null, null)).toBe('dragged')
  expect(resolveWatched(chats(), 'dragged', null)).toBe('dragged')
})

test('a typed chat from another tab never gets a Voice card', async () => {
  useChatsStore.getState().moveChat(ROOT, 'dragged', 'pi-1')
  releasePanelChatsToSidebar(ROOT, ['pi-1', 'typed-panel'])
  await flush()
  expect(cardIds()).not.toContain('typed')
  expect(resolveWatched(chats(), 'typed', 'typed')).toBe('dragged')
})

test('closing a different window leaves it in its Pi window', async () => {
  useChatsStore.getState().moveChat(ROOT, 'dragged', 'pi-1')
  releasePanelChatsToSidebar(ROOT, ['pi-2'])
  await flush()
  expect(cardIds()).toStrictEqual(['stays'])
})
