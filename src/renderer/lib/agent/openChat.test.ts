// @vitest-environment jsdom
// Open chat — locate a window or a quick chat preview
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plan: provenance-foundations §4.3.2
import { beforeEach, expect, vi, test } from 'vitest'

const mocks = vi.hoisted(() => ({
  workspaces: [] as unknown[],
  revealPanel: vi.fn(),
  createSeededChatPanel: vi.fn(),
  canvasId: vi.fn<() => string | null>(),
  active: vi.fn<() => unknown>(),
  setPanelReopenedReadOnly: vi.fn(),
  openVoiceView: vi.fn(),
  openConversation: vi.fn(),
}))
vi.mock(import('../../../agent/renderer/voice/voiceConversations'), () => ({ openVoiceView: mocks.openVoiceView }))
vi.mock(import('../../../agent/renderer/voice/stackActions'), () => ({ openConversation: mocks.openConversation }))
vi.mock(import('../workspace/panelReveal'), () => ({ revealPanel: mocks.revealPanel }))
vi.mock(import('../../drag/openChatDrop'), () => ({ createSeededChatPanel: mocks.createSeededChatPanel }))
vi.mock('../workspace/canvasAccess', () => ({ getPreferredWorkspaceCanvasPanelId: mocks.canvasId, placementForActivePanel: mocks.active }))
vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: mocks.workspaces, setPanelReopenedReadOnly: mocks.setPanelReopenedReadOnly }) } }))

import { useChatsStore } from '../../stores/chatsStore'
import type { Chat } from '../../../shared/types'
import { openChat } from './openChat'

const seed = (chats: Chat[]) => useChatsStore.setState({ chatsByRoot: { '/repo': chats }, loadedRoots: { '/repo': true } })
const chat = (patch: Partial<Chat> = {}): Chat => ({ id: 'c1', title: 'Chat', createdAt: 1, updatedAt: 1, sessionFile: '/repo/s.jsonl', ...patch })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.revealPanel.mockResolvedValue(true)
  mocks.createSeededChatPanel.mockReturnValue('new-panel')
  mocks.canvasId.mockReturnValue('canvas-1')
  mocks.active.mockReturnValue(undefined)
})

test('brings an open chat into view instead of opening a second window', async () => {
  seed([chat({ hostPanelId: 'p1' })])
  await expect(openChat('ws', '/repo', 'c1')).resolves.toBe('p1')
  expect(mocks.revealPanel).toHaveBeenCalledWith('ws', 'p1', { retry: true, chatId: 'c1' })
  expect(mocks.createSeededChatPanel).not.toHaveBeenCalled()
})

test('opens a closed chat in a new Pi window on the canvas, holding just that chat', async () => {
  seed([chat()])
  await expect(openChat('ws', '/repo', 'c1')).resolves.toBe('new-panel')
  expect(mocks.createSeededChatPanel).toHaveBeenCalledWith('ws', { chatId: 'c1', rootPath: '/repo' }, undefined, { target: 'canvas', canvasPanelId: 'canvas-1' })
  expect(mocks.revealPanel).toHaveBeenCalledWith('ws', 'new-panel', { retry: true })
  expect(mocks.setPanelReopenedReadOnly).not.toHaveBeenCalled()
})

test('opens as a tab when there is no canvas, or when asked for a tab', async () => {
  seed([chat()])
  mocks.canvasId.mockReturnValue(null)
  await openChat('ws', '/repo', 'c1')
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'dock', zone: 'center' })
  mocks.canvasId.mockReturnValue('canvas-1')
  await openChat('ws', '/repo', 'c1', { asTab: true })
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'dock', zone: 'center' })
})

test('opens a new window when the saved window is gone', async () => {
  seed([chat({ hostPanelId: 'gone' })])
  mocks.revealPanel.mockResolvedValueOnce(false)
  await expect(openChat('ws', '/repo', 'c1')).resolves.toBe('new-panel')
})

test('reopens a worker read-only until Continue', async () => {
  seed([chat({ workerManaged: true })])
  await openChat('ws', '/repo', 'c1')
  expect(mocks.setPanelReopenedReadOnly).toHaveBeenCalledWith('ws', 'new-panel', true)
})

test('does nothing for a chat that no longer exists', async () => {
  seed([])
  await expect(openChat('ws', '/repo', 'c1')).resolves.toBeNull()
  expect(mocks.createSeededChatPanel).not.toHaveBeenCalled()
})

test('follows what is in view: the canvas in view, or a tab next to the tab in view', async () => {
  seed([chat()])
  mocks.active.mockReturnValue({ target: 'canvas', canvasPanelId: 'canvas-2' })
  await openChat('ws', '/repo', 'c1')
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'canvas', canvasPanelId: 'canvas-2' })
  mocks.active.mockReturnValue({ target: 'dock', zone: 'center', stackId: 's1' })
  await openChat('ws', '/repo', 'c1')
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'dock', zone: 'center', stackId: 's1' })
  // Option-click with a canvas in view still opens a tab.
  mocks.active.mockReturnValue({ target: 'canvas', canvasPanelId: 'canvas-2' })
  await openChat('ws', '/repo', 'c1', { asTab: true })
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'dock', zone: 'center' })
})

test('Open on canvas uses the canvas even while a tab is in view', async () => {
  seed([chat()])
  mocks.active.mockReturnValue({ target: 'dock', zone: 'center', stackId: 's1' })
  await openChat('ws', '/repo', 'c1', { where: 'canvas' })
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'canvas', canvasPanelId: 'canvas-1' })
  // A click with a tab in view opens a tab next to it.
  await openChat('ws', '/repo', 'c1')
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'dock', zone: 'center', stackId: 's1' })
})

test('Open on canvas keeps the canvas in view when one is', async () => {
  seed([chat()])
  mocks.active.mockReturnValue({ target: 'canvas', canvasPanelId: 'canvas-2' })
  await openChat('ws', '/repo', 'c1', { where: 'canvas' })
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'canvas', canvasPanelId: 'canvas-2' })
})

test('Open on canvas with no canvas falls back to a tab', async () => {
  seed([chat()])
  mocks.canvasId.mockReturnValue(null)
  await openChat('ws', '/repo', 'c1', { where: 'canvas' })
  expect(mocks.createSeededChatPanel).toHaveBeenLastCalledWith('ws', expect.anything(), undefined, { target: 'dock', zone: 'center' })
})

// Voice Chats in Nav REQ-006 c1/c2, INV-01.
const voice = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const

test('T-U-1A.2.01 a voice conversation opens in the Voice view and becomes the watched one, never in a window — asked as a tab, on a canvas or at a placement alike', async () => {
  seed([chat({ voice })])
  for (const options of [{}, { asTab: true }, { where: 'canvas' as const }, { where: 'tab' as const }, { placement: { target: 'dock' as const, zone: 'center' as const } }]) {
    mocks.openVoiceView.mockClear(); mocks.openConversation.mockClear()
    await expect(openChat('ws', '/repo', 'c1', options), JSON.stringify(options)).resolves.toBeNull()
    expect(mocks.openVoiceView).toHaveBeenCalledExactlyOnceWith()
    expect(mocks.openConversation).toHaveBeenCalledWith('ws', '/repo', 'c1', 'nav')
  }
  expect(mocks.createSeededChatPanel).not.toHaveBeenCalled()
  expect(mocks.revealPanel).not.toHaveBeenCalled()
  expect(useChatsStore.getState().getChat('/repo', 'c1')!.hostPanelId).toBeUndefined()
})

test('a voice conversation whose record wrongly names a window is still shown in the Voice view, and that window is not revealed', async () => {
  seed([chat({ voice, hostPanelId: 'stale-panel' })])
  await expect(openChat('ws', '/repo', 'c1')).resolves.toBeNull()
  expect(mocks.revealPanel).not.toHaveBeenCalled()
  expect(mocks.openConversation).toHaveBeenCalledWith('ws', '/repo', 'c1', 'nav')
})

test('a typed chat never opens the Voice view', async () => {
  seed([chat()])
  await openChat('ws', '/repo', 'c1')
  expect(mocks.openVoiceView).not.toHaveBeenCalled()
  expect(mocks.openConversation).not.toHaveBeenCalled()
})

// Requirement: REQ-008 AC3: A quick chat link shall open a read-only preview beside its current owner or independently.
test('T-I-25.1.23 quick chat links follow the subject and never create agent windows', async () => {
  const { useQuickPreview } = await import('../../../agent/renderer/QuickOutcomeLines')
  const stat = vi.fn<() => Promise<{isDirectory: boolean}>>().mockResolvedValue({isDirectory: false})
  const previous = window.electronAPI
  Object.assign(window, {electronAPI: {fsStat: stat}})
  const panels = { note: { filePath: '/repo/note.md' }, 'canvas-1': { type: 'canvas' } }
  mocks.workspaces = [{ id: 'ws', panels }]
  seed([chat({ quick: true, archivedAt: 4, quickOriginPanelId: 'old',
    quickSubject: { kind: 'file', id: '/repo/note.md', name: 'note.md' } })])
  try {
    await expect(openChat('ws', '/repo', 'c1')).resolves.toBe('note')
    expect(useQuickPreview.getState().note).toMatchObject({ id: 'c1', alone: false })
    stat.mockRejectedValueOnce(Object.assign(new Error('Gone'), {code: 'ENOENT'}))
    await expect(openChat('ws', '/repo', 'c1')).resolves.toBe('canvas-1')
    expect(useQuickPreview.getState()['canvas-1']).toMatchObject({ id: 'c1', alone: true })
    mocks.workspaces = [{ id: 'ws', panels: { 'canvas-1': panels['canvas-1'] } }]
    await expect(openChat('ws', '/repo', 'c1')).resolves.toBe('canvas-1')
    expect(useQuickPreview.getState()['canvas-1']).toMatchObject({ id: 'c1', alone: true })
    expect(mocks.createSeededChatPanel).not.toHaveBeenCalled()
  } finally {
    Object.assign(window, {electronAPI: previous})
    useQuickPreview.setState({}, true)
    mocks.workspaces = []
  }
})
