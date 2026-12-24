import { BRAND } from '../../shared/brand'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import ts from 'typescript'
import type { Interrupt, WindowPanelInfo } from '../../shared/types'

const fixture = vi.hoisted(() => {
  const sender = { id: 91 }
  const win = { id: 7, webContents: sender }
  return { sender, win, panels: [] as WindowPanelInfo[], handlers: new Map<string, (...args: any[]) => unknown>(), applyMap: vi.fn(), applyBoard: vi.fn(), deliver: vi.fn(), wake: vi.fn(), terminalActor: vi.fn(),
    applyItem: vi.fn(), validateItem: vi.fn(), hasItemMembership: vi.fn() }
})
// Control of an extension's item: what the grant does to the item is extensionDataService.test.ts's (T-U-109).
vi.mock('../extensionData/extensionDataService', () => ({ applyItemJoinApproval: fixture.applyItem, validateItemJoinApproval: fixture.validateItem, hasItemJoinMembership: fixture.hasItemMembership,
  // As the service's own: the grant refusing a read-only item (its ControlNotGiven carries this code).
  itemJoinRefused: (error: unknown) => (error as { code?: string } | null)?.code === 'read-only' }))
vi.mock('../maps/mapService', () => ({ applyMapJoinApproval: fixture.applyMap, validateMapJoinApproval: async () => {}, publishMapJoinApproval: async () => {}, flushMapInterrupts: async () => {} }))
vi.mock('../boards/boardService', () => ({ applyBoardJoinApproval: fixture.applyBoard, validateBoardJoinApproval: async () => {}, publishBoardJoinApproval: async () => {}, getWorkspaceBoards: vi.fn(), loadedWorkspaceBoards: () => undefined, humanBoardCaller: vi.fn() }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { hasActorSession: () => true, deliverActorMessage: fixture.deliver, wakeActor: fixture.wake } }))
vi.mock('electron', () => ({ app: { getPath: () => '/unused-interrupt-default' }, ipcMain: {
  // REQ-045 adds a one-way breakpoint event alongside the answering handlers.
  on: vi.fn(),
  handle: (channel: string, handler: (...args: any[]) => unknown) => fixture.handlers.set(channel, handler),
} }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => fixture.panels }))
vi.mock('../ipc/terminal', () => ({ terminalActorForPanel: fixture.terminalActor }))
vi.mock('../actorStore', () => ({ actorStore: { getActor: vi.fn(), listActors: vi.fn(() => []) } }))
vi.mock('../windowRegistry', () => ({
  windowFromEvent: () => fixture.win, listWindows: () => [fixture.win], broadcastToAll: vi.fn(),
}))

import { createInterruptStore, type InterruptStore } from './interruptStore'
import { notifyParticipationResult, registerInterruptHandlers, resolveInterruptPanel } from './ipcInterrupts'
import { actorStore } from '../actorStore'
import { agentActivity } from '../agents/agentActivity'
import { createAgentOverviewService } from '../agents/agentOverview'
import { broadcastToAll } from '../windowRegistry'
import { shownText, untaggedText } from '../../shared/i18n/messageError'
import { makeTestTemp } from '../../test/testTempFolder'

let dir: string
let store: InterruptStore
const actor: Interrupt['actor'] = { id: 'agent:one', displayName: 'Researcher', kind: 'agent', color: '#123456' }
const event = () => ({ sender: fixture.sender })
beforeEach(() => {
  dir = makeTestTemp('interrupt-ipc-')
  store = createInterruptStore({ userData: dir })
  fixture.handlers.clear()
  fixture.applyMap.mockReset(); fixture.applyBoard.mockReset(); fixture.deliver.mockReset(); fixture.wake.mockReset()
  fixture.applyItem.mockReset(); fixture.validateItem.mockReset(); fixture.hasItemMembership.mockReset().mockResolvedValue(false)
  registerInterruptHandlers(store)
})
afterEach(() => { store.dispose(); fs.rmSync(dir, { recursive: true, force: true }) })
const ask = () => store.create({ actor, workspaceId: 'ws', source: 'cate-ask', payload: { questions: [{ text: 'Which source?' }] } })

function historyAgent(id = actor.id) {
  const saved = { ...actor, id, workspaceId: 'ws', host: 'pi' as const, createdAt: '2026-01-01' }
  vi.mocked(actorStore.getActor).mockImplementation(candidate => candidate === id ? saved : undefined)
  fixture.panels = []
  agentActivity.settled(id, 'settled', 'Continue?')
  const overview = createAgentOverviewService({ actors: () => [saved], activity: agentActivity,
    lifecycle: () => 'settled', paused: () => false, interrupts: () => store.listAllPending(), panel: () => ({ open: false }) })
  return { saved, overview, dismiss: () => fixture.handlers.get('needsYou:dismiss')!(event(), { actorId: id, workspaceId: 'ws' }) }
}

test('dismisses a headless agent request without answering it and permits new alerts', () => {
  const { overview, dismiss } = historyAgent()
  const first = ask(), second = ask()
  const other = store.create({ actor: { ...actor, id: 'other' }, workspaceId: 'ws', source: 'cate-ask', payload: { questions: [{ text: 'Other?' }] } })
  const foreign = store.create({ actor, workspaceId: 'foreign', source: 'cate-ask', payload: { questions: [{ text: 'Foreign?' }] } })
  expect(overview.get(actor.id)).toMatchObject({ status: 'needs-input', windowOpen: false })
  expect(overview.get(actor.id).actor.panelId).toBeUndefined()
  expect(dismiss()).toStrictEqual({ seen: [first.id, second.id], failed: [] })
  for (const id of [first.id, second.id]) expect(store.get(id)).toMatchObject({ state: 'pending', seenAt: expect.any(Number) })
  expect(store.get(other.id)?.seenAt).toBeUndefined()
  expect(store.get(foreign.id)?.seenAt).toBeUndefined()
  // The malformed foreign-workspace record is outside the actor dismissal scope.
  store.clear(foreign.id)
  expect(overview.get(actor.id).status).toBe('waiting-on-user')
  ask()
  expect(overview.get(actor.id).status).toBe('needs-input')
  expect(fixture.deliver).not.toHaveBeenCalled(); expect(fixture.wake).not.toHaveBeenCalled()
})

test('clears a headless detected question and allows a later question to alert', () => {
  const { overview, dismiss } = historyAgent()
  expect(overview.get(actor.id).status).toBe('needs-input')
  expect(dismiss()).toStrictEqual({ seen: [], failed: [] })
  expect(overview.get(actor.id)).toMatchObject({ status: 'idle', activity: null, windowOpen: false })
  agentActivity.settled(actor.id, 'settled', 'A new question?')
  expect(overview.get(actor.id).status).toBe('needs-input')
})

test('dismisses only the selected actor when its open panel is shared', () => {
  const { dismiss } = historyAgent()
  fixture.panels = [{ panelId: 'shared', workspaceId: 'ws', type: 'cateAgent', hostedActorIds: [actor.id, 'other'] }] as WindowPanelInfo[]
  const own = store.create({ actor, workspaceId: 'ws', source: 'cate-ask', askerPanelId: 'shared', payload: { questions: [{ text: 'Own?' }] } })
  const other = store.create({ actor: { ...actor, id: 'other' }, workspaceId: 'ws', source: 'cate-ask', askerPanelId: 'shared', payload: { questions: [{ text: 'Other?' }] } })
  agentActivity.settled('other', 'settled', 'Other question?')
  vi.mocked(broadcastToAll).mockClear()
  expect(dismiss()).toStrictEqual({ seen: [own.id], failed: [] })
  expect(store.get(other.id)?.seenAt).toBeUndefined()
  expect(agentActivity.get('other').question).toBe('Other question?')
  expect(broadcastToAll).toHaveBeenCalledWith('needsYou:dismissed', 'shared')
})

test('suppresses the standalone terminal detector only for the dismissed actor', () => {
  const { saved, dismiss } = historyAgent()
  fixture.panels = ['own-terminal', 'other-terminal'].map(panelId => ({ panelId, workspaceId: 'ws', type: 'terminal' })) as WindowPanelInfo[]
  fixture.terminalActor.mockImplementation((workspaceId, panelId) => workspaceId === 'ws' && panelId === 'own-terminal' ? saved : { ...saved, id: 'other' })
  vi.mocked(broadcastToAll).mockClear()
  expect(dismiss()).toStrictEqual({ seen: [], failed: [] })
  expect(broadcastToAll).toHaveBeenCalledExactlyOnceWith('needsYou:dismissed', 'own-terminal')
})

test('retains a detected question and failed request after partial actor dismissal', () => {
  const { dismiss, overview } = historyAgent()
  const first = ask(), second = ask()
  const markSeen = store.markSeen.bind(store)
  vi.spyOn(store, 'markSeen').mockImplementation(id => { if (id === second.id) throw new Error('disk full'); markSeen(id) })
  expect(dismiss()).toStrictEqual({ seen: [first.id], failed: [second.id] })
  expect(store.get(second.id)?.seenAt).toBeUndefined()
  expect(agentActivity.get(actor.id).question).toBe('Continue?')
  expect(overview.get(actor.id).status).toBe('needs-input')
})

test.each([null, {}, { actorId: actor.id }, { actorId: actor.id, workspaceId: '' },
  { actorId: actor.id, workspaceId: 'foreign' }, { actorId: 'unknown', workspaceId: 'ws' },
  { actorId: actor.id, workspaceId: 'ws', panelId: 'unexpected' }])('rejects invalid actor dismissal target %j without side effects', target => {
  historyAgent()
  const request = ask()
  expect(() => fixture.handlers.get('needsYou:dismiss')!(event(), target)).toThrow()
  expect(store.get(request.id)?.seenAt).toBeUndefined()
  expect(agentActivity.get(actor.id).question).toBe('Continue?')
})

test('dismisses legacy native actors using their encoded workspace', () => {
  const { saved, dismiss } = historyAgent('cate-agent:ws:cate-direct:history')
  vi.mocked(actorStore.getActor).mockReturnValue({ ...saved, workspaceId: undefined })
  expect(dismiss()).toStrictEqual({ seen: [], failed: [] })
  expect(agentActivity.get(saved.id).question).toBeNull()
})

test('resolves a retained worker name for claim return but never an ambiguous or closed panel', () => {
  fixture.panels = [{ panelId: 'physical', workspaceId: 'ws', type: 'cateAgent', workerIdentity: { actorId: 'ended', displayName: 'fact-finder-4' } }] as WindowPanelInfo[]
  expect(resolveInterruptPanel('ws', actor, 'FACT-FINDER-4')?.panelId).toBe('physical')
  expect(resolveInterruptPanel('other', actor, 'fact-finder-4')).toBeUndefined()
  expect(resolveInterruptPanel('ws', actor, 'fact-finder-4', true)).toBeUndefined()
  fixture.panels.push({ ...fixture.panels[0], panelId: 'another' })
  expect(resolveInterruptPanel('ws', actor, 'fact-finder-4')).toBeUndefined()
  fixture.panels = []
  expect(resolveInterruptPanel('ws', actor, 'fact-finder-4')).toBeUndefined()
})

test('T-U-4.1.35 clear resolves a pending record as cancelled by the answering human', () => {
  const record = ask()
  fixture.handlers.get('interrupt:clear')!(event(), { id: record.id })
  expect(store.get(record.id)).toMatchObject({
    state: 'cancelled', resolution: 'cancel', cancelledBy: 'human', answeredBy: 'human:window:7',
  })
})

test('T-U-4.1.43 derives answeredBy from the answering window and rejects supplied actor authority', () => {
  const record = ask()
  const respond = fixture.handlers.get('interrupt:respond')!
  expect(() => respond(event(), { id: record.id, resolution: 'accept', answeredBy: actor.id })).toThrow('Invalid interrupt response')
  expect(() => respond(event(), { id: record.id, resolution: 'accept', actorId: actor.id })).toThrow('Invalid interrupt response')
  expect(() => respond({ sender: { id: 92 } }, { id: record.id, resolution: 'accept' })).toThrow(`Only a ${BRAND.name} window`)
  expect(store.get(record.id)?.state).toBe('pending')
  respond(event(), { id: record.id, resolution: 'accept', answer: { text: 'The archive' } })
  const saved: Interrupt[] = JSON.parse(fs.readFileSync(path.join(dir, 'agent/interrupts.json'), 'utf8'))
  expect(saved[0].answeredBy).toBe('human:window:7')
  expect(saved[0].answeredBy).not.toBe(actor.id)
  expect(saved[0].answer).toStrictEqual({ text: 'The archive' })
})

test('T-U-4.1.42 exposes respond and clear only through ipcMain.handle, with no host answering method', () => {
  expect([...fixture.handlers.keys()].sort()).toStrictEqual(['agent:clearQuestion', 'interrupt:clear', 'interrupt:draft', 'interrupt:open-tool-file', 'interrupt:respond', 'interrupt:state', 'interrupt:suggested-files', 'interrupt:validate-tool', 'needsYou:dismiss'])
  const source = fs.readFileSync('src/main/interrupts/ipcInterrupts.ts', 'utf8')
  expect(source).toMatch(/ipcMain\.handle\(INTERRUPT_RESPOND/)
  expect(source).toMatch(/ipcMain\.handle\(INTERRUPT_CLEAR/)
  expect(source).not.toMatch(/ipcMain\.on\(INTERRUPT_(?:RESPOND|CLEAR)/)
  const files = fs.readdirSync('src/main/extensions').filter(file => file.endsWith('.ts') && !file.includes('.test.'))
  const names: string[] = []
  for (const file of files) {
    const ast = ts.createSourceFile(file, fs.readFileSync(path.join('src/main/extensions', file), 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node) && /^cate\.[\w.]+$/.test(node.text)) names.push(node.text)
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
  expect(names.length).toBeGreaterThan(50)
  expect(names.filter(name => /interrupt|ask\.(respond|answer|decline|clear)/.test(name))).toStrictEqual([])
})

test('AUX-4.1.02 loads and cancels restart orphans before window creation and deferred handlers', () => {
  const source = fs.readFileSync('src/main/index.ts', 'utf8')
  const load = source.indexOf('getInterruptStore().load()')
  expect(load).toBeGreaterThan(0)
  expect(load).toBeLessThan(source.indexOf('const mainWin = createWindow('))
  expect(load).toBeLessThan(source.lastIndexOf('registerDeferredHandlers()'))
})

test('AUX-4.1.03 resolves visible ask panels by name, exact id and unique prefix in the CLI lookup order', () => {
  fixture.panels = [
    { panelId: 'browser-archive', workspaceId: 'ws', type: 'browser', name: 'Archive', url: 'https://archive.example/login', browserJar: 'research' },
    { panelId: 'private', workspaceId: 'ws', type: 'browser', name: 'Private', url: 'https://private.example', browserJar: 'authenticated' },
    { panelId: 'elsewhere', workspaceId: 'other', type: 'browser', name: 'Elsewhere', url: 'https://other.example', browserJar: 'research' },
  ] as WindowPanelInfo[]
  for (const name of ['ARCHIVE', 'browser-archive', 'browser-ar']) expect(resolveInterruptPanel('ws', actor, name, true)?.panelId).toBe('browser-archive')
  for (const name of ['private', 'Private', 'Elsewhere', 'missing']) expect(resolveInterruptPanel('ws', actor, name, true)).toBeUndefined()
})


test('T-U-4.1.47 rejects every human response to a terminal hook record', () => {
  const record = store.create({ actor, workspaceId: 'ws', source: 'terminal-hook', terminalId: 'pty', askerPanelId: 'terminal-panel', payload: { message: 'permission' } })
  for (const resolution of ['accept', 'decline', 'cancel']) {
    expect(() => fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution })).toThrow('Answer in the terminal')
    expect(store.get(record.id)).toStrictEqual(record)
  }
})

test.each(['map', 'board'] as const)('approves %s participation before resolution and informs the requesting Pi actor', async kind => {
  const record = store.create({ actor, workspaceId: 'ws', source: 'ask_user', reason: 'join-request', narrative: 'I can contribute',
    payload: kind === 'map' ? { mapId: 'map_123456', mapName: 'Private' } : { boardId: 'brd_123456', boardName: 'Private' } })
  const apply = kind === 'map' ? fixture.applyMap : fixture.applyBoard
  apply.mockImplementation(async current => {
    expect(current.actor.id).toBe(actor.id)
    expect(store.get(record.id)?.state).toBe('pending')
  })
  await fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution: 'accept' })
  expect(apply).toHaveBeenCalledOnce()
  expect(store.get(record.id)).toMatchObject({ state: 'answered', joinApproval: { applied: true } })
  // The approval wakes the requester — an idle one starts its turn on it.
  await vi.waitFor(() => expect(fixture.wake).toHaveBeenCalledWith(actor.id, expect.stringContaining('Membership is active')))
  expect(fixture.deliver).not.toHaveBeenCalled()
})

test.each(['decline', 'cancel'] as const)('T-U-083 a participation request answered %s is delivered as information, not a wake', async resolution => {
  const record = store.create({ actor, workspaceId: 'ws', source: 'ask_user', reason: 'join-request', narrative: 'I can contribute', payload: { mapId: 'map_123456', mapName: 'Private' } })
  await fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution })
  await vi.waitFor(() => expect(fixture.deliver).toHaveBeenCalledWith(actor.id, expect.stringContaining('Access was not granted')))
  expect(fixture.wake).not.toHaveBeenCalled()
})

test('failed membership application leaves a join request pending for retry', async () => {
  const record = store.create({ actor, workspaceId: 'ws', source: 'ask_user', reason: 'join-request', narrative: 'I can contribute', payload: { mapId: 'map_123456', mapName: 'Private' } })
  fixture.applyMap.mockRejectedValueOnce(new Error('Map is archived')).mockResolvedValue(undefined)
  await expect(fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution: 'accept' })).rejects.toThrow('Map is archived')
  expect(store.get(record.id)?.state).toBe('pending')
  expect(fixture.deliver).not.toHaveBeenCalled(); expect(fixture.wake).not.toHaveBeenCalled()
  await fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution: 'accept' })
  expect(store.get(record.id)?.state).toBe('answered')
})

test('T-U-025 human-only question and dismiss IPC rejects an unregistered sender', () => {
  for (const channel of ['agent:clearQuestion', 'needsYou:dismiss']) {
    expect(() => fixture.handlers.get(channel)!({ sender: { id: 92 } }, 'actor')).toThrow(`Only a ${BRAND.name} window`)
  }
})
test('T-U-021 T-U-028 window dismiss covers records presented there without delivery', () => {
  fixture.panels = [{ panelId: 'panel', workspaceId: 'ws', type: 'terminal' }] as WindowPanelInfo[]
  const first = store.create({ actor, workspaceId: 'ws', source: 'cate-ask', askerPanelId: 'panel', payload: { questions: [{ text: 'First?' }] } })
  const second = store.create({ actor, workspaceId: 'ws', source: 'cate-ask', surfaceId: 'panel', payload: { questions: [{ text: 'Second?' }] } })
  const result = fixture.handlers.get('needsYou:dismiss')!(event(), 'panel')
  expect(result).toStrictEqual({ seen: [first.id, second.id], failed: [] })
  expect(store.listAllPending()).toHaveLength(2)
  expect(fixture.deliver).not.toHaveBeenCalled(); expect(fixture.wake).not.toHaveBeenCalled()
})

test('T-U-025 T-U-028 clears workerIdentity and hostedActorIds questions only after successful panel dismissal', () => {
  fixture.panels = [{ panelId: 'physical', workspaceId: 'ws', type: 'cateAgent', workerIdentity: { actorId: 'worker-routing', displayName: 'Worker' }, hostedActorIds: ['hosted-routing'] }] as WindowPanelInfo[]
  for (const id of ['worker-routing', 'hosted-routing', 'unrelated-routing']) agentActivity.settled(id, 'settled', 'Ready?')
  const own = store.create({ actor, workspaceId: 'ws', source: 'cate-ask', askerPanelId: 'physical', payload: { questions: [{ text: 'Own?' }] } })
  const foreign = store.create({ actor, workspaceId: 'foreign', source: 'cate-ask', surfaceId: 'physical', payload: { questions: [{ text: 'Foreign?' }] } })
  const mark = vi.spyOn(store, 'markSeen').mockImplementationOnce(() => { throw new Error('disk full') })
  expect(fixture.handlers.get('needsYou:dismiss')!(event(), 'physical')).toStrictEqual({ seen: [], failed: [own.id] })
  for (const id of ['worker-routing', 'hosted-routing']) expect(agentActivity.get(id).question).toBe('Ready?')
  mark.mockRestore()
  expect(fixture.handlers.get('needsYou:dismiss')!(event(), 'physical')).toStrictEqual({ seen: [own.id], failed: [] })
  for (const id of ['worker-routing', 'hosted-routing']) expect(agentActivity.get(id).question).toBeNull()
  expect(agentActivity.get('unrelated-routing').question).toBe('Ready?')
  expect(store.get(foreign.id)?.seenAt).toBeUndefined()
  expect(fixture.deliver).not.toHaveBeenCalled(); expect(fixture.wake).not.toHaveBeenCalled()
  fixture.panels = []
})
test('T-U-025 T-U-028 sidebar direct-chat fallback dismisses its actor request without panel inventory', () => {
  fixture.panels = []
  const direct = { ...actor, id: 'cate-agent:ws:cate-direct:routing-chat' }
  vi.mocked(actorStore.listActors).mockReturnValueOnce([direct] as ReturnType<typeof actorStore.listActors>)
  agentActivity.settled(direct.id, 'settled', 'Ready?')
  const request = store.create({ actor: direct, workspaceId: 'ws', source: 'cate-ask', payload: { questions: [{ text: 'Sidebar?' }] } })
  const unrelated = ask()
  expect(fixture.handlers.get('needsYou:dismiss')!(event(), 'cate-direct:routing-chat')).toStrictEqual({ seen: [request.id], failed: [] })
  expect(agentActivity.get(direct.id).question).toBeNull()
  expect(store.get(request.id)?.state).toBe('pending')
  expect(store.get(unrelated.id)?.seenAt).toBeUndefined()
  expect(fixture.deliver).not.toHaveBeenCalled(); expect(fixture.wake).not.toHaveBeenCalled()
})
test('T-U-028 T-E-004 T-E-005 accepting return to the same terminal completes IPC independently of queued agent delivery', async () => {
  const { createLockStore } = await import('../locks/lockStore')
  const { createTakeOver } = await import('../agents/takeOver')
  const locks = createLockStore()
  const human = { ...actor, id: 'human:owner', kind: 'human' as const, createdAt: 'now' }
  const terminal = { ...actor, createdAt: 'now' }
  const wake = vi.fn(() => new Promise<void>(() => {}))
  const takeover = createTakeOver({ locks: () => locks, actor: id => id === human.id ? human : id === terminal.id ? terminal : undefined,
    human: () => human, panel: () => ({ type: 'terminal', name: 'Requester terminal' }), interrupts: store,
    transfer: (_ws, panelId, previous, next) => { locks.transfer(`panel:${panelId}`, previous, next) },
    wake, deliver: async () => {}, warn: vi.fn(),
  })
  try {
    locks.acquire('panel:terminal', { actorId: human.id, sessionKey: 'human:window:7' })
    const request = takeover.requestClaim({ actor: terminal, workspaceId: 'ws', sessionKey: 'terminal-session', panelId: 'terminal' }, 'terminal', 'Continue here')
    await fixture.handlers.get('interrupt:respond')!(event(), { id: request.interruptId, resolution: 'accept' })
    expect(store.get(request.interruptId)).toMatchObject({ state: 'answered', resolution: 'accept' })
    expect(locks.list()[0]).toMatchObject({ holderActorId: terminal.id, sessionKey: 'terminal-session' })
    expect(wake).toHaveBeenCalledOnce()
  } finally { takeover.dispose() }
})

test('T-U-073 / T-U-074 reply settles all waiting groups of only that chat actor; terminal asks cannot reply', async () => {
  const create = (id: string, actorId = actor.id) => store.create({ actor: { ...actor, id: actorId }, workspaceId: 'ws', source: 'ask_user', dialogId: id, payload: { questions: [{ text: id }] } })
  const first = create('one'), second = create('two'), other = create('three', 'other')
  await fixture.handlers.get('interrupt:respond')!(event(), { id: first.id, resolution: 'reply', answer: { text: 'Use the archive. Already picked: Current' } })
  expect(store.get(first.id)).toMatchObject({ state: 'replied', resolution: 'reply' })
  expect(store.get(second.id)).toMatchObject({ state: 'replied', answer: { text: 'Use the archive. Already picked: Current' } })
  expect(store.get(other.id)?.state).toBe('pending')
  expect(fixture.deliver).not.toHaveBeenCalled(); expect(fixture.wake).not.toHaveBeenCalled()
  const terminal = ask()
  expect(() => fixture.handlers.get('interrupt:respond')!(event(), { id: terminal.id, resolution: 'reply', answer: { text: 'No terminal reply path' } })).toThrow('Reply requires')
  expect(store.get(terminal.id)?.state).toBe('pending')
})

test('T-U-074 a chat reply includes picks synchronized from a different answering window', async () => {
  const record = store.create({ actor, workspaceId: 'ws', source: 'ask_user', dialogId: 'dialog', payload: { questions: [{ text: 'Which source?', choices: ['Archive'] }] } })
  const setDraft = fixture.handlers.get('interrupt:draft')
  expect(setDraft).toBeTypeOf('function')
  await setDraft!(event(), { id: record.id, draft: { selected: [['Archive']], texts: ['retain context'], modelTouched: false } })
  await fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution: 'reply', answer: { text: 'Use it' } })
  expect(store.get(record.id)?.answer?.text).toContain('Already picked: 1. Which source? — Archive · retain context')
  expect(store.get(record.id)?.answer).toMatchObject({ choices: [['Archive']], notes: ['retain context'] })
})

test('a refusal a person can hit leaves the respond handler synchronously with a code and a message ref', () => {
  const record = store.create({ actor, workspaceId: 'ws', source: 'terminal-hook', terminalId: 'pty', askerPanelId: 'terminal-panel', payload: { message: 'permission' } })
  let thrown: (Error & { code?: string }) | undefined
  try { fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution: 'accept' }) } catch (error) { thrown = error as Error }
  expect(thrown?.code).toBe('answer-in-terminal')
  expect(untaggedText(thrown!.message)).toBe('Answer in the terminal')
  expect(shownText(thrown!.message)).toBe('Answer in the terminal')
  expect(thrown!.message).not.toBe('Answer in the terminal')
  // An argument guard has no ref: its text leaves unchanged.
  expect(() => fixture.handlers.get('interrupt:respond')!(event(), { id: 7, resolution: 'accept' })).toThrow(/^Invalid interrupt response$/)
})
test('clearing a record that is no longer pending reports not-pending with a message ref', () => {
  const record = ask()
  store.resolve(record.id, 'accept')
  let thrown: (Error & { code?: string }) | undefined
  try { fixture.handlers.get('interrupt:clear')!(event(), { id: record.id }) } catch (error) { thrown = error as Error }
  expect(thrown?.code).toBe('not-pending')
  expect(shownText(thrown!.message)).toBe('Interrupt is not pending')
  // The store's own callers (agents, the CLI) get the plain English.
  expect(() => store.resolve(record.id, 'accept')).toThrow(/^Interrupt is not pending$/)
})

// Extensions REQ-041.3: the agent learns the answer to its request for control of an item.
const askForItem = (source: 'ask_user' | 'cate-ask' = 'ask_user') => store.create({ actor, workspaceId: 'ws', source, reason: 'join-request', narrative: 'Add two clauses.',
  payload: { itemId: 'itm_7c2e19', itemName: 'Vendor renewal', extensionId: 'notes-fixture', recordPlural: 'notes and groups' } })
const respond = (id: string, resolution: 'accept' | 'decline') => fixture.handlers.get('interrupt:respond')!(event(), { id, resolution })
/** The agent is told after the answer is recorded, without the answering window waiting for it. */
const told = () => vi.waitFor(() => expect(fixture.wake.mock.calls.length + fixture.deliver.mock.calls.length).toBeGreaterThan(0))

test('T-U-109 Allow grants control of the item and wakes the agent with the item it may now change', async () => {
  const record = askForItem()
  await respond(record.id, 'accept')
  expect(fixture.validateItem).toHaveBeenCalledWith(expect.objectContaining({ id: record.id }))
  expect(fixture.applyItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: record.id, payload: expect.objectContaining({ itemId: 'itm_7c2e19' }) }))
  expect(fixture.applyMap).not.toHaveBeenCalled(); expect(fixture.applyBoard).not.toHaveBeenCalled()
  expect(store.get(record.id)).toMatchObject({ state: 'answered', resolution: 'accept' })
  await told()
  expect(fixture.wake).toHaveBeenCalledExactlyOnceWith(actor.id, 'The human allowed you to change Vendor renewal (itm_7c2e19). You are in control of it now. Continue the requested work with the data tools (data_add, data_edit, data_apply …).')
  expect(fixture.deliver).not.toHaveBeenCalled()
})

test('T-U-109 Decline grants nothing and tells the agent, without starting a turn', async () => {
  const record = askForItem()
  await respond(record.id, 'decline')
  expect(fixture.applyItem).not.toHaveBeenCalled()
  expect(store.get(record.id)).toMatchObject({ state: 'declined', resolution: 'decline' })
  await told()
  expect(fixture.deliver).toHaveBeenCalledExactlyOnceWith(actor.id, 'The human declined your request to change Vendor renewal (itm_7c2e19). You are not in control of it; do not ask again unless the human asks.')
  expect(fixture.wake).not.toHaveBeenCalled()
})

test('T-U-109 a request cancelled because its item was deleted tells the agent it was cancelled', async () => {
  const record = askForItem()
  // What deleting the item does to a waiting request (extensionDataService: T-U-052).
  store.resolve(record.id, 'cancel', { cancelledBy: 'human' })
  await notifyParticipationResult(store.get(record.id)!)
  expect(fixture.deliver).toHaveBeenCalledExactlyOnceWith(actor.id, 'The human cancelled your request to change Vendor renewal (itm_7c2e19). You are not in control of it; do not ask again unless the human asks.')
  expect(fixture.wake).not.toHaveBeenCalled()
})

test('T-U-109 Allow on an item that is no longer there grants nothing, leaves the request waiting and tells the agent nothing', async () => {
  const record = askForItem()
  fixture.validateItem.mockRejectedValueOnce(new Error('That item is no longer there'))
  await expect(respond(record.id, 'accept')).rejects.toThrow('That item is no longer there')
  expect(fixture.applyItem).not.toHaveBeenCalled()
  expect(store.get(record.id)?.state).toBe('pending')
  // A grant that fails part-way is the same: still waiting, and it can be answered again.
  fixture.applyItem.mockRejectedValueOnce(new Error('disk full'))
  await expect(respond(record.id, 'accept')).rejects.toThrow('disk full')
  expect(store.get(record.id)?.state).toBe('pending')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(fixture.deliver).not.toHaveBeenCalled(); expect(fixture.wake).not.toHaveBeenCalled()
  await respond(record.id, 'accept')
  await told()
  expect(fixture.wake).toHaveBeenCalledTimes(1)
})

test('T-U-109 Allow on an item that became read-only since the request grants nothing: the agent is not told it is in control, the user sees why, and the request waits', async () => {
  const { ControlNotGiven } = await vi.importActual<typeof import('../extensionData/types')>('../extensionData/types')
  const record = askForItem()
  // Its upgrade failed while the request waited: the check before the answer is recorded refuses it.
  fixture.validateItem.mockRejectedValueOnce(new ControlNotGiven('upgrade-failed', 'Vendor renewal'))
  let refused: Error | undefined
  await Promise.resolve(respond(record.id, 'accept')).catch(error => { refused = error as Error })
  expect(shownText(refused!.message)).toBe('Vendor renewal couldn\'t be updated for the current version of its extension, so nothing in it can be changed until that is fixed. Control of it wasn\'t given, and the request is still waiting.')
  expect(fixture.applyItem).not.toHaveBeenCalled()
  expect(store.get(record.id)).toMatchObject({ state: 'pending' })
  expect(store.get(record.id)?.joinApproval).toBeUndefined()
  // It became read-only between the check and the grant (saved by a newer version): the grant itself refuses.
  fixture.applyItem.mockRejectedValueOnce(new ControlNotGiven('newer-version', 'Vendor renewal'))
  await Promise.resolve(respond(record.id, 'accept')).catch(error => { refused = error as Error })
  expect(shownText(refused!.message)).toContain('Vendor renewal was saved with a newer version of its extension')
  expect(store.get(record.id)?.state).toBe('pending')
  // The Allow that couldn't be given is not kept, so nothing gives control later without a new one.
  expect(store.get(record.id)?.joinApproval).toBeUndefined()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(fixture.wake).not.toHaveBeenCalled(); expect(fixture.deliver).not.toHaveBeenCalled()
  // Once the item can be changed again, the same request is allowed and the agent is told, once.
  await respond(record.id, 'accept')
  await told()
  expect(fixture.wake).toHaveBeenCalledExactlyOnceWith(actor.id, expect.stringContaining('You are in control of it now'))
  // Declining a request for a read-only item needs no check of the item.
  const other = askForItem()
  fixture.validateItem.mockRejectedValue(new ControlNotGiven('upgrade-failed', 'Vendor renewal'))
  try {
    await respond(other.id, 'decline')
    expect(store.get(other.id)).toMatchObject({ state: 'declined' })
  } finally { fixture.validateItem.mockReset(); fixture.validateItem.mockResolvedValue(undefined) }
})

test('T-U-109 dismissing the request from Needs input cancels it and tells the agent', async () => {
  const record = askForItem('cate-ask')
  await fixture.handlers.get('interrupt:clear')!(event(), { id: record.id })
  expect(store.get(record.id)).toMatchObject({ resolution: 'cancel' })
  await told()
  expect(fixture.deliver).toHaveBeenCalledExactlyOnceWith(actor.id, expect.stringContaining('cancelled your request to change Vendor renewal (itm_7c2e19)'))
  expect(fixture.applyItem).not.toHaveBeenCalled()
})

// Extension Sources REQ-007 c9: sending a suggested file approves it, and nothing else does.
const grants = vi.hoisted(() => ({ window: vi.fn(async (_id: number, file: string) => file), persist: vi.fn(async (_file: string) => {}), forward: vi.fn() }))
vi.mock('../ipc/pathValidation', () => ({ grantFileAccess: grants.window }))
vi.mock('../grantedPathStore', () => ({ recordPersistentGrant: grants.persist }))
vi.mock('../runtime/runtimeManager', () => ({ forwardFileGrant: grants.forward }))

function suggested(source: Interrupt['source'] = 'ask_user') {
  const files = ['orders.xlsx', 'products.xlsx', 'unrelated.xlsx'].map(name => { const file = path.join(fs.realpathSync.native(dir), name); fs.writeFileSync(file, ''); return file })
  const file = (suggestions: string[]) => ({ title: 'Sheet', extensionTitle: 'Orders', formats: ['xlsx'], readDescription: 'Shows.', changeDescription: 'Edits.', suggestions })
  const record = store.create({ actor, workspaceId: 'ws', source, dialogId: 'dialog', affordances: { accept: true, decline: true, cancel: true },
    payload: { questions: [{ text: 'Orders?', file: file([files[0]]) }, { text: 'Products?', file: file([files[1]]) }] } })
  grants.window.mockClear(); grants.persist.mockClear(); grants.forward.mockClear()
  const send = async (choices: string[][], resolution = 'accept') => fixture.handlers.get('interrupt:respond')!(event(), { id: record.id, resolution, ...(resolution === 'accept' ? { answer: { choices } } : {}) })
  const left = (index: number) => fixture.handlers.get('interrupt:suggested-files')!(event(), record.id, index)
  return { files, record, send, left }
}

test('T-U-170 sending a suggested file approves exactly that file, then answers', async () => {
  const { files, record, send } = suggested()
  await send([[files[0], 'read-write', 'open'], []])
  expect(grants.persist.mock.calls).toStrictEqual([[files[0]]])
  expect(grants.window.mock.calls).toStrictEqual([[7, files[0]]])
  expect(grants.forward.mock.calls).toStrictEqual([[files[0], 7]])
  expect(store.get(record.id)).toMatchObject({ state: 'answered', answer: { choices: [[files[0], 'read-write', 'open'], []] } })
})

test('T-U-170 a path that was not suggested for that question, a new file, or a declined question approves nothing', async () => {
  for (const choose of [(f: string[]) => [[f[2], 'read', 'open'], []], (f: string[]) => [[f[1], 'read', 'open'], []], (f: string[]) => [[f[0], 'read-write', 'create'], []], (f: string[]) => [[f[0], '', 'open'], []]]) {
    const { files, send } = suggested()
    await send(choose(files))
    expect(grants.window).not.toHaveBeenCalled(); expect(grants.persist).not.toHaveBeenCalled()
  }
  const declined = suggested()
  await declined.send([], 'decline')
  expect(grants.persist).not.toHaveBeenCalled()
  const other = suggested('cate-ask')
  await other.send([[other.files[0], 'read', 'open'], []])
  expect(grants.persist).not.toHaveBeenCalled()
})

test('T-U-170 when one confirmed file has gone, nothing is approved and the question stays open', async () => {
  const { files, record, send, left } = suggested()
  expect(left(0)).toStrictEqual([files[0]])
  fs.rmSync(files[1])
  expect(left(1)).toStrictEqual([])
  expect(left(9)).toStrictEqual([])
  const error = await send([[files[0], 'read', 'open'], [files[1], 'read', 'open']]).catch((caught: Error) => caught) as Error
  expect(shownText(error.message)).toBe("products.xlsx can't be found.")
  expect(grants.persist).not.toHaveBeenCalled()
  expect(store.get(record.id)?.state).toBe('pending')
  await send([[files[0], 'read', 'open'], []])
  expect(left(0)).toStrictEqual([])
})
