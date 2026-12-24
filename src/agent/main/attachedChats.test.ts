// Attached chats — ownership, cleanup and restored sessions
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plans: provenance-foundations §4.1.1, provenance-foundations §4.1.2, provenance-foundations §4.5, always-on-server §4.2.1, agent-ui-redesign §5.2
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { previousQuickChats } from '../../shared/chatHistory'
import type { PanelTransferSnapshot } from '../../shared/types'
import type { CodingManager } from './codingManager'
import { ATTACHED_CHAT, ATTACHED_CHAT_CLOSE } from '../../shared/ipc-channels'

const fixture = vi.hoisted(() => ({
  joined: vi.fn<() => { id: string } | null>(),
  callServer: vi.fn<typeof import('../../main/serve/joinedServer').callServer>(),
  record: vi.fn(),
  chats: [] as Chat[],
  handle: vi.fn(),
  onWindowClosed: vi.fn(),
  readDir: vi.fn(),
  remove: vi.fn(),
  dispose: vi.fn(),
  adopt: vi.fn(),
  busy: vi.fn(),
  showMessageBox: vi.fn(),
}))
vi.mock('../../main/journal/captureRuntime', () => ({optimizationCaptureActive:()=>true,recordJournalEvent:fixture.record}))
vi.mock('../../main/projectChatsStore', () => ({
  loadChats: async () => fixture.chats,
  updateProjectChats: async (_root: string, change: (chats: Chat[]) => Chat[]) => { fixture.chats = change(fixture.chats) },
}))
vi.mock('../../main/serve/joinedServer', () => ({ joinedServeFor: fixture.joined, callServer: fixture.callServer }))
vi.mock('electron', () => ({
  app: { getPath: () => '/profile' }, ipcMain: { handle: fixture.handle },
  dialog: { showMessageBox: fixture.showMessageBox },
}))
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => [{ panelId: 'subject', title: 'Sticky Board' }] }))
vi.mock('../../main/workspaceManager', () => ({
  getWorkspaceInfo: () => ({ rootPath: '/project' }), setWorkspaceAttachedChatLifecycle: () => {},
}))
vi.mock('../../main/workspaceFileRuntime', () => ({
  workspaceFileRuntime: () => ({ path: '/project', runtime: { id: 'local', file: { readDir: fixture.readDir, remove: fixture.remove } } }),
}))
vi.mock('../../main/windowRegistry', () => ({
  onWindowClosed: fixture.onWindowClosed,
  windowFromEvent: (event: { sender: { id: number } }) => ({ id: event.sender.id }),
}))
vi.mock('./sessionTail', () => ({ checkSessionReadable: async () => {} }))

import { attachedChatDirectory, attachedChatForSession, cleanStaleAttachedChats, closeAttachedChatsAtQuit, guardAttachedChatShutdown, registerAttachedChatHandler, transferAttachedChats } from './attachedChats'
import type { Chat } from '../../shared/types'
import { enterKeepRunningMode, resetServeStateForTests, setServedScreenCount } from '../../main/serve/serveState'

const manager = { dispose: fixture.dispose, adoptAttachedChat: fixture.adopt, isAttachedChatBusy: fixture.busy } as unknown as CodingManager
const handler = (channel: string) => fixture.handle.mock.calls.find(([name]) => name === channel)![1]
function request(action: 'get' | 'open' | 'close', windowId = 1, panelId = 'subject'): Promise<Chat | null> {
  return handler(ATTACHED_CHAT)({ sender: { id: windowId } }, 'ws', panelId, action)
}

beforeEach(() => {
  vi.resetAllMocks()
  fixture.chats = []
  fixture.readDir.mockResolvedValue([])
  fixture.remove.mockResolvedValue(undefined)
  fixture.dispose.mockResolvedValue(undefined)
  fixture.busy.mockReturnValue(false)
  fixture.showMessageBox.mockResolvedValue({ response: 0 })
  registerAttachedChatHandler(manager)
})
afterEach(async () => { await closeAttachedChatsAtQuit(manager) })

test('T-I-25.1.01 T-I-25.1.07 persists before a prompt and makes a fresh chat for the same source', async () => {
  const chat = (await request('open'))!
  expect(fixture.chats[0]).toMatchObject({ id: chat.id, quick: true, quickSubject: { kind: 'panel', id: 'subject', name: 'Sticky Board' } })
  fixture.chats[0].lastMessageAt = 1
  await expect(request('open')).resolves.toStrictEqual(chat)
  await request('close')
  expect(fixture.dispose).toHaveBeenCalledWith(`cate-direct:${chat.id}`, expect.anything(), { id: 1 })
  expect(fixture.remove).not.toHaveBeenCalled()
  expect(fixture.chats[0]).toMatchObject({ id: chat.id, quick: true, archivedAt: expect.any(Number) })
  const archived = { ...fixture.chats[0] }
  await expect(request('get')).resolves.toBeNull()
  await expect(request('open')).resolves.toMatchObject({ id: expect.not.stringMatching(chat.id), attachedToPanelId: 'subject' })
  expect(fixture.chats.find(row => row.id === chat.id)).toStrictEqual(archived)
})

test('adopts the live session after a window move and clearing the old native window is inert', async () => {
  const chat = (await request('open'))!
  transferAttachedChats({ panel: { id: 'subject' } } as PanelTransferSnapshot, 1, 2)
  fixture.onWindowClosed.mock.calls[0][0](1)
  const sessionFile = attachedChatDirectory('local', '/project', chat) + '/session.jsonl'
  fixture.adopt.mockResolvedValue(sessionFile)
  await expect(request('get', 2)).resolves.toStrictEqual({ ...chat, sessionFile })
  expect(fixture.dispose).not.toHaveBeenCalled()
})

test('T-I-25.1.08 recovers a crashed chat even before it has a transcript', async () => {
  const live = (await request('open'))!
  fixture.chats.push({ ...fixture.chats[0], id: 'lost' })
  await cleanStaleAttachedChats('/project')
  expect(fixture.chats.find(c => c.id === live.id)?.archivedAt).toBeUndefined()
  expect(fixture.chats.find(c => c.id === 'lost')?.archivedAt).toBeGreaterThan(0)
  expect(fixture.record).toHaveBeenCalledWith(expect.objectContaining({kind:'chat.archive',data:{workers:0,reason:'quick-chat-recovered'}}))
})

test('T-I-25.1.02 native window close keeps the quick chat', async () => {
  const chat = (await request('open'))!
  fixture.chats[0].lastMessageAt = 1
  fixture.onWindowClosed.mock.calls[0][0](1)
  await vi.waitFor(() => expect(fixture.chats.find(c => c.id === chat.id)?.archivedAt).toBeGreaterThan(0))
  expect(fixture.remove).not.toHaveBeenCalled()
})

test('T-I-25.1.04 blocks both single and bulk close while a chat is busy, then reserves all chats before disposal', async () => {
  const chat = (await request('open'))!
  const sibling = (await request('open', 1, 'other'))!
  for (const c of fixture.chats) c.lastMessageAt = 1
  const before = structuredClone(fixture.chats)
  const sessionId = `cate-direct:${chat.id}`
  fixture.busy.mockImplementation(id => id === sessionId)
  const close = () => handler(ATTACHED_CHAT_CLOSE)({}, [{ workspaceId: 'ws', panelIds: ['other', 'subject'] }])
  await expect(request('close')).rejects.toThrow('Wait for the agent')
  await expect(close()).resolves.toStrictEqual({ status: 'busy', panelId: 'subject' })
  expect(fixture.dispose).not.toHaveBeenCalled()
  expect(fixture.remove).not.toHaveBeenCalled()

  expect(fixture.chats).toStrictEqual(before)
  expect(fixture.chats.some(row => row.archivedAt)).toBe(false)
  fixture.busy.mockReturnValue(false)
  fixture.dispose.mockImplementation(async () => {
    expect(attachedChatForSession('ws', sessionId)).toBeUndefined()
    expect(attachedChatForSession('ws', `cate-direct:${sibling.id}`)).toBeUndefined()
  })
  await expect(close()).resolves.toStrictEqual({ status: 'ok' })
  expect(fixture.dispose).toHaveBeenCalledTimes(2)
  expect(fixture.remove).not.toHaveBeenCalled()
  expect(fixture.chats.filter(c => c.archivedAt)).toHaveLength(2)
  expect(fixture.record).toHaveBeenCalledTimes(2)
})

test('protects a transferred chat from native close and global quit while it is busy', async () => {
  await request('open')
  transferAttachedChats({ panel: { id: 'subject' } } as PanelTransferSnapshot, 1, 2)
  fixture.busy.mockReturnValue(true)
  const event = { preventDefault: vi.fn() }
  expect(guardAttachedChatShutdown(manager, event, undefined, { windowIds: [1] })).toBe(true)
  expect(guardAttachedChatShutdown(manager, event, undefined, { windowIds: [2], reserve: true })).toBe(false)
  expect(guardAttachedChatShutdown(manager, event, undefined)).toBe(false)
  expect(event.preventDefault).toHaveBeenCalledTimes(2)
  expect(fixture.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Sticky Board') }))
  expect(fixture.dispose).not.toHaveBeenCalled()
})

// T-I-23.2.34 (Always-On Server REQ-006 AC7): the server's window closing while a
// screen is joined, or in keep-running mode, ends no chat; otherwise as before.
test('T-I-23.2.34 closing the server\'s window while a screen is joined or kept running ends no chat', async () => {
  for (const serve of [() => setServedScreenCount(1), () => enterKeepRunningMode()]) {
    resetServeStateForTests()
    fixture.dispose.mockClear()
    await request('open', 1, `subject-${fixture.dispose.mock.calls.length}`)
    serve()
    fixture.onWindowClosed.mock.calls[0][0](1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.dispose).not.toHaveBeenCalled()
  }
  resetServeStateForTests()
  await request('open', 1, 'plain')
  fixture.onWindowClosed.mock.calls[0][0](1)
  await vi.waitFor(() => expect(fixture.dispose).toHaveBeenCalled())
})

test('T-I-25.1.01 uses the clicked file even before main receives a panel report', async () => {
  await handler(ATTACHED_CHAT)({ sender: { id: 1 } }, 'ws','new-editor','open', { title:'Orbit',filePath:'/project/orbit.md' })
  expect(fixture.chats[0].quickSubject).toStrictEqual({ kind:'file',id:'/project/orbit.md',name:'orbit.md' })
})

test.each(['pane','window','quit'])('T-I-25.1.06 records a quick-chat archive on %s close',async mode=>{
  await request('open')
  fixture.chats[0].lastMessageAt = 1
  if (mode === 'pane') await request('close')
  if (mode === 'window') fixture.onWindowClosed.mock.calls[0][0](1)
  if (mode === 'quit') await closeAttachedChatsAtQuit(manager)
  await vi.waitFor(()=>expect(fixture.record).toHaveBeenCalledWith(expect.objectContaining({kind:'chat.archive',data:{reason:'quick-chat-closed',workers:0}})))
  expect(fixture.chats[0].archivedAt).toBeGreaterThan(0)
})

const quick = (action: string, id?: string, windowId = 1, saved?: { chatId: string }[]) =>
  handler(ATTACHED_CHAT)({ sender: { id: windowId } }, 'ws', 'subject', action, undefined, action === 'list' ? saved : id)

test('T-I-26.2.01 opens three independent sessions in request order', async () => {
  const chats: Chat[] = await Promise.all([quick('openNew'), quick('openNew'), quick('openNew')])
  await expect(quick('list')).resolves.toStrictEqual(chats)
  expect(new Set(chats.map(c => c.id)).size).toBe(3)
  for (const chat of chats) expect(attachedChatForSession('ws', 'cate-direct:' + chat.id)).toStrictEqual(chat)
  await expect(request('get')).resolves.toStrictEqual(chats[2])
})

test('T-I-26.2.02 transfers, quits and resumes the three saved chats in order', async () => {
  for (let i = 0; i < 3; i++) await quick('openNew')
  expect(fixture.chats).toHaveLength(3)
  const saved = fixture.chats.map(c => ({ chatId: c.id }))
  for (const chat of fixture.chats) chat.lastMessageAt = 10
  transferAttachedChats({ panel: { id: 'subject', quickChats: saved } } as PanelTransferSnapshot, 1, 2)
  fixture.onWindowClosed.mock.calls[0][0](1)
  const ids = (chats: Chat[]) => chats.map(c => ({ chatId: c.id }))
  expect(ids(await quick('list', undefined, 2))).toStrictEqual(saved)
  expect(fixture.adopt).toHaveBeenCalledTimes(3)
  await closeAttachedChatsAtQuit(manager)
  expect(fixture.dispose).toHaveBeenCalledTimes(3)
  expect(ids(await quick('list', undefined, 2, saved))).toStrictEqual(saved)
  expect(fixture.chats.every(c => !c.archivedAt)).toBe(true)
})

test('T-I-26.2.05 refuses closing just the working chat and allows closing its sibling', async () => {
  const first = await request('open')
  const second = await quick('openNew')
  fixture.busy.mockImplementation(key => key === 'cate-direct:' + first!.id)
  await expect(quick('close', first!.id)).rejects.toThrow('Wait for the agent')
  await expect(quick('list')).resolves.toStrictEqual([first, second])
  await quick('close', second.id)
  await expect(quick('list')).resolves.toStrictEqual([first])
})

test('T-I-26.2.08 drops a never prompted quick chat without an archive event', async () => {
  await request('open')
  await request('close')
  expect(fixture.chats).toStrictEqual([])
  expect(fixture.record).not.toHaveBeenCalled()
})

test('prevents a stale session list from reopening a closed chat', async () => {
  const chat = (await request('open'))!
  fixture.chats[0].lastMessageAt = 42
  await request('close')
  await expect(quick('list', undefined, 1, [{ chatId: chat.id }])).resolves.toStrictEqual([])
  expect(fixture.chats[0].archivedAt).toBeGreaterThan(0)
})

vi.mock('../../main/workspaceConfigStore', () => ({ getWorkspaceConfig: () => ({chats:{agentSearch:true}}) }))
const source = {chatId:'origin',entryId:'entry',quote:'Synthetic passage',instruction:'Post this'}
function actOnSelection() {
  return handler(ATTACHED_CHAT)({sender:{id:1}},'ws','subject','act',source) as Promise<Chat>
}

// Requirement: REQ-021: When a chat reopens in another panel, Previous quick chats shall list only its button-opened quick chats.
test('T-I-25.2.03 agent history follows the chat across panels and excludes selections', async () => {
  fixture.chats.push({ id: 'origin', title: 'Source', private: true, hostPanelId: 'subject', createdAt: 1, updatedAt: 1 })
  const openButton = (windowId: number, panelId: string): Promise<Chat> =>
    handler(ATTACHED_CHAT)({ sender: { id: windowId } }, 'ws', panelId, 'openNew', { title: 'Agent' })
  const selected = await actOnSelection()
  fixture.chats.find(c => c.id === selected.id)!.lastMessageAt = 2
  await request('close')
  const button = await openButton(1, 'subject')
  fixture.chats.find(c => c.id === button.id)!.lastMessageAt = 3
  await request('close')

  fixture.chats[0].hostPanelId = 'other'
  const reopened = await openButton(2, 'other')

  expect(reopened.private).toBe(true)
  expect(reopened.quickSubject).toStrictEqual({ kind: 'chat', id: 'origin', name: 'Source' })
  expect(fixture.chats.find(c => c.id === selected.id)).toMatchObject({
    archivedAt: expect.any(Number), quickSubject: { kind: 'chat', id: 'origin', entryId: 'entry' },
  })
  expect(previousQuickChats(fixture.chats, reopened.quickSubject).map(c => c.id)).toStrictEqual([button.id])
  const withoutButton = fixture.chats.filter(c => c.id !== button.id)
  expect(previousQuickChats(withoutButton, reopened.quickSubject)).toStrictEqual([])
})

test('T-I-26.2.10 two acts leave the busy source alone and continue independently', async () => {
  const original = {id:'origin',title:'Source',createdAt:1,updatedAt:1}
  fixture.chats.push(original)
  fixture.busy.mockReturnValue(true)
  const [first,second] = await Promise.all([actOnSelection(),actOnSelection()])
  expect(first).toMatchObject({quickSource:source,quickOriginPanelId:'subject'})
  expect(first.id).not.toBe(second.id)
  expect(fixture.chats[0]).toStrictEqual(original)
  expect(fixture.dispose).not.toHaveBeenCalled()
  await handler(ATTACHED_CHAT)({sender:{id:1}},'ws','subject','continue',{index:3,entryId:'anchor'},first.id)
  expect(fixture.chats[1].quickContinueEntryId).toBe('anchor')
  expect(fixture.chats.slice(1).map(c=>c.quickContinueAt)).toStrictEqual([3,undefined])
})

test('T-I-26.2.11 the server inherits privacy and excludes the closed transcript from agent search', async () => {
  fixture.chats.push({id:'origin',title:'Source',private:true,createdAt:1,updatedAt:1})
  const child = await actOnSelection()
  expect(child).toMatchObject({private:true,quickSource:source})
  fixture.chats[1].lastMessageAt = 1
  await request('close')
  const {chatSearchScope} = await import('../../main/search/chatSearchScope')
  const list = await chatSearchScope('ws',{kind:'api'},undefined,true)
  expect(list.find(c=>c.id===child.id)).toMatchObject({hidden:true,archived:true})
})

test.each(['terminal','browser','editor','outline','cateAgent','document','extension','kanban','map','search','contextReadout','artifact'])(
  'T-I-26.2.07 opens a %s quick chat with its own window subject',async type=>{
    const subject = {title:'Orbit',...({
      editor:{filePath:'/scratch/orbit.md'},document:{filePath:'/scratch/orbit.pdf'},extension:{extensionItemId:'item-1'},
      kanban:{boardId:'board-1'},map:{mapId:'map-1'},artifact:{artifactId:'art-1'},
    } as Record<string,object>)[type]}
    const record:Chat=await handler(ATTACHED_CHAT)({sender:{id:1}},'ws',type,'openNew',subject)
    expect(record.attachedToPanelId).toBe(type)
    expect(record.quickSubject?.id).toBe(Object.values(subject)[1] ?? type)
    expect(attachedChatForSession('ws','cate-direct:'+record.id)).toStrictEqual(record)
  })

// Requirement: REQ-021 AC6: Closing an unused chat shall discard the folder and record without reporting an archive.
test.each(['pane', 'window', 'quit'])('discards an empty quick chat on %s close', async mode => {
  const chat = await quick('openNew')
  fixture.chats[0].sessionFile = '/project/unused.jsonl'
  await ({
    pane: () => quick('close', chat.id),
    window: () => fixture.onWindowClosed.mock.calls[0][0](1),
    quit: () => closeAttachedChatsAtQuit(manager),
  } as const)[mode as 'pane' | 'window' | 'quit']()
  await vi.waitFor(() => expect(fixture.remove).toHaveBeenCalledWith(attachedChatDirectory('local', '/project', chat)))
  expect(fixture.chats).toStrictEqual([])
  expect(fixture.record).not.toHaveBeenCalled()
  await expect(quick('list')).resolves.toStrictEqual([])
})

// Requirement: REQ-021 AC6: Quitting a joined screen shall ask the workspace server to discard the empty quick chat.
test('joined quit sends the empty conversation back to its host for cleanup', async () => {
  const server = { id: 'remote' }
  fixture.joined.mockReturnValue(server)
  fixture.callServer.mockResolvedValueOnce({ id: 'new', quick: true, attachedToPanelId: 'subject' }).mockResolvedValue(false)
  await request('open')
  await closeAttachedChatsAtQuit(manager)
  expect(fixture.callServer).toHaveBeenCalledWith(server, 'chat', 'quickClose', ['subject', expect.objectContaining({chatId:'new',resume:true})])
  expect(fixture.remove).not.toHaveBeenCalled()
})

// Requirement: REQ-021 AC6: On relaunch a saved empty panel shall use a fresh chat without reviving its discarded transcript.
test('reopening a layout with one empty and one written quick chat replaces only the empty session', async () => {
  const blank = await quick('openNew')
  const written = await quick('openNew')
  fixture.chats.find(c => c.id === written.id)!.lastMessageAt = 20
  await closeAttachedChatsAtQuit(manager)
  expect(fixture.chats.map(c => c.id)).toStrictEqual([written.id])
  const resumed: Chat[] = await quick('list', undefined, 1, [{ chatId: blank.id }, { chatId: written.id }])
  expect(resumed).toHaveLength(2)
  expect(resumed[0].id).not.toBe(blank.id)
  expect(resumed[1].id).toBe(written.id)
  expect(fixture.chats.some(c => c.id === blank.id)).toBe(false)
})
