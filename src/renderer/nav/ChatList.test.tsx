// @vitest-environment jsdom
// Chat list — navigation, keyboard controls and archived conversations
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plans: chat-search §4.3, voice-chats-in-nav §4, provenance-foundations §4.5.2
// NO-TRACE: Legacy navigation interactions have no assigned case IDs.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'

const mocks = vi.hoisted(() => ({
  openChat: vi.fn(async () => 'p'), canvas: vi.fn<() => string | null>(() => 'canvas-1'),
  runVoiceAction: vi.fn(async (_action: string) => {}), openConversation: vi.fn(),
  recording: { value: null as null | { mode: 'new' | 'continue'; chatId: string | null; seconds: number } },
}))
vi.mock('../../agent/renderer/voice/stackActions', async (original) => ({ ...await original<Record<string, unknown>>(), openConversation: mocks.openConversation }))
vi.mock('./voiceRecording', async (original) => ({ ...await original<Record<string, unknown>>(), useNavVoiceRecording: () => mocks.recording.value }))
vi.mock('../voice/voiceRuntime', async (original) => ({ ...await original<Record<string, unknown>>(), runVoiceAction: mocks.runVoiceAction }))
vi.mock('../lib/agent/openChat', () => ({ openChat: mocks.openChat }))
vi.mock('../lib/workspace/canvasAccess', () => ({ getPreferredWorkspaceCanvasPanelId: mocks.canvas }))
vi.mock('../dialogs/SpawnWorkersDialog', () => ({ SpawnWorkersDialog: ({ panelId }: { panelId?: string }) => <div data-stub="spawn" data-panel={panelId ?? ''} /> }))

import type { Chat } from '../../shared/types'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { useChatsStore } from '../stores/chatsStore'
import { useUIStore } from '../stores/uiStore'
import { useChatDragState } from '../drag/chatDragState'
import { CHAT_DRAG_MIME } from '../drag/fileDragPayload'
import { ChatList } from './ChatList'
import { detectShortcutPlatform, platformKeyLabel, resolveShortcuts } from '../../shared/shortcutPlatform'
import { useNavStore } from './navStore'
import { DEFAULT_NAV_SIDEBAR } from '../../shared/navSidebar'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import type { AgentOverview } from '../../shared/agentOverview'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const ROOT = '/repo'
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...patch })
const worker = (id: string, parent: string): Chat => chat(id, { workerIdentity: { actorId: `${id}-actor`, parentActorId: `cate-agent:ws:cate-direct:${parent}` } as Chat['workerIdentity'] })
const showContextMenu = vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>()
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const row = (id: string) => $(`[data-chat-row="${id}"]`)!
const fire = (el: Element, event: Event) => act(() => { el.dispatchEvent(event) })
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => fire(el, new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }))
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

function seed(chats: Chat[]) {
  useChatsStore.setState({ chatsByRoot: { [ROOT]: chats }, loadedRoots: { [ROOT]: true } })
  act(() => root.render(<ChatList workspaceId="ws" rootPath={ROOT} query="" />))
}
function typeInto(input: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function dataTransfer() {
  const data: Record<string, string> = {}
  return { data, setData: (type: string, value: string) => { data[type] = value }, getData: (type: string) => data[type] ?? '', types: [] as string[], effectAllowed: '', dropEffect: '' }
}
function dragEvent(type: string, transfer: ReturnType<typeof dataTransfer>, clientY = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown; clientY: number }
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  Object.defineProperty(event, 'clientY', { value: clientY })
  return event
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.canvas.mockReturnValue('canvas-1')
  showContextMenu.mockResolvedValue(null)
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    showContextMenu, projectChatsSave: vi.fn(), actorList: vi.fn(async () => [{ displayName: 'Agent' }]), agentSetGoal: vi.fn(async (_id: string, goal: string) => { if (!goal.trim()) throw new Error('A goal must be 1–110 characters.'); return { ok: true, previous: null } }), pauseSet: vi.fn(async () => ({ workspace: false, teams: [], actors: [] })),
  }
  useChatDragState.getState().clear()
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: {} }, loaded: true })
  useCateAgentStore.setState({ byWs: {} })
  useUIStore.setState({ activeRightSidebarView: 'cateAgent', rightSidebarHidden: false })
  mocks.recording.value = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  // Rename restores row focus on the next frame. Drain that owned callback
  // before another test mounts the same chat ids in this host document.
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  act(() => root.unmount())
  host.remove()
})

describe('archived chats', () => {
  // Requirement: REQ-018 AC1: The sidebar shall show Archived only when an archived chat other than a quick chat exists.
  it('T-U-25.2.02 Archived appears for an archived conversation even when no active chats remain', () => {
    const entry = { name: 'Archived' }
    seed([chat('live')])
    expect(screen.queryByRole('button', entry)).not.toBeInTheDocument()
    act(() => useChatsStore.setState({ chatsByRoot: { [ROOT]: [chat('quick', { quick: true, archivedAt: 5 })] } }))
    expect(screen.queryByRole('button', entry)).not.toBeInTheDocument()
    act(() => useChatsStore.setState({ chatsByRoot: { [ROOT]: [chat('saved', { archivedAt: 6 })] } }))
    expect(screen.getByRole('button', entry)).toBeVisible()
  })

  // Requirement: REQ-018 AC2: The list shall show one row per archived conversation, newest archive first, excluding quick chats.
  it('T-U-25.2.03 archive time orders the rows independently of message time and pinning', async () => {
    const user = userEvent.setup()
    seed([
      chat('older', { archivedAt: 400, lastMessageAt: 300, pinned: true }),
      chat('live'),
      chat('quick', { quick: true, archivedAt: 600 }),
      chat('newer', { archivedAt: 500, lastMessageAt: 100 }),
    ])
    const entry = screen.getByRole('button', { name: 'Archived' })
    await user.click(entry)
    const rows = within(screen.getByTestId('archived-list')).getAllByTestId(/^archived-row-/)
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByRole('button', { name: 'Chat newer' })).toHaveFocus()
    expect(within(rows[1]).getByRole('button', { name: 'Chat older' })).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('archived-list')).not.toBeInTheDocument()
    expect(entry).toHaveFocus()
  })
})

describe('private chats', () => {
  it('T-U-033 a private chat shows the lock; a shared one does not', async () => {
    seed([chat('a', { private: true }), chat('b')])
    await flush()
    expect(row('a').querySelector('[data-chat-private]')).not.toBeNull()
    expect(row('b').querySelector('[data-chat-private]')).toBeNull()
  })
})

describe('row menu', () => {
  it('right-click shows the chat menu; a worker-holding chat offers Pause team', async () => {
    seed([chat('a'), worker('w', 'a')])
    fire(row('a'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    const ids = showContextMenu.mock.calls[0][0].map(item => item.id).filter(Boolean)
    expect(ids).toStrictEqual(['open-canvas', 'open-tab', 'rename', 'pin', 'make-private', 'spawn', 'pause-team', 'archive', 'delete'])
  })

  it('Shift-F10 and the context-menu key open the menu from the keyboard', async () => {
    seed([chat('a')])
    key(row('a'), 'F10', { shiftKey: true })
    key(row('a'), 'ContextMenu')
    await flush()
    expect(showContextMenu).toHaveBeenCalledTimes(2)
  })

  it('disables Open on canvas when the workspace has no canvas', async () => {
    mocks.canvas.mockReturnValue(null)
    seed([chat('a')])
    fire(row('a'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    expect(showContextMenu.mock.calls[0][0].find(item => item.id === 'open-canvas')?.enabled).toBe(false)
  })

  it('Spawn workers opens the dialog placed beside the chat window', async () => {
    showContextMenu.mockResolvedValue('spawn')
    seed([chat('a', { hostPanelId: 'pi-1' })])
    fire(row('a'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    expect($('[data-stub="spawn"]')?.getAttribute('data-panel')).toBe('pi-1')
  })
})

describe('rename', () => {
  async function startRename(id: string) {
    showContextMenu.mockResolvedValue('rename')
    fire(row(id), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    for (let i = 0; i < 20 && !$('[data-chat-rename]'); i++) await flush()
    return $<HTMLInputElement>('[data-chat-rename]')!
  }

  it('Return saves the new title', async () => {
    seed([chat('a')])
    const input = await startRename('a')
    expect(document.activeElement).toBe(input)
    typeInto(input, 'Renamed')
    key(input, 'Enter')
    await flush()
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.goal).toBe('Renamed')
    expect($('[data-chat-rename]')).toBeNull()
  })

  it('Escape keeps the old title, and the blur that follows saves nothing', async () => {
    seed([chat('a')])
    const input = await startRename('a')
    typeInto(input, 'Discarded')
    key(input, 'Escape')
    act(() => { input.dispatchEvent(new FocusEvent('blur')) })
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.title).toBe('Chat a')
  })

  it('clicking away saves; a blank title keeps the old one', async () => {
    seed([chat('a'), chat('b')])
    let input = await startRename('a')
    typeInto(input, 'Saved on blur')
    act(() => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    await flush()
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.goal).toBe('Saved on blur')
    input = await startRename('b')
    typeInto(input, '   ')
    key(input, 'Enter')
    expect(useChatsStore.getState().getChat(ROOT, 'b')?.title).toBe('Chat b')
  })

  it('typing in the field does not open the chat or move focus', async () => {
    seed([chat('a')])
    const input = await startRename('a')
    key(input, 'ArrowDown')
    key(input, 'Enter')
    expect(mocks.openChat).not.toHaveBeenCalled()
  })
})

describe('keyboard', () => {
  it('Up and Down move between rows; Right and Left show and hide workers', () => {
    seed([chat('a', { lastMessageAt: 3 }), chat('b', { lastMessageAt: 2 }), worker('w', 'b')])
    row('a').focus()
    key(row('a'), 'ArrowDown')
    expect(document.activeElement).toBe(row('b'))
    key(row('b'), 'ArrowRight')
    expect(row('w')).toBeTruthy()
    expect(row('b').getAttribute('aria-expanded')).toBe('true')
    key(row('b'), 'ArrowDown')
    expect(document.activeElement).toBe(row('w'))
    key(row('w'), 'ArrowUp')
    key(row('b'), 'ArrowLeft')
    expect($('[data-chat-row="w"]')).toBeNull()
  })

  it('Return opens, Option-Return opens as a tab', () => {
    seed([chat('a')])
    key(row('a'), 'Enter')
    key(row('a'), 'Enter', { altKey: true })
    expect(mocks.openChat).toHaveBeenNthCalledWith(1, 'ws', ROOT, 'a', { asTab: false })
    expect(mocks.openChat).toHaveBeenNthCalledWith(2, 'ws', ROOT, 'a', { asTab: true })
  })
})

describe('drag', () => {
  it('a row drag carries the chat, from the window that shows it', () => {
    seed([chat('a', { hostPanelId: 'pi-1' })])
    const transfer = dataTransfer()
    fire(row('a'), dragEvent('dragstart', transfer))
    expect(JSON.parse(transfer.data[CHAT_DRAG_MIME])).toStrictEqual({ chatId: 'a', rootPath: ROOT })
    expect(useChatDragState.getState().active).toMatchObject({ rootPath: ROOT, sourceHostPanelId: 'pi-1' })
    fire(row('a'), dragEvent('dragend', transfer))
    expect(useChatDragState.getState().active).toBeNull()
  })

  it('dropping a pin on another pin moves it to that slot', () => {
    seed([chat('p0', { pinned: true, pinOrder: 0 }), chat('p1', { pinned: true, pinOrder: 1 }), chat('p2', { pinned: true, pinOrder: 2 })])
    const transfer = dataTransfer()
    fire(row('p2'), dragEvent('dragstart', transfer))
    // jsdom rows have no height: a point below the top is the lower half, "after".
    fire(row('p0'), dragEvent('dragover', transfer, 1))
    expect($('[data-pin-drop]')?.getAttribute('data-pin-drop')).toBe('after')
    fire(row('p0'), dragEvent('drop', transfer, 1))
    const order = useChatsStore.getState().getChats(ROOT).filter(c => c.pinned).sort((x, y) => x.pinOrder! - y.pinOrder!).map(c => c.id)
    expect(order).toStrictEqual(['p0', 'p2', 'p1'])
    expect($('[data-pin-drop]')).toBeNull()
    // The upper half drops before.
    fire(row('p1'), dragEvent('dragstart', transfer))
    fire(row('p0'), dragEvent('drop', transfer, 0))
    expect(useChatsStore.getState().getChat(ROOT, 'p1')?.pinOrder).toBe(0)
  })

  it('a recent dropped on a pin, or a pin on itself, changes nothing', () => {
    seed([chat('p0', { pinned: true, pinOrder: 0 }), chat('p1', { pinned: true, pinOrder: 1 }), chat('r')])
    const transfer = dataTransfer()
    fire(row('r'), dragEvent('dragstart', transfer))
    const over = dragEvent('dragover', transfer)
    fire(row('p0'), over)
    expect(over.defaultPrevented).toBe(false)
    fire(row('p0'), dragEvent('drop', transfer))
    fire(row('p1'), dragEvent('dragstart', transfer))
    fire(row('p1'), dragEvent('drop', transfer))
    expect(useChatsStore.getState().getChat(ROOT, 'r')?.pinned).toBeFalsy()
    expect(useChatsStore.getState().getChat(ROOT, 'p1')?.pinOrder).toBe(1)
  })
})

describe("the old tree's actions", () => {
  const status = (id: string, value: string) => ({ actor: { id, name: id, host: 'pi', workspaceId: 'ws', panelId: '' }, status: value, subAgents: [] }) as never

  it('a worker row menu offers Pause worker, and a paused worker shows "Paused"', async () => {
    const { usePauseStore } = await import('../stores/pauseStore')
    usePauseStore.setState({ workspaces: { ws: { workspace: false, teams: [], actors: [] } } })
    seed([chat('a'), worker('w', 'a')])
    key(row('a'), 'ArrowRight')
    expect($('[data-chat-row="w"] [data-chat-paused]')).toBeNull()
    fire(row('w'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    expect(showContextMenu.mock.calls[0][0].map(item => item.id).filter(Boolean)).toStrictEqual(['open-canvas', 'open-tab', 'rename', 'pause-worker', 'delete'])
    act(() => usePauseStore.setState({ workspaces: { ws: { workspace: false, teams: [], actors: ['w-actor'] } } }))
    expect($('[data-chat-row="w"] [data-chat-paused]')?.textContent).toBe('Paused')
    fire(row('w'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    expect(showContextMenu.mock.calls[1][0].find(item => item.id === 'resume-worker')?.enabled).toBe(true)
    // Held by a paused team: Resume worker is there but disabled.
    act(() => usePauseStore.setState({ workspaces: { ws: { workspace: false, teams: ['cate-agent:ws:cate-direct:a'], actors: [] } } }))
    fire(row('w'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    expect(showContextMenu.mock.calls[2][0].find(item => item.id === 'resume-worker')?.enabled).toBe(false)
    usePauseStore.setState({ workspaces: {} })
  })

  it('the "needs you" chip has a Dismiss button that dismisses the waiting chats without opening the row', async () => {
    const { useAgentOverviewStore } = await import('../stores/agentOverviewStore')
    const needsYouDismiss = vi.fn(async () => ({ seen: ['q'], failed: [] }))
    Object.assign(window.electronAPI, { needsYouDismiss })
    useAgentOverviewStore.setState({ workspaces: { ws: [status('cate-agent:ws:cate-direct:a', 'idle'), status('w-actor', 'needs-input')] } })
    seed([chat('a'), worker('w', 'a')])
    const dismiss = $<HTMLButtonElement>('[data-chat-row="a"] [data-needs-you-dismiss]')!
    expect(dismiss.getAttribute('aria-label')).toBe('Dismiss')
    await act(async () => { dismiss.click(); await Promise.resolve() })
    expect(needsYouDismiss).toHaveBeenCalledTimes(1)
    expect(needsYouDismiss).toHaveBeenCalledWith({ actorId: 'w-actor', workspaceId: 'ws' })
    expect(mocks.openChat).not.toHaveBeenCalled()
    // Return on the button belongs to the button, not the row.
    key(dismiss, 'Enter')
    expect(mocks.openChat).not.toHaveBeenCalled()
    useAgentOverviewStore.setState({ workspaces: {} })
  })

  it('a row without "needs you" has no Dismiss button', () => {
    seed([chat('a')])
    expect($('[data-needs-you-dismiss]')).toBeNull()
  })

  it('a failed dismiss shows a notice and leaves the row', async () => {
    const { useAgentOverviewStore } = await import('../stores/agentOverviewStore')
    Object.assign(window.electronAPI, { needsYouDismiss: vi.fn(async () => { throw new Error('offline') }) })
    useAgentOverviewStore.setState({ workspaces: { ws: [status('cate-agent:ws:cate-direct:a', 'needs-input')] } })
    seed([chat('a')])
    await act(async () => { $<HTMLButtonElement>('[data-needs-you-dismiss]')!.click(); await new Promise(r => setTimeout(r, 0)) })
    expect(row('a')).toBeTruthy()
    useAgentOverviewStore.setState({ workspaces: {} })
  })

  it('Rename changes the goal without renaming the agent', async () => {
    const { useAgentOverviewStore } = await import('../stores/agentOverviewStore')
    const actorRename = vi.fn(async () => undefined)
    Object.assign(window.electronAPI, { actorRename })
    useAgentOverviewStore.setState({ workspaces: { ws: [status('cate-agent:ws:cate-direct:a', 'idle')] } })
    seed([chat('a')])
    showContextMenu.mockResolvedValue('rename')
    fire(row('a'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    for (let i = 0; i < 20 && !$('[data-chat-rename]'); i++) await flush()
    const input = $<HTMLInputElement>('[data-chat-rename]')!
    typeInto(input, 'Planner')
    key(input, 'Enter')
    await flush()
    expect(actorRename).not.toHaveBeenCalled()
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.goal).toBe('Planner')
    useAgentOverviewStore.setState({ workspaces: {} })
  })
})

test('a "needs you" row shows no hover time, so a narrow sidebar keeps room for the name', async () => {
  const { useAgentOverviewStore } = await import('../stores/agentOverviewStore')
  useAgentOverviewStore.setState({ workspaces: { ws: [{ actor: { id: 'cate-agent:ws:cate-direct:a', name: 'a', host: 'pi', workspaceId: 'ws', panelId: '' }, status: 'needs-input', subAgents: [] } as never] } })
  seed([chat('a'), chat('b')])
  expect($('[data-chat-row="a"] [data-chat-time]')).toBeNull()
  expect($('[data-chat-row="b"] [data-chat-time]')).not.toBeNull()
  expect($('[data-chat-row="a"] [data-chat-title]')!.className).toContain('min-w-[50px]')
  useAgentOverviewStore.setState({ workspaces: {} })
})

test('a workspace with no folder yet never says "Loading chats…"', async () => {
  vi.useFakeTimers()
  try {
    useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
    act(() => root.render(<ChatList workspaceId="ws" rootPath="" query="" />))
    act(() => { vi.advanceTimersByTime(1000) })
    expect($('[data-nav-chats-loading]')).toBeNull()
    expect($('[data-nav-chats]')!.getAttribute('aria-busy')).toBe('false')
    // Instead it says what to do, with a link that opens the folder picker for this workspace.
    expect($('[data-nav-chats-empty]')).toBeNull()
    const prompt = $('[data-nav-chats-no-folder]')!
    expect(prompt.textContent).toBe('Choose the folder this workspace covers to start. Choose folder…')
    const pick = vi.fn(async () => '/picked')
    const setRoot = vi.fn(async () => true)
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = { ...window.electronAPI, openFolderDialog: pick }
    const { useAppStore } = await import('../stores/appStore')
    const original = useAppStore.getState().setWorkspaceRootPath
    useAppStore.setState({ setWorkspaceRootPath: setRoot } as never)
    try {
      await act(async () => { prompt.querySelector('button')!.click() })
      expect(pick).toHaveBeenCalledOnce()
      expect(setRoot).toHaveBeenCalledWith('ws', '/picked')
    } finally { useAppStore.setState({ setWorkspaceRootPath: original } as never) }
  } finally {
    vi.useRealTimers()
  }
})

test('a workspace with a folder shows no folder prompt', () => {
  useChatsStore.setState({ chatsByRoot: { [ROOT]: [] }, loadedRoots: { [ROOT]: true } })
  act(() => root.render(<ChatList workspaceId="ws" rootPath={ROOT} query="" />))
  expect($('[data-nav-chats-no-folder]')).toBeNull()
  expect($('[data-nav-chats-empty]')!.textContent).toBe('No chats yet')
})

test('a slow chat load says "Loading chats…" after 300 ms; a fast one shows nothing', async () => {
  vi.useFakeTimers()
  try {
    useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
    act(() => root.render(<ChatList workspaceId="ws" rootPath={ROOT} query="" />))
    act(() => { vi.advanceTimersByTime(200) })
    expect($('[data-nav-chats-loading]')).toBeNull()
    act(() => { vi.advanceTimersByTime(150) })
    expect($('[data-nav-chats-loading]')!.textContent).toBe('Loading chats…')
    act(() => useChatsStore.setState({ chatsByRoot: { [ROOT]: [chat('a')] }, loadedRoots: { [ROOT]: true } }))
    expect($('[data-nav-chats-loading]')).toBeNull()
    expect(row('a')).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

describe('voice conversations in the list (Voice Chats in Nav)', () => {
  const voiceRecord = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const
  const voice = (id: string, patch: Partial<Chat> = {}): Chat => chat(id, { voice: voiceRecord, ...patch })
  const overviewOf = (id: string, patch: Partial<AgentOverview>) => ({ actor: { id: `cate-agent:ws:cate-direct:${id}`, name: id, host: 'pi', workspaceId: 'ws', panelId: '' }, status: 'idle', ...patch }) as unknown as AgentOverview
  const watch = (id: string) => act(() => useCateAgentStore.getState().setActiveChat('ws', id))
  const group = (name: string) => [...host.querySelectorAll<HTMLElement>(`[data-nav-chat-group="${name}"] [data-chat-row]`)].map(el => el.dataset.chatRow)
  const groupBy = (grouping: 'mixed' | 'kind') => act(() => useNavStore.getState().setChatGrouping(ROOT, grouping))
  const title = (id: string) => row(id).querySelector('[data-chat-title]')!
  /** The continue control is drawn at rest (the current row), not only on hover or focus. */
  const alwaysShown = (target: HTMLElement) => { const classes = target.querySelector('[data-chat-continue]')?.className.split(' ') ?? []; return classes.includes('flex') && !classes.includes('hidden') }

  it('highlights a visible focused worker while keeping the watched Voice conversation and group state', async () => {
    seed([voice('v'), chat('parent'), { ...worker('w', 'parent'), hostPanelId: 'worker-panel' }])
    watch('v')
    key(row('parent'), 'ArrowLeft')
    act(() => root.render(<ChatList workspaceId="ws" rootPath={ROOT} query="" activeAgentPanelId="worker-panel" />))
    expect(row('parent').getAttribute('aria-expanded')).toBe('false')
    expect($('[data-chat-row="w"]')).toBeNull()
    key(row('parent'), 'ArrowRight')
    expect(row('w').getAttribute('aria-current')).toBe('true')
    expect(row('w').classList.contains('bg-surface-selected')).toBe(true)
    expect(row('w').hasAttribute('data-chat-current')).toBe(false)
    expect(row('parent').hasAttribute('aria-current')).toBe(false)
    expect(alwaysShown(row('v'))).toBe(true)
  })

  it('T-U-1A.1.04 a voice conversation still on its placeholder reads "New conversation"; with a goal it reads the goal', async () => {
    seed([voice('fresh', { title: 'New conversation', titleIsDefault: true }), voice('kept', { title: 'Split Beta feedback triage' }), voice('live', { title: 'New conversation', titleIsDefault: true })])
    act(() => useAgentOverviewStore.setState({ workspaces: { ws: [overviewOf('live', { goal: 'Find competitor pricing pages' })] } }))
    await flush()
    expect(title('fresh').textContent).toBe('New conversation')
    expect(title('kept').textContent).toBe('Split Beta feedback triage')
    expect(title('live').textContent).toBe('Find competitor pricing pages')
    act(() => useAgentOverviewStore.setState({ workspaces: {} }))
  })

  it('T-U-1A.1.05 in the mixed list a voice row that is not current has the microphone mark at its right edge, a typed row none, and nothing but the status slot comes before either title', async () => {
    seed([voice('v'), chat('t')])
    await flush()
    expect(row('v').dataset.chatKind).toBe('voice')
    expect(row('t').dataset.chatKind).toBe('typed')
    expect(row('v').querySelector('[data-chat-voice-slot] [data-chat-voice-marker]')).not.toBeNull()
    expect(row('t').querySelector('[data-chat-voice-slot]')).toBeNull()
    expect(row('t').querySelector('[data-chat-voice-marker]')).toBeNull()
    // The title is the second child in both rows: only the status slot precedes it.
    for (const id of ['v', 't']) {
      const children = [...row(id).children]
      expect(children.indexOf(title(id)), id).toBe(1)
      expect(children[0].querySelector('svg'), id).toBeNull()
    }
    // The mark is the row's last child, so it sits at the right edge.
    expect(row('v').lastElementChild!.hasAttribute('data-chat-voice-slot')).toBe(true)
  })

  it('T-U-1A.1.06 a working voice conversation shows the working dot; one asking shows "needs you", and its dismiss works as on a typed row', async () => {
    const needsYouDismiss = vi.fn(async () => ({ seen: ['q'], failed: [] }))
    Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, { needsYouDismiss })
    seed([voice('busy'), voice('asks')])
    act(() => useAgentOverviewStore.setState({ workspaces: { ws: [overviewOf('busy', { status: 'working' }), overviewOf('asks', { status: 'needs-input' })] } }))
    await flush()
    expect(row('busy').querySelector('[data-chat-tone="working"]')).not.toBeNull()
    expect(row('asks').querySelector('[data-chat-tone="needs-you"]')).not.toBeNull()
    expect(row('asks').querySelector('[data-needs-you]')).not.toBeNull()
    fire(row('asks').querySelector('[data-needs-you-dismiss]')!, new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(needsYouDismiss).toHaveBeenCalledWith({ actorId: 'cate-agent:ws:cate-direct:asks', workspaceId: 'ws' })
    // Dismissing is not opening.
    expect(mocks.openChat).not.toHaveBeenCalled()
    act(() => useAgentOverviewStore.setState({ workspaces: {} }))
  })

  it('T-U-1A.1.14 grouped by kind, a group with no rows has no heading', async () => {
    seed([chat('t')])
    groupBy('kind')
    await flush()
    expect(host.querySelector('[data-nav-chat-group="voice"]')).toBeNull()
    expect(group('typed')).toStrictEqual(['t'])
    seed([voice('v')])
    await flush()
    expect(host.querySelector('[data-nav-chat-group="typed"]')).toBeNull()
    expect(group('voice')).toStrictEqual(['v'])
  })

  it('T-U-1A.1.15 grouped by kind, pinned rows carry a pin, voice rows carry no microphone mark, and there is no Pinned or Recents heading', async () => {
    seed([voice('v', { lastMessageAt: 5 }), voice('v-pin', { pinned: true, pinOrder: 0 }), chat('t'), chat('t-pin', { pinned: true, pinOrder: 1 })])
    groupBy('kind')
    await flush()
    expect(group('voice')).toStrictEqual(['v-pin', 'v'])
    expect(group('typed')).toStrictEqual(['t-pin', 't'])
    expect(host.querySelector('[data-nav-chat-group="pinned"]')).toBeNull()
    expect(host.querySelector('[data-nav-chat-group="recents"]')).toBeNull()
    expect(row('v-pin').querySelector('[data-chat-pin]')).not.toBeNull()
    expect(row('t-pin').querySelector('[data-chat-pin]')).not.toBeNull()
    expect(row('v').querySelector('[data-chat-pin]')).toBeNull()
    expect(host.querySelector('[data-chat-voice-marker]')).toBeNull()
    // Back to mixed: the headings and the mark return, the pins go.
    groupBy('mixed')
    await flush()
    expect(group('pinned')).toStrictEqual(['v-pin', 't-pin'])
    expect(host.querySelector('[data-chat-pin]')).toBeNull()
    expect(row('v').querySelector('[data-chat-voice-marker]')).not.toBeNull()
  })

  it('T-U-1A.1.21 the current conversation\'s row is highlighted and shows its continue control without changing the order', async () => {
    seed([voice('a', { lastMessageAt: 9 }), voice('b', { lastMessageAt: 1 }), chat('t', { lastMessageAt: 5 })])
    watch('b')
    await flush()
    expect(group('recents')).toStrictEqual(['a', 't', 'b'])
    expect(row('b').dataset.chatCurrent).toBe('true')
    expect(row('b').getAttribute('aria-current')).toBe('true')
    expect(row('b').className).toContain('bg-surface-selected')
    expect(alwaysShown(row('b'))).toBe(true)
    expect(row('b').querySelector('[data-chat-voice-marker]')).toBeNull()
    expect(row('a').dataset.chatCurrent).toBeUndefined()
    expect(alwaysShown(row('a'))).toBe(false)
    watch('a')
    await flush()
    expect(group('recents')).toStrictEqual(['a', 't', 'b'])
    expect(row('a').dataset.chatCurrent).toBe('true')
    expect(alwaysShown(row('a'))).toBe(true)
    expect(alwaysShown(row('b'))).toBe(false)
    expect(row('b').dataset.chatCurrent).toBeUndefined()
    expect(row('b').querySelector('[data-chat-voice-marker]')).not.toBeNull()
    // Nothing watched: no row is marked.
    watch('')
    await flush()
    expect(host.querySelector('[data-chat-current]')).toBeNull()
    expect([...host.querySelectorAll<HTMLElement>('[data-chat-row]')].some(alwaysShown)).toBe(false)
  })

  it('shows the watched conversation only while the Voice view is visible', async () => {
    seed([voice('a'), voice('b')])
    watch('a')
    await flush()
    expect(row('a').dataset.chatCurrent).toBe('true')
    for (const state of [
      { rightSidebarHidden: true, activeRightSidebarView: 'cateAgent' as const },
      { rightSidebarHidden: false, activeRightSidebarView: null },
      { rightSidebarHidden: false, activeRightSidebarView: 'git' as const },
    ]) {
      act(() => useUIStore.setState(state))
      expect(host.querySelector('[data-chat-current]')).toBeNull()
      expect(row('a').getAttribute('aria-current')).toBeNull()
    }
    fire(row('a').querySelector<HTMLElement>('[data-chat-continue]')!, new MouseEvent('click', { bubbles: true }))
    expect(mocks.openConversation).not.toHaveBeenCalled()
    expect(mocks.runVoiceAction).toHaveBeenCalledWith('voiceContinue')
    act(() => useUIStore.setState({ activeRightSidebarView: 'cateAgent' }))
    expect(row('a').dataset.chatCurrent).toBe('true')
    watch('')
    expect(host.querySelector('[data-chat-current]')).toBeNull()
  })

  it('the current row\'s continue control runs the continue key\'s action, without opening the row or taking focus', async () => {
    seed([voice('a')])
    watch('a')
    await flush()
    const control = row('a').querySelector<HTMLElement>('[data-chat-continue]')!
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    fire(control, down)
    expect(down.defaultPrevented).toBe(true)
    fire(control, new MouseEvent('click', { bubbles: true }))
    expect(mocks.runVoiceAction).toHaveBeenCalledTimes(1)
    expect(mocks.runVoiceAction).toHaveBeenCalledWith('voiceContinue')
    expect(mocks.openChat).not.toHaveBeenCalled()
  })

  it('every way of activating a voice row — click, Enter, Option-click, Option-Enter — asks for the chat to be opened, which shows a voice conversation in the Voice view (openChat, T-U-1A.2.01)', async () => {
    seed([voice('v')])
    await flush()
    const opens = [
      () => fire(row('v'), new MouseEvent('click', { bubbles: true })),
      () => key(row('v'), 'Enter'),
      () => fire(row('v'), new MouseEvent('click', { bubbles: true, altKey: true })),
      () => key(row('v'), 'Enter', { altKey: true }),
    ]
    for (const open of opens) {
      mocks.openChat.mockClear()
      open()
      expect(mocks.openChat).toHaveBeenCalledTimes(1)
      expect(mocks.openChat.mock.calls[0].slice(0, 3)).toStrictEqual(['ws', ROOT, 'v'])
    }
  })

  it('T-U-1A.2.02 a typed row still opens its window, as a tab on Option-click', async () => {
    seed([chat('t')])
    await flush()
    fire(row('t'), new MouseEvent('click', { bubbles: true }))
    expect(mocks.openChat).toHaveBeenLastCalledWith('ws', ROOT, 't', { asTab: false })
    fire(row('t'), new MouseEvent('click', { bubbles: true, altKey: true }))
    expect(mocks.openChat).toHaveBeenLastCalledWith('ws', ROOT, 't', { asTab: true })
  })

  it('T-U-1A.2.05 an unpinned voice row does not drag; a pinned one drags only to reorder the pins, carrying no chat payload', async () => {
    seed([voice('v'), voice('v-pin', { pinned: true, pinOrder: 0 }), chat('t-pin', { pinned: true, pinOrder: 1 }), chat('t')])
    await flush()
    expect(row('v').getAttribute('draggable')).toBe('false')
    expect(row('v-pin').getAttribute('draggable')).toBe('true')
    expect(row('t').getAttribute('draggable')).toBe('true')
    const transfer = dataTransfer()
    fire(row('v-pin'), dragEvent('dragstart', transfer))
    // No chat payload: a canvas, the tab bar or an Agent window has nothing to take.
    expect(transfer.data[CHAT_DRAG_MIME]).toBeUndefined()
    expect(useChatDragState.getState().active?.chat.id).toBe('v-pin')
    // Dropped on the lower half of the other pin, it moves after it.
    vi.spyOn(row('t-pin'), 'getBoundingClientRect').mockReturnValue({ top: 0, height: 30 } as DOMRect)
    fire(row('t-pin'), dragEvent('dragover', transfer, 25))
    fire(row('t-pin'), dragEvent('drop', transfer, 25))
    const pins = useChatsStore.getState().getChats(ROOT).filter(c => c.pinned).sort((x, y) => x.pinOrder! - y.pinOrder!).map(c => c.id)
    expect(pins).toStrictEqual(['t-pin', 'v-pin'])
    // A typed row still carries the chat payload.
    const typed = dataTransfer()
    fire(row('t'), dragEvent('dragstart', typed))
    expect(typed.data[CHAT_DRAG_MIME]).toBeTruthy()
  })
})

describe('voice rows behave as rows (Voice Chats in Nav REQ-001 c7)', () => {
  const voiceRecord = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const

  it('T-U-1A.1.28 a voice row shows its last-message time on hover like a typed row, before its right-edge slot, and the arrow keys move focus onto and past it', async () => {
    seed([chat('t1', { lastMessageAt: 30 }), chat('v', { voice: voiceRecord, lastMessageAt: 20 }), chat('t2', { lastMessageAt: 10 })])
    await flush()
    const time = row('v').querySelector('[data-chat-time]')!
    expect(time).not.toBeNull()
    expect(time.className).toContain('group-hover/chat:inline')
    expect(time.textContent).toBe(row('t1').querySelector('[data-chat-time]')!.textContent)
    // The time comes before the slot, which stays last.
    expect([...row('v').children].indexOf(time)).toBeLessThan([...row('v').children].indexOf(row('v').querySelector('[data-chat-voice-slot]')!))
    act(() => row('t1').focus())
    key(row('t1'), 'ArrowDown')
    expect(document.activeElement).toBe(row('v'))
    key(row('v'), 'ArrowDown')
    expect(document.activeElement).toBe(row('t2'))
    key(row('t2'), 'ArrowUp')
    expect(document.activeElement).toBe(row('v'))
  })
})

describe('the continue control on voice rows (Voice Chats in Nav REQ-009, REQ-010)', () => {
  const voiceRecord = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const
  const voice = (id: string, patch: Partial<Chat> = {}): Chat => chat(id, { voice: voiceRecord, ...patch })
  const control = (id: string) => row(id).querySelector<HTMLButtonElement>('[data-chat-continue]')
  const classes = (id: string) => control(id)!.className.split(' ')
  const recordingNow = (value: typeof mocks.recording.value, chats: Chat[]) => { mocks.recording.value = value; seed([]); seed(chats) }
  const watch = (id: string) => act(() => useCateAgentStore.getState().setActiveChat('ws', id))

  it('T-U-1B.3.04 the control is drawn at rest on the current row, only on hover or focus within on another voice row, and never on a typed row', async () => {
    seed([voice('cur'), voice('other'), chat('t')])
    watch('cur')
    await flush()
    expect(classes('cur')).toContain('flex')
    expect(classes('cur')).not.toContain('hidden')
    expect(classes('other')).toStrictEqual(expect.arrayContaining(['hidden', 'group-hover/chat:flex', 'group-focus-within/chat:flex']))
    expect(control('other')!.getAttribute('aria-label')).toBe('Continue by voice')
    expect(control('t')).toBeNull()
    // The mark gives way where the control shows.
    expect(row('other').querySelector('[data-chat-voice-marker]')!.getAttribute('class')).toContain('group-hover/chat:hidden')
    expect(row('cur').querySelector('[data-chat-voice-marker]')).toBeNull()
    // A worker of a voice conversation is a typed row.
    seed([voice('cur'), worker('w', 'cur')])
    await flush()
    key(row('cur'), 'ArrowRight')
    expect(control('w')).toBeNull()
  })

  it('T-U-1B.3.05 on the current row the control runs the continue key\'s action alone; on another row it first makes that conversation current, then runs it; the row itself is not opened', async () => {
    const calls: string[] = []
    mocks.openConversation.mockImplementation((_ws: string, _root: string, id: string, reason: string) => { calls.push(`watch:${id}:${reason}`) })
    mocks.runVoiceAction.mockImplementation(async (action: string) => { calls.push(action) })
    seed([voice('cur'), voice('other')])
    watch('cur')
    await flush()
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    fire(control('other')!, down)
    expect(down.defaultPrevented).toBe(true)
    fire(control('cur')!, new MouseEvent('click', { bubbles: true }))
    expect(calls).toStrictEqual(['voiceContinue'])
    calls.length = 0
    fire(control('other')!, new MouseEvent('click', { bubbles: true }))
    expect(calls).toStrictEqual(['watch:other:nav', 'voiceContinue'])
    expect(mocks.openChat).not.toHaveBeenCalled()
    // Its keys are its own: Enter on the control does not open the row.
    key(control('other')!, 'Enter')
    expect(mocks.openChat).not.toHaveBeenCalled()
  })

  it('T-U-1B.3.09 while a voice row is being renamed its slot shows neither mark nor control; after the rename both are back', async () => {
    showContextMenu.mockResolvedValueOnce('rename')
    seed([voice('v'), voice('cur')])
    watch('cur')
    await flush()
    expect(control('v')).not.toBeNull()
    fire(row('v'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    expect($('[data-chat-rename]')).not.toBeNull()
    expect(row('v').querySelector('[data-chat-voice-slot]')).toBeNull()
    expect(control('v')).toBeNull()
    expect(row('v').querySelector('[data-chat-voice-marker]')).toBeNull()
    key($('[data-chat-rename]')!, 'Escape')
    await flush()
    expect(control('v')).not.toBeNull()
    expect(row('v').querySelector('[data-chat-voice-marker]')).not.toBeNull()
  })

  it('T-U-1B.3.06 while a new conversation is recorded no row has a continue control; while conversation C is continued only C has one, as Send with the time', async () => {
    const chats = [voice('c'), voice('other'), chat('t')]
    seed(chats)
    watch('other')
    await flush()
    recordingNow({ mode: 'new', chatId: null, seconds: 3 }, chats)
    expect(host.querySelector('[data-chat-continue]')).toBeNull()
    // The marks stay: they are not controls.
    expect(row('c').querySelector('[data-chat-voice-marker]')).not.toBeNull()

    recordingNow({ mode: 'continue', chatId: 'c', seconds: 7 }, chats)
    expect([...host.querySelectorAll('[data-chat-continue]')].map(el => el.closest('[data-chat-row]')!.getAttribute('data-chat-row'))).toStrictEqual(['c'])
    expect(control('c')!.getAttribute('data-voice-send')).toBe('continue')
    expect(control('c')!.getAttribute('aria-label')).toBe('Send')
    expect(control('c')!.textContent).toBe('0:07')
    expect(control('c')!.style.getPropertyValue('--voice-mode')).toBe('var(--voice-continue)')
    // Only the watched conversation is drawn as current: here another one is watched, so C has its Send and no more.
    expect(row('c').dataset.chatRecording).toBe('true')
    expect(row('c').className).not.toContain('bg-surface-selected')
    expect(row('other').dataset.chatCurrent).toBe('true')
    expect(host.querySelectorAll('[data-chat-current="true"]')).toHaveLength(1)
    // Watched and recording at once (the usual case): one row, current, with Send.
    watch('c')
    expect(row('c').className).toContain('bg-surface-selected')
    expect(control('c')!.getAttribute('data-voice-send')).toBe('continue')
    expect(host.querySelectorAll('[data-chat-current="true"]')).toHaveLength(1)
    // A click on it runs the same action: with a recording running, that sends.
    fire(control('c')!, new MouseEvent('click', { bubbles: true }))
    expect(mocks.runVoiceAction).toHaveBeenCalledWith('voiceContinue')
    expect(mocks.openConversation).not.toHaveBeenCalled()
  })

  it('T-U-1B.3.08 when the recording ends every control is at rest again', async () => {
    const chats = [voice('c'), voice('other')]
    seed(chats)
    watch('c')
    await flush()
    recordingNow({ mode: 'continue', chatId: 'c', seconds: 7 }, chats)
    expect(control('other')).toBeNull()
    recordingNow(null, chats)
    expect(control('c')!.hasAttribute('data-voice-send')).toBe(false)
    expect(control('c')!.getAttribute('aria-label')).toBe('Continue by voice')
    expect(control('c')!.textContent).toBe('')
    expect(classes('other')).toContain('hidden')
    expect(row('c').dataset.chatRecording).toBeUndefined()
  })
})

describe('the continue control: its tooltip, its focus, and a busy recorder (Voice Chats in Nav REQ-009, REQ-010)', () => {
  const voiceRecord = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const
  const voice = (id: string, patch: Partial<Chat> = {}): Chat => chat(id, { voice: voiceRecord, ...patch })
  const control = (id: string) => row(id).querySelector<HTMLButtonElement>('[data-chat-continue]')
  const watch = (id: string) => act(() => useCateAgentStore.getState().setActiveChat('ws', id))
  const recordingNow = (value: typeof mocks.recording.value, chats: Chat[]) => { mocks.recording.value = value; seed(chats) }
  const tooltipOf = async (target: Element) => {
    act(() => { target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    const tip = [...document.body.querySelectorAll<HTMLElement>('div.fixed.pointer-events-none')].at(-1)
    const read = tip ? { text: tip.textContent, key: tip.querySelector('[data-testid="tooltip-key"]')?.textContent ?? null } : null
    act(() => { target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
    return read
  }

  // Requirement: REQ-009. The continue tooltip shall show its key both at rest and while sending a recording.
  it('T-U-1B.3.12 the control\'s tooltip is "Continue Voice Conversation" with the continue key, and "Send" with the same key while its recording runs', async () => {
    const chats = [voice('c')]
    seed(chats)
    watch('c')
    await flush()
    const idle = await tooltipOf(control('c')!)
    // The continue key, not the new-conversation one.
    const platform = detectShortcutPlatform()
    expect(idle!.key).toBe(platformKeyLabel(resolveShortcuts({}, platform).voiceContinue, platform))
    expect(idle!.key).not.toBe(platformKeyLabel(resolveShortcuts({}, platform).voiceNew, platform))
    expect(idle!.text).toBe(`Continue Voice Conversation${idle!.key}`)
    recordingNow({ mode: 'continue', chatId: 'c', seconds: 2 }, chats)
    const sending = await tooltipOf(control('c')!)
    expect(sending).toStrictEqual({ text: `Send${idle!.key}`, key: idle!.key })
  })

  it('T-U-1B.3.13 a control that is taken away while it has keyboard focus hands the focus to its row; one that was not focused moves nothing', async () => {
    const chats = [voice('c'), voice('other')]
    seed(chats)
    watch('c')
    await flush()
    act(() => control('c')!.focus())
    expect(document.activeElement).toBe(control('c'))
    // The list renders again before the recording is reported (the turn is stored first): the focus is still remembered.
    seed(chats)
    seed([...chats])
    expect(document.activeElement).toBe(control('c'))
    // Another recording starts (the new-conversation key): this row's control goes.
    recordingNow({ mode: 'new', chatId: null, seconds: 1 }, chats)
    expect(control('c')).toBeNull()
    expect(document.activeElement).toBe(row('c'))
    recordingNow(null, chats)
    act(() => row('other').focus())
    recordingNow({ mode: 'new', chatId: null, seconds: 1 }, chats)
    expect(document.activeElement).toBe(row('other'))
    recordingNow(null, chats)
    // A focused control that goes because its row is renamed leaves nothing behind: a later recording does not pull focus into the nav.
    showContextMenu.mockResolvedValueOnce('rename')
    act(() => control('c')!.focus())
    fire(row('c'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flush()
    key($('[data-chat-rename]')!, 'Escape')
    await flush()
    const elsewhere = document.createElement('button')
    document.body.appendChild(elsewhere)
    act(() => elsewhere.focus())
    recordingNow({ mode: 'new', chatId: null, seconds: 1 }, chats)
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })

  it('T-U-1B.3.14 while something is being recorded — a dictation too — a control on another row does not change the watched conversation; once it is sent and being transcribed, or the recorder is idle, the row is made current first', async () => {
    const { voiceController } = await import('../voice/voiceRuntime')
    const snapshot = vi.spyOn(voiceController, 'getSnapshot').mockReturnValue({ kind: 'recording', mode: 'dictate', sessionId: 's', startedAt: 1, level: 0, seconds: 1 } as never)
    try {
      seed([voice('cur'), voice('other')])
      watch('cur')
      await flush()
      fire(control('other')!, new MouseEvent('click', { bubbles: true }))
      expect(mocks.openConversation).not.toHaveBeenCalled()
      expect(mocks.runVoiceAction).toHaveBeenCalledWith('voiceContinue')
      // A recording already sent and being transcribed is no bar: the clicked row is made current first, so the next words go there.
      snapshot.mockReturnValue({ kind: 'finalizing', mode: 'continue' } as never)
      fire(control('other')!, new MouseEvent('click', { bubbles: true }))
      expect(mocks.openConversation).toHaveBeenCalledTimes(1)
      expect(mocks.openConversation).toHaveBeenLastCalledWith('ws', ROOT, 'other', 'nav')
      // And with the recorder idle.
      snapshot.mockReturnValue({ kind: 'idle' } as never)
      fire(control('other')!, new MouseEvent('click', { bubbles: true }))
      expect(mocks.openConversation).toHaveBeenCalledTimes(2)
    } finally { snapshot.mockRestore() }
  })
})
