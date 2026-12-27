// @vitest-environment jsdom
// Chat menu — commands for typed chats, workers and voice conversations
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plans: provenance-foundations §4.5.1, voice-chats-in-nav §4, chat-search §4.3
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  openChat: vi.fn(async () => 'panel'),
  deleteChat: vi.fn(async () => undefined),
}))
vi.mock(import('../lib/agent/openChat'), () => ({ openChat: mocks.openChat }))
vi.mock(import('../../agent/renderer/deleteChat'), async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent/renderer/deleteChat')>()),
  deleteChat: mocks.deleteChat,
}))

import type { Chat } from '../../shared/types'
import { useChatsStore } from '../stores/chatsStore'
import { usePauseStore } from '../stores/pauseStore'
import { chatMenuItems, renameChat, runChatMenuAction, setChatPin, setChatPrivate, type ChatMenuState } from './chatMenu'
import { ACCENT_PALETTE } from '../../shared/colors'
import { workspaceColorItems } from '../sidebar/workspaceColors'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'

const ROOT = '/repo'
const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 0, updatedAt: 0, ...extra })
const top: ChatMenuState = { isWorker: false, hasWorkers: false, hasCanvas: true, teamPaused: false }
const ids = (items: ReturnType<typeof chatMenuItems>) => items.filter(item => item.type !== 'separator').map(item => item.id)
const pauseSet = vi.fn()

function ctx(target: Chat, extra: Partial<Parameters<typeof runChatMenuAction>[1]> = {}) {
  return { workspaceId: 'ws', rootPath: ROOT, chat: target, beginRename: vi.fn(), openSpawn: vi.fn(), confirm: vi.fn(() => true), ...extra }
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: { projectChatsSave: vi.fn(), pauseSet } }
  pauseSet.mockResolvedValue({ workspace: false, teams: ['cate-agent:ws:cate-direct:a'], actors: [] })
  useChatsStore.setState({
    chatsByRoot: { [ROOT]: [
      chat('a'),
      chat('w1', { workerIdentity: { actorId: 'w1-actor', parentActorId: 'cate-agent:ws:cate-direct:a' } as Chat['workerIdentity'] }),
      chat('p', { pinned: true, pinOrder: 0 }),
    ] },
    loadedRoots: { [ROOT]: true },
  })
  usePauseStore.setState({ workspaces: {} })
})

describe(chatMenuItems, () => {
  it('lists open, rename, pin, make private, spawn and delete for a chat', () => {
    expect(ids(chatMenuItems(chat('a'), top))).toStrictEqual(['open-canvas', 'open-tab', 'rename', undefined, 'pin', 'make-private', 'spawn', 'archive', 'delete'])
  })

  it('T-U-032 Make private for a shared chat, Share with agents for a private one, neither for a worker', () => {
    expect(ids(chatMenuItems(chat('s', { private: true }), top))).toContain('share')
    expect(ids(chatMenuItems(chat('s', { private: true }), top))).not.toContain('make-private')
    const worker = ids(chatMenuItems(chat('w'), { ...top, isWorker: true }))
    expect(worker).not.toContain('make-private')
    expect(worker).not.toContain('share')
  })

  it('offers Unpin for a pinned chat', () => {
    expect(ids(chatMenuItems(chat('p', { pinned: true }), top))).toContain('unpin')
  })

  it('lists Pause team only when the chat has workers, and Resume team when paused', () => {
    expect(ids(chatMenuItems(chat('a'), { ...top, hasWorkers: true }))).toContain('pause-team')
    expect(ids(chatMenuItems(chat('a'), { ...top, hasWorkers: true, teamPaused: true }))).toContain('resume-team')
    expect(ids(chatMenuItems(chat('a'), top))).not.toContain('pause-team')
  })

  it('disables Open on canvas with no canvas', () => {
    expect(chatMenuItems(chat('a'), { ...top, hasCanvas: false }).find(item => item.id === 'open-canvas')?.enabled).toBe(false)
  })

  it('gives a worker Pause worker, or Resume worker, disabled when a team or the workspace holds it', () => {
    const worker = { ...top, isWorker: true }
    expect(ids(chatMenuItems(chat('w1'), { ...worker, workerPause: { action: 'pause', enabled: true } }))).toStrictEqual(['open-canvas', 'open-tab', 'rename', undefined, 'pause-worker', 'delete'])
    expect(chatMenuItems(chat('w1'), { ...worker, workerPause: { action: 'resume', enabled: false } }).find(item => item.id === 'resume-worker')?.enabled).toBe(false)
  })

  it('gives a worker no pin or team actions', () => {
    expect(ids(chatMenuItems(chat('w1'), { ...top, isWorker: true, hasWorkers: true }))).toStrictEqual(['open-canvas', 'open-tab', 'rename', undefined, 'delete'])
  })

  it('never starts or ends with a separator, nor doubles one', () => {
    for (const state of [top, { ...top, isWorker: true }, { ...top, hasWorkers: true }]) {
      const items = chatMenuItems(chat('a'), state)
      expect(items[0].type).not.toBe('separator')
      expect(items.at(-1)?.type).not.toBe('separator')
      items.forEach((item, i) => { if (item.type === 'separator') expect(items[i + 1]?.type).not.toBe('separator') })
    }
  })
})

describe('Change color', () => {
  it('phase17 T-U-029 sits right after Rename, offers the workspace menu\'s ACCENT_PALETTE ' +
    'choices and sets the chat agent\'s color', async () => {
    for (const target of [chat('a'), chat('w1', {
      workerIdentity: { actorId: 'w1-actor', parentActorId: 'p' } as Chat['workerIdentity'],
    })]) {
      const state = { ...top, isWorker: !!target.workerIdentity, actorColor: '#d05c5c' }
      const items = chatMenuItems(target, state)
      const rename = items.findIndex(item => item.id === 'rename')
      const color = items[rename + 1]
      expect(color.label).toBe('Change color')
      expect(color.submenu).toStrictEqual(workspaceColorItems({ color: '#d05c5c' }))
      expect(color.submenu!.map(item => item.id).filter(id => id !== 'color:'))
        .toStrictEqual(ACCENT_PALETTE.map(slot => `color:${slot.workspace}`))
    }

    const actorSetColor = vi.fn(async () => ({ ok: true }))
    Object.assign(window.electronAPI, { actorSetColor })
    await runChatMenuAction(`color:${ACCENT_PALETTE[2].workspace}`, ctx(chat('a')))
    expect(actorSetColor)
      .toHaveBeenCalledWith('cate-agent:ws:cate-direct:a', ACCENT_PALETTE[2].workspace)
    const worker = useChatsStore.getState().getChat(ROOT, 'w1')!
    await runChatMenuAction(`color:${ACCENT_PALETTE[3].workspace}`, ctx(worker))
    expect(actorSetColor).toHaveBeenLastCalledWith('w1-actor', ACCENT_PALETTE[3].workspace)
  })
  it('phase17 T-U-029 a refused color change shows the refusal, or a fallback, as a notice', async () => {
    useTransientNoticeStore.setState({ notice: null })
    const actorSetColor = vi.fn(async () => ({ ok: false, message: 'This agent has ended.' }))
    Object.assign(window.electronAPI, { actorSetColor })
    await runChatMenuAction(`color:${ACCENT_PALETTE[1].workspace}`, ctx(chat('a')))
    expect(useTransientNoticeStore.getState().notice).toMatchObject({
      state: 'warning', text: 'This agent has ended.',
    })
    actorSetColor.mockResolvedValueOnce({ ok: false } as never)
    await runChatMenuAction(`color:${ACCENT_PALETTE[1].workspace}`, ctx(chat('a')))
    expect(useTransientNoticeStore.getState().notice?.text)
      .toBe("Couldn't change this agent's color. Try again.")
  })
})

describe(runChatMenuAction, () => {
  it('opens on the canvas or as a tab', async () => {
    await runChatMenuAction('open-canvas', ctx(chat('a')))
    expect(mocks.openChat).toHaveBeenLastCalledWith('ws', ROOT, 'a', { where: 'canvas' })
    await runChatMenuAction('open-tab', ctx(chat('a')))
    expect(mocks.openChat).toHaveBeenLastCalledWith('ws', ROOT, 'a', { where: 'tab' })
  })

  it('starts a rename and opens the spawn dialog', async () => {
    const c = ctx(chat('a'))
    await runChatMenuAction('rename', c)
    await runChatMenuAction('spawn', c)
    expect(c.beginRename).toHaveBeenCalledWith()
    expect(c.openSpawn).toHaveBeenCalledWith()
  })

  it('pins last and unpins', async () => {
    await runChatMenuAction('pin', ctx(chat('a')))
    expect(useChatsStore.getState().getChat(ROOT, 'a')).toMatchObject({ pinned: true, pinOrder: 1 })
    await runChatMenuAction('unpin', ctx(chat('p')))
    expect(useChatsStore.getState().getChat(ROOT, 'p')?.pinned).toBe(false)
    expect(useChatsStore.getState().getChat(ROOT, 'a')).toMatchObject({ pinned: true, pinOrder: 0 })
  })

  it('pauses the team named by the chat actor and stores the new state', async () => {
    await runChatMenuAction('pause-team', ctx(chat('a')))
    expect(pauseSet).toHaveBeenCalledWith({ workspaceId: 'ws', scope: { team: 'cate-agent:ws:cate-direct:a' }, paused: true })
    expect(usePauseStore.getState().workspaces.ws.teams).toStrictEqual(['cate-agent:ws:cate-direct:a'])
    await runChatMenuAction('resume-team', ctx(chat('a')))
    expect(pauseSet).toHaveBeenLastCalledWith(expect.objectContaining({ paused: false }))
  })

  it('a failed pause rejects and leaves the stored state alone', async () => {
    pauseSet.mockRejectedValueOnce(new Error('offline'))
    await expect(runChatMenuAction('pause-team', ctx(chat('a')))).rejects.toThrow('offline')
    expect(usePauseStore.getState().workspaces.ws).toBeUndefined()
  })

  it('asks before deleting, naming the workers, then deletes', async () => {
    const c = ctx(chat('a'))
    await runChatMenuAction('delete', c)
    expect(c.confirm).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('its worker'), kept: expect.stringContaining('what they read') }))
    expect(mocks.deleteChat).toHaveBeenCalledWith('ws', ROOT, 'a')
  })

  it('cancelling Delete changes nothing', async () => {
    await runChatMenuAction('delete', ctx(chat('a'), { confirm: () => false }))
    expect(mocks.deleteChat).not.toHaveBeenCalled()
  })

  it('a dismissed menu does nothing', async () => {
    const c = ctx(chat('a'))
    await runChatMenuAction(null, c)
    expect(mocks.openChat).not.toHaveBeenCalled()
    expect(c.beginRename).not.toHaveBeenCalled()
  })
})

describe('worker pause', () => {
  it('pauses and resumes that one worker', async () => {
    const worker = useChatsStore.getState().getChat(ROOT, 'w1')!
    await runChatMenuAction('pause-worker', ctx(worker))
    expect(pauseSet).toHaveBeenCalledWith({ workspaceId: 'ws', scope: { actor: 'w1-actor' }, paused: true })
    await runChatMenuAction('resume-worker', ctx(worker))
    expect(pauseSet).toHaveBeenLastCalledWith(expect.objectContaining({ scope: { actor: 'w1-actor' }, paused: false }))
  })
})

describe(renameChat, () => {
  const agent = { workspaceId: 'ws', actorId: 'cate-agent:ws:cate-direct:a' }
  it('sets the goal without changing the agent or fallback title', async () => {
    const agentSetGoal = vi.fn(async () => ({ ok: true, previous: null }))
    const actorRename = vi.fn()
    Object.assign(window.electronAPI, { agentSetGoal, actorRename, actorList: vi.fn(async () => [{ displayName: 'Agent' }]) })
    await expect(renameChat(ROOT, 'a', '  Compare prices  ', agent)).resolves.toBe(true)
    expect(agentSetGoal).toHaveBeenCalledWith(agent.actorId, 'Compare prices')
    expect(actorRename).not.toHaveBeenCalled()
    expect(useChatsStore.getState().getChat(ROOT, 'a')).toMatchObject({ title: 'a', goal: 'Compare prices' })
  })
  it('keeps the old goal and reports a rejected edit', async () => {
    Object.assign(window.electronAPI, { actorList: vi.fn(async () => [{ displayName: 'Agent' }]),
      agentSetGoal: vi.fn(async () => { throw new Error('A goal must be 1–110 characters.') }) })
    const { useTransientNoticeStore } = await import('../ui/transientNoticeStore')
    await expect(renameChat(ROOT, 'a', 'New goal', agent)).resolves.toBe(false)
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.goal).toBeUndefined()
    expect(JSON.stringify(useTransientNoticeStore.getState())).toContain('A goal must be 1–110 characters.')
  })
  it('a chat whose agent never started keeps the name itself', async () => {
    const agentSetGoal = vi.fn()
    Object.assign(window.electronAPI, { agentSetGoal, actorList: vi.fn(async () => []) })
    await expect(renameChat(ROOT, 'a', '  Draft ideas  ', agent)).resolves.toBe(true)
    expect(agentSetGoal).not.toHaveBeenCalled()
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.goal).toBe('Draft ideas')
  })
  it.each([['empty', '   '], ['too long', 'x'.repeat(111)]])('a %s name for a chat with no agent is refused', async (_case, name) => {
    Object.assign(window.electronAPI, { agentSetGoal: vi.fn(), actorList: vi.fn(async () => []) })
    const { useTransientNoticeStore } = await import('../ui/transientNoticeStore')
    await expect(renameChat(ROOT, 'a', name, agent)).resolves.toBe(false)
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.goal).toBeUndefined()
    expect(JSON.stringify(useTransientNoticeStore.getState())).toContain('1–110 characters')
  })
})

describe(setChatPin, () => {
  it('moves a pin to the slot it was dropped on', () => {
    setChatPin(ROOT, 'a', { pin: true })
    setChatPin(ROOT, 'a', { moveTo: 0 })
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.pinOrder).toBe(0)
    expect(useChatsStore.getState().getChat(ROOT, 'p')?.pinOrder).toBe(1)
  })
})

describe('private chats', () => {
  it('T-U-034 Make private and Share with agents save the chat', async () => {
    await runChatMenuAction('make-private', ctx(chat('a')))
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.private).toBe(true)
    expect(window.electronAPI.projectChatsSave).toHaveBeenLastCalledWith(ROOT, expect.arrayContaining([expect.objectContaining({ id: 'a', private: true })]), true)
    await runChatMenuAction('share', ctx(chat('a', { private: true })))
    expect(useChatsStore.getState().getChat(ROOT, 'a')?.private).toBeUndefined()
    setChatPrivate(ROOT, 'missing', true)
    expect(useChatsStore.getState().getChats(ROOT).some(item => item.private)).toBe(false)
  })
})

describe('a voice conversation\'s menu (Voice Chats in Nav REQ-007)', () => {
  const voice = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const
  const shape = (items: ReturnType<typeof chatMenuItems>) => items.map(item => item.type === 'separator' ? '—' : item.id ?? 'color')

  // Requirement: REQ-017 AC1: The menu shall offer Archive immediately before Delete for typed and voice chats.
  it('T-U-25.2.01 Archive precedes Delete except on worker menus', () => {
    const lastActions = (target: ReturnType<typeof chat>) => chatMenuItems(target, top).slice(-2).map(item => item.label)
    expect(lastActions(chat('a'))).toStrictEqual(['Archive', 'Delete…'])
    expect(lastActions(chat('v', { voice }))).toStrictEqual(['Archive', 'Delete…'])
    expect(ids(chatMenuItems(chat('worker'), { ...top, isWorker: true }))).not.toContain('archive')
  })

  // Requirement: REQ-017 AC1: The voice menu shall keep Archive directly above Delete.
  it('T-U-1A.2.03 exactly Rename, Change color, Pin (or Unpin), a separator, Archive, Delete — with workers and without a canvas too', () => {
    expect(shape(chatMenuItems(chat('v', { voice }), top))).toStrictEqual(['rename', 'color', 'pin', '—', 'archive', 'delete'])
    expect(shape(chatMenuItems(chat('v', { voice, pinned: true }), { ...top, hasWorkers: true, teamPaused: true, hasCanvas: false }))).toStrictEqual(['rename', 'color', 'unpin', '—', 'archive', 'delete'])
    const ids = shape(chatMenuItems(chat('v', { voice }), { ...top, hasWorkers: true }))
    for (const gone of ['open-canvas', 'open-tab', 'make-private', 'share', 'spawn', 'pause-team', 'resume-team']) expect(ids, gone).not.toContain(gone)
  })

  it('T-U-1A.2.04 a typed chat\'s menu is unchanged, and a voice conversation\'s worker keeps a worker\'s menu', () => {
    expect(shape(chatMenuItems(chat('a'), top))).toStrictEqual(['open-canvas', 'open-tab', '—', 'rename', 'color', 'pin', 'make-private', '—', 'spawn', '—', 'archive', 'delete'])
    expect(shape(chatMenuItems(chat('w'), { ...top, isWorker: true, workerPause: { action: 'pause', enabled: true } }))).toStrictEqual(['open-canvas', 'open-tab', '—', 'rename', 'color', 'pause-worker', '—', 'delete'])
  })
})
