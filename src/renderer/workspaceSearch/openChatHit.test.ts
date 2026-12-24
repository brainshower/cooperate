// @vitest-environment jsdom
// Chat results — message placement and missing chats
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plans: provenance-foundations §4.3.2, voice-chats-in-nav §4, chat-search §4.3
import { openPanelLink } from '../lib/editor/openPanelLink'
import { useChatsStore } from '../stores/chatsStore'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { revealPanel } from '../lib/workspace/panelReveal'
import { requestChatJump } from '../../agent/renderer/chatJumpRequests'

vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({
  workspaces: [{ id: 'A', rootPath: '/a' }, { id: 'B', rootPath: '/b' }],
}) } }))
vi.mock('./pinnedPlacement', () => ({ searchHitPlacement: () => undefined }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: vi.fn(async () => true), resolvePanelLocation: () => 'local' }))
vi.mock('../../agent/renderer/chatJumpRequests', () => ({ requestChatJump: vi.fn() }))

import { describe, expect, it, vi, test } from 'vitest'
import { chatMessageTarget, openSearchChat, type OpenChatDependencies } from './openChatHit'
import type { WorkspaceSearchHit } from '../../shared/workspaceSearch'

const hit = (part: 'user' | 'reply' | 'webResult' | 'title' = 'reply'): WorkspaceSearchHit => ({
  path: '/ws/.cooperate/chats/c1', section: 'p000002', sectionLabel: 'Pi · 2026-10-31', snippet: '… Acme keeps the vendor price until March …',
  chat: { id: 'c1', title: 'Vendor chat', part, entryId: 'a1', ...(part === 'webResult' ? { toolCallId: 'call_1' } : {}) },
})
function deps(overrides: Partial<OpenChatDependencies> = {}): OpenChatDependencies {
  return {
    rootPath: () => '/ws',
    openChat: vi.fn(async () => 'panel-1'),
    canvasPlacement: () => ({ target: 'canvas', canvasPanelId: 'canvas-1', position: { x: 10, y: 20 }, exact: true }),
    isLocal: () => true,
    requestJump: vi.fn(),
    revealWithTarget: vi.fn(async () => true),
    ...overrides,
  }
}

describe('opening a chat result', () => {
  it('T-U-025 opens the chat (a tab when asked) and asks it to show the message with the searched words', async () => {
    const d = deps()
    await expect(openSearchChat(hit(), { workspaceId: 'w', query: 'vendor price' }, d)).resolves.toStrictEqual({})
    expect(d.openChat).toHaveBeenCalledWith('w', '/ws', 'c1', { target: 'canvas', canvasPanelId: 'canvas-1', position: { x: 10, y: 20 }, exact: true })
    expect(d.requestJump).toHaveBeenCalledWith({ chatId: 'c1', role: 'assistant', entryId: 'a1', text: 'Acme keeps the vendor price until March', terms: ['vendor', 'price'] }, expect.any(Function))
    await openSearchChat(hit(), { workspaceId: 'w', query: 'vendor', target: 'tab' }, d)
    expect(d.openChat).toHaveBeenLastCalledWith('w', '/ws', 'c1', { target: 'dock', zone: 'center' })
    // No canvas: a tab.
    const tabsOnly = deps({ canvasPlacement: () => undefined })
    await openSearchChat(hit(), { workspaceId: 'w', query: 'vendor' }, tabsOnly)
    expect(tabsOnly.openChat).toHaveBeenCalledWith('w', '/ws', 'c1', { target: 'dock', zone: 'center' })
  })

  it('T-U-025 a web result targets its tool call; a title match only opens the chat', async () => {
    expect(chatMessageTarget(hit('webResult'), 'acme')).toMatchObject({ role: 'tool', toolCallId: 'call_1', text: '' })
    const d = deps()
    await openSearchChat(hit('title'), { workspaceId: 'w', query: 'vendor' }, d)
    expect(d.openChat).toHaveBeenCalled()
    expect(d.requestJump).not.toHaveBeenCalled()
  })

  it('T-U-025 in another window the target travels with the reveal', async () => {
    const d = deps({ isLocal: () => false })
    await openSearchChat(hit(), { workspaceId: 'w', query: 'vendor' }, d)
    expect(d.requestJump).not.toHaveBeenCalled()
    expect(d.revealWithTarget).toHaveBeenCalledWith('w', 'panel-1', expect.objectContaining({ chatId: 'c1', entryId: 'a1' }))
  })

  it('T-U-025/REQ-017: a deleted chat opens nothing and gives a notice; a missing message tells the search', async () => {
    await expect(openSearchChat(hit(), { workspaceId: 'w', query: 'vendor' }, deps({ openChat: vi.fn(async () => null) }))).resolves.toStrictEqual({ notice: 'This chat no longer exists.' })
    const late = vi.fn()
    const d = deps({ requestJump: vi.fn((_target, done) => done(false)) })
    await openSearchChat(hit(), { workspaceId: 'w', query: 'vendor', onMessageMissing: late }, d)
    expect(late).toHaveBeenCalledWith('That message is no longer in the chat.')
  })
})

describe('a voice conversation among the results (Voice Chats in Nav INV-01)', () => {
  // Requirement: REQ-020 AC4: Opening a voice search result shall jump to the message in the Voice view.
  it('T-U-1A.2.07 opens in the Voice view: no window comes back, and that is not reported as a chat that is gone', async () => {
    const d = deps({ openChat: vi.fn(async () => null), isVoice: (rootPath, chatId) => rootPath === '/ws' && chatId === 'c1' })
    await expect(openSearchChat(hit(), { workspaceId: 'w', query: 'vendor' }, d)).resolves.toStrictEqual({})
    expect(d.requestJump).toHaveBeenCalledWith(expect.objectContaining({chatId:'c1', entryId:'a1'}), expect.any(Function))
    expect(d.revealWithTarget).not.toHaveBeenCalled()
  })

  it('a typed chat with no window is still reported as gone', async () => {
    const d = deps({ openChat: vi.fn(async () => null), isVoice: () => false })
    expect((await openSearchChat(hit(), { workspaceId: 'w', query: 'vendor' }, d)).notice).toBeTruthy()
  })
})

test('T-I-25.1.22 T-I-25.1.24 an extension link opens and jumps only in the owning workspace', async () => {
  useChatsStore.setState({
    loadedRoots: { '/a': true, '/b': true },
    chatsByRoot: { '/a': [], '/b': [{ id: 'c1', title: 'Vendor', createdAt: 1, updatedAt: 1, hostPanelId: 'panel' }] },
  })
  const captureChat = vi.fn()
  const original = window.electronAPI
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { captureChat } })
  try {
    const href = 'cooperate:chat/c1/a1'
    await expect(openPanelLink('A', href)).resolves.toStrictEqual({ ok: false, code: 'not-found' })
    expect(useTransientNoticeStore.getState().notice?.text).toBe('This chat no longer exists.')
    expect(captureChat).toHaveBeenCalledWith('A', { kind: 'missing', reason: 'chat-deleted' })
    expect(revealPanel).not.toHaveBeenCalled()
    expect(requestChatJump).not.toHaveBeenCalled()
    await expect(openPanelLink('B', href)).resolves.toStrictEqual({ ok: true })
    expect(revealPanel).toHaveBeenCalledWith('B', 'panel', expect.objectContaining({ chatId: 'c1' }))
    expect(requestChatJump).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'c1', entryId: 'a1' }), expect.any(Function))
    vi.mocked(requestChatJump).mock.calls[0][1]?.(false)
    expect(captureChat).toHaveBeenLastCalledWith('B', { kind: 'missing', reason: 'entry-missing' })
  } finally {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: original })
  }
})
