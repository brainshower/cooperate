import { QuestionSlideoutHost } from '../questionSlideout/QuestionSlideout'
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Interrupt, PanelState, WorkspaceState } from '../../shared/types'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { getActivePanelId, setActivePanel } from '../lib/activePanel'
import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { useChatsStore } from '../stores/chatsStore'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
import { panelInterrupts, panelNeedsInput, useInterruptStore } from './interruptStore'

import { PanelOwnerZone } from '../panelHeader/PanelOwnerZone'
import { PanelHost } from '../panels/PanelHost'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { presentAnswer, useAnswerSessions } from './answerSessions'
import { useCodingStore } from '../../agent/renderer/codingStore'

// Isolate panel bodies; the needs-you mount under test is the production shared chrome.
vi.mock('../panels/registry', () => ({
  getPanelDef: () => ({ canLiveOnCanvas: true }),
  renderPanelComponent: (panel: PanelState) => <div data-panel-body={panel.type} />,
}))
import { NeedsInputSection, revealInterrupt, revealInterruptResource } from './NeedsInputSection'
import { useExtensionsStore } from '../stores/extensionsStore'
import { hasSharedAnswer } from '../../shared/interruptPresentation'
import { t as translate } from '../../shared/i18n'
import type { ExtensionApproval } from '../../shared/extensionData'
import type { AccessEntry } from '../../shared/extensionDeclaration'
const extensionOpens = vi.hoisted(() => ({ showExtension: vi.fn(async () => {}), openExtensionItemAsUser: vi.fn(async () => {}) }))
vi.mock('../extensions/openExtensionItem', () => extensionOpens)

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const actor = { id: 'terminal:one', displayName: 'Ada', kind: 'agent' as const, color: '#123456' }
const ask = (overrides: Partial<Interrupt> = {}): Interrupt => ({
  id: 'ask', actor, workspaceId: 'ws-a', askerPanelId: 'terminal-a', source: 'cate-ask',
  reason: 'disambiguate-input', blocking: true, reversibility: 'reversible', tier: 'active',
  affordances: { accept: true, decline: true, cancel: true },
  payload: { questions: [{ text: 'Which source?\nPlease be precise.' }] }, createdAt: 1_000,
  state: 'pending', ...overrides,
})
const workspace = (id: string, name: string, panels: WorkspaceState['panels'] = {}): WorkspaceState => ({
  id, name, color: '#999999', rootPath: `/${id}`, panels,
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  useAnswerSessions.setState({ sessions: [] })
  useCodingStore.setState({ panels: {} })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.useFakeTimers()
  vi.setSystemTime(61_000)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  useWindowPanelStore.setState({ panels: [] })
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useAppStore.setState({
    selectedWorkspaceId: 'ws-a',
    workspaces: [workspace('ws-a', 'Alpha'), workspace('ws-b', 'Beta')],
    selectWorkspace: async (id: string) => { useAppStore.setState({ selectedWorkspaceId: id }); return true },
  } as never)
  useSettingsStore.setState({ sidebarLayout: { left: ['workspaces'], right: ['cateAgent', 'explorer', 'git', 'search'] } } as never)
  useUIStore.setState({
    activeLeftSidebarView: 'workspaces', activeRightSidebarView: null,
    leftSidebarHidden: false, rightSidebarHidden: true,
  })
  ;(window as unknown as { electronAPI: Partial<Window['electronAPI']> }).electronAPI = {
    projectChatsSave: vi.fn(async () => undefined) as never,
    interruptClear: vi.fn().mockResolvedValue(undefined),
    interruptRespond: vi.fn().mockResolvedValue(undefined),
    focusWindowPanel: vi.fn().mockResolvedValue(undefined),
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  releaseWorkspaceDockStore('ws-a')
  releaseWorkspaceDockStore('ws-b')
  setActivePanel(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function render(node: React.ReactNode): void {
  act(() => root.render(node))
}
function click(element: Element): void {
  act(() => (element as HTMLElement).click())
}
function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-interrupt-id]')]
}

it.each(['map', 'board'] as const)('keeps passive %s changes out of Needs Input and its counts', kind => {
  const arrivals = Array.from({ length: 4 }, (_, index) => ask({ id: `arrival-${index}`, source: 'ask_user', reason: 'inform', tier: 'passive', blocking: false, affordances: {}, payload: { message: 'Research: 3 changes ready to review', [kind === 'map' ? 'mapId' : 'boardId']: 'store', handoffCursor: `2026-09-16:${index + 1}` } }))
  useInterruptStore.setState({ pending: arrivals })
  render(<NeedsInputSection />)
  expect(document.querySelector('[aria-label="Needs Input"]')).toBeNull()
  act(() => useInterruptStore.setState({ pending: [...arrivals, ask()] }))
  expect(rows().map(row => row.dataset.interruptId)).toStrictEqual(['ask'])
  expect(document.querySelector('[aria-label="1 pending"]')).not.toBeNull()
  expect(document.querySelector('[data-pending-actor-group]')).toBeNull()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it.each(['map', 'board'] as const)('Reveal opens a %s handoff whose original surface has closed', async kind => {
  const original = useAppStore.getState()
  const createMap = vi.fn(), createKanban = vi.fn()
  useAppStore.setState({ createMap, createKanban } as never)
  const record = ask({ source: 'ask_user', reason: 'inform', surfaceId: 'closed-panel', tier: 'passive', blocking: false, affordances: {}, payload: { message: 'Changes ready', handoffCursor: '2026-09-16:3', ...(kind === 'map' ? { mapId: 'store-id' } : { boardId: 'store-id' }) } })
  useInterruptStore.setState({ pending: [record] })
  try {
    await revealInterrupt(record.id)
    expect(kind === 'map' ? createMap : createKanban).toHaveBeenCalledWith('ws-a', 'store-id', undefined, { target: 'canvas', focus: true })
  } finally { useAppStore.setState({ createMap: original.createMap, createKanban: original.createKanban }) }
})

it('T-U-4.1.33 groups eligible records with the current workspace first and renders complete ordered rows', () => {
  useAppStore.setState({
    selectedWorkspaceId: 'ws-b',
    workspaces: [
      workspace('ws-a', 'Alpha', { browser: { id: 'browser', type: 'browser', title: 'Archive Login', isDirty: false } as never }),
      workspace('ws-b', 'Beta'),
    ],
  })
  useWindowPanelStore.setState({ panels: [{ panelId: 'remote-doc', type: 'document', title: 'Remote Notes', workspaceId: 'ws-b', ownerWindowId: 9, ownerWindowType: 'dock' }] })
  useInterruptStore.setState({ pending: [
    ask({ id: 'later', workspaceId: 'ws-a', createdAt: 20_000, surfaceId: 'browser' }),
    ask({ id: 'current', workspaceId: 'ws-b', createdAt: 10_000, surfaceId: 'remote-doc', actor: { ...actor, displayName: 'Bo', color: '#abcdef' } }),
    ask({ id: 'acquire', workspaceId: 'ws-a', createdAt: 5_000, reason: 'acquire', payload: { site: 'archive.example', panelId: 'browser' }, surfaceId: 'browser' }),
    ask({ id: 'hook', workspaceId: 'ws-b', createdAt: 30_000, source: 'terminal-hook', affordances: {}, payload: { questions: [] } }),
    ask({ id: 'escalation', workspaceId: 'ws-a', createdAt: 40_000, affordances: { cancel: true }, payload: { message: 'Ada gave up waiting on: Which source?\r\nPlease be precise.' } }),
    ask({ id: 'ineligible', affordances: {} }),
    ask({ id: 'resolved', state: 'answered' }),
  ], resolvedIds: [] })

  render(<NeedsInputSection />)

  const region = document.querySelector('[role=region][aria-label="Needs Input"]')
  expect(region).not.toBeNull()
  expect(region?.textContent).toContain('Needs Input')
  expect(region?.textContent).toContain('5')
  expect([...region!.querySelectorAll('[data-workspace-group]')].map(group => group.getAttribute('data-workspace-group'))).toStrictEqual(['ws-b', 'ws-a'])
  expect(rows().map(row => row.dataset.interruptId)).toStrictEqual(['current', 'hook', 'acquire', 'later', 'escalation'])
  expect(rows()[0].textContent).toContain('Bo')
  expect((rows()[0].querySelector('[data-actor-dot]') as HTMLElement).style.backgroundColor).toBe('rgb(171, 205, 239)')
  expect(rows()[0].textContent).toContain('Which source?')
  expect(rows()[0].textContent).not.toContain('Please be precise.')
  expect(rows()[0].textContent).toContain('Remote Notes')
  expect(rows()[0].textContent).toContain('51s')
  expect(rows()[2].textContent).toContain('needs you to log in to archive.example')
  expect(rows()[2].textContent).toContain('Archive Login')
  expect(rows()[1].textContent).toContain('waiting for permission in the terminal')
  expect(rows()[1].textContent).toContain('answer in the terminal')
  expect(rows()[4].querySelector('button')?.getAttribute('aria-label')).toBe('Reveal Ada gave up waiting on: Which source?')
  expect(rows()[4].textContent).toContain('Ada gave up waiting on: Which source?')
  expect(rows()[4].textContent).not.toContain('Please be precise.')
})

it('T-I-24.2.08 a terminal caller\'s journal approval reads "{{name}} wants to read the optimization journal" in Needs input', () => {
  useAppStore.setState({ selectedWorkspaceId: 'ws-a', workspaces: [workspace('ws-a', 'Alpha')] })
  const journal = (callerKind: 'terminal' | 'agent', id: string) => ask({ id, source: 'external-tool', reason: 'authorize', tier: 'timeSensitive', payload: { toolApproval: {
    variant: 'journal', callerKind, toolId: 'cooperate-journal', service: 'CoOperate', action: 'read-journal', group: 'reads', catchAll: false,
    items: [{ id: 'journal', summary: 'cooperate dev journal summary', args: { command: 'summary', folders: [], filters: {} }, schemaRef: { type: 'object' } }],
  } } })
  useInterruptStore.setState({ pending: [journal('terminal', 'terminal-journal')], resolvedIds: [] })
  render(<NeedsInputSection />)
  expect(rows().map(row => row.dataset.interruptId)).toStrictEqual(['terminal-journal'])
  expect(rows()[0].textContent).toContain('Ada wants to read the optimization journal')
  expect(rows()[0].textContent).not.toMatch(/read journal|read-journal|\bsend\b/)
})

it('T-U-4.1.33 hides the section when there are no eligible pending records', () => {
  useInterruptStore.setState({ pending: [ask({ affordances: {} }), ask({ state: 'cancelled' })], resolvedIds: [] })
  render(<NeedsInputSection />)
  expect(document.querySelector('[role=region]')).toBeNull()
})

it('T-U-4.1.34 keeps records in the mirror and dispatches clear/respond only through preload', async () => {
  const sectionSource = readFileSync('src/renderer/interrupts/NeedsInputSection.tsx', 'utf8')
  const mirrorSource = readFileSync('src/renderer/interrupts/interruptStore.ts', 'utf8')
  expect(sectionSource).not.toMatch(/main\/interrupts|createInterruptStore|\.resolve\(|\.create\(/)
  expect(sectionSource).not.toMatch(/useState\s*<\s*Interrupt|useState\s*\(\s*\[\s*\]/)
  expect(mirrorSource).not.toMatch(/main\/interrupts|createInterruptStore|\.resolve\(|\.create\(/)

  useInterruptStore.setState({ pending: [ask()], resolvedIds: [] })
  getOrCreateWorkspaceDockStore('ws-a').getState().dockPanel('terminal-a', 'center')
  render(<><NeedsInputSection /><QuestionSlideoutHost /></>)
  visibleTerminal()
  click(document.querySelector('button[aria-label^="Reveal"]')!)
  await act(async () => {})
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Archive')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  click([...document.querySelectorAll('button')].find(button => button.textContent === 'Send')!)
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept', answer: { choices: [[]], text: 'Archive' } })
})

it('T-I-075 Skip resolves through IPC and terminal hooks expose reveal plus clear, never an answer control', () => {
  useInterruptStore.setState({ pending: [ask({ id: 'hook', source: 'terminal-hook', affordances: {}, payload: { questions: [] } })], resolvedIds: [] })
  render(<NeedsInputSection />)
  expect(host.textContent).toContain('answer in the terminal')
  expect(document.querySelector('button[aria-label^="Reveal"]')).not.toBeNull()
  expect(document.querySelector('button[aria-label="Skip"]')).not.toBeNull()
  expect(document.querySelector('button[aria-label^="Answer"]')).toBeNull()
  click(document.querySelector('button[aria-label="Skip"]')!)
  expect(window.electronAPI.interruptClear).toHaveBeenCalledExactlyOnceWith({ id: 'hook' })
})

it('T-U-4.1.36 reveal switches workspace, T-I-079 prefers the concerned panel, and opens the cate-ask form after reveal', async () => {
  const record = ask({ id: 'surface', workspaceId: 'ws-b', surfaceId: 'browser-b', askerPanelId: 'terminal-b' })
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha'), workspace('ws-b', 'Beta', {
    'browser-b': { id: 'browser-b', type: 'browser', title: 'Browser', isDirty: false } as never,
    'terminal-b': { id: 'terminal-b', type: 'terminal', title: 'Terminal', isDirty: false } as never,
  })], selectWorkspace: async (id: string) => {
    useAppStore.setState({ selectedWorkspaceId: id })
    getOrCreateWorkspaceDockStore(id).getState().dockPanel('browser-b', 'center')
  } })
  useInterruptStore.setState({ pending: [record], resolvedIds: [] })
  render(<QuestionSlideoutHost />)
  const anchor = visibleTerminal('browser-b'); anchor.dataset.workspaceId = 'ws-b'

  if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })

  expect(useAppStore.getState().selectedWorkspaceId).toBe('ws-b')
  expect(getActivePanelId()).toBe('browser-b')
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('Which source?')
  act(() => vi.advanceTimersByTime(50))
  expect(document.activeElement).toBe(document.querySelector('textarea'))
})

it('T-U-4.1.36 targets the exact sidebar or hosted chat encoded by the actor, then focuses its dialog', async () => {
  const chats = [
    // The Voice view's conversations are voice conversations; a typed chat is never shown there (Voice Chats in Nav INV-01).
    { id: 'sidebar-chat', title: 'Sidebar', createdAt: 1, updatedAt: 1, voice: { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key' as const, lastActiveAt: 1, overviewAutoOpened: false } },
    { id: 'typed-no-window', title: 'Typed', createdAt: 1, updatedAt: 1 },
    { id: 'host-a', title: 'First', hostPanelId: 'agent-panel', createdAt: 2, updatedAt: 2 },
    { id: 'host-b', title: 'Second', hostPanelId: 'agent-panel', createdAt: 3, updatedAt: 3 },
  ]
  useChatsStore.setState({ chatsByRoot: { '/ws-a': chats }, loadedRoots: { '/ws-a': true } })
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', {
    'agent-panel': { id: 'agent-panel', type: 'cateAgent', title: 'Agent', isDirty: false } as never,
    terminal: { id: 'terminal', type: 'terminal', title: 'Terminal', isDirty: false } as never,
    browser: { id: 'browser', type: 'browser', title: 'Browser', isDirty: false } as never,
  })] })
  getOrCreateWorkspaceDockStore('ws-a').getState().dockPanel('agent-panel', 'center')
  getOrCreateWorkspaceDockStore('ws-a').getState().dockPanel('terminal', 'center')
  getOrCreateWorkspaceDockStore('ws-a').getState().dockPanel('browser', 'center')

  const sidebar = ask({ id: 'sidebar', source: 'ask_user', askerPanelId: 'cate-direct:sidebar-chat', actor: { ...actor, id: 'cate-agent:ws-a:cate-direct:sidebar-chat' } })
  useInterruptStore.setState({ pending: [sidebar], resolvedIds: [] })
  await act(async () => { await revealInterrupt(sidebar.id) })
  expect(useCateAgentStore.getState().byWs['ws-a']?.activeChatId).toBe('sidebar-chat')
  expect(useUIStore.getState()).toMatchObject({ activeRightSidebarView: 'cateAgent', rightSidebarHidden: false })
  expect(useChatsStore.getState().getChat('/ws-a', 'sidebar-chat')!.hostPanelId).toBeUndefined()

  // A voice conversation whose record wrongly names a window that is gone is still shown in the Voice view: no window is made for it.
  useChatsStore.getState().moveChat('/ws-a', 'sidebar-chat', 'gone-panel')
  const panelsBefore = Object.keys(useAppStore.getState().workspaces[0].panels).length
  useCateAgentStore.getState().setActiveChat('ws-a', '')
  await act(async () => { await revealInterrupt(sidebar.id) })
  expect(Object.keys(useAppStore.getState().workspaces[0].panels).length).toBe(panelsBefore)
  expect(useChatsStore.getState().getChat('/ws-a', 'sidebar-chat')!.hostPanelId).toBe('gone-panel')
  useChatsStore.getState().moveChat('/ws-a', 'sidebar-chat', null)
  useCateAgentStore.getState().setActiveChat('ws-a', 'sidebar-chat')

  // A typed chat with no window is given one; the Voice view keeps the conversation it had.
  const typed = ask({ id: 'typed', source: 'ask_user', askerPanelId: 'cate-direct:typed-no-window', actor: { ...actor, id: 'cate-agent:ws-a:cate-direct:typed-no-window' } })
  useInterruptStore.setState({ pending: [typed], resolvedIds: [] })
  await act(async () => { await revealInterrupt(typed.id) })
  expect(useCateAgentStore.getState().byWs['ws-a']?.activeChatId).toBe('sidebar-chat')
  await vi.waitFor(() => expect(useChatsStore.getState().getChat('/ws-a', 'typed-no-window')!.hostPanelId).toBeTruthy())

  const hosted = ask({ id: 'hosted', source: 'extension-dialog', askerPanelId: 'agent-panel', actor: { ...actor, id: 'cate-agent:ws-a:cate-direct:host-b' } })
  useInterruptStore.setState({ pending: [hosted], resolvedIds: [] })
  await act(async () => { await revealInterrupt(hosted.id) })
  expect(getActivePanelId()).toBe('agent-panel')
  expect(useCateAgentStore.getState().activeChatByPanel['agent-panel']).toBe('host-b')
  expect(useCateAgentStore.getState().activeChatByPanel['agent-panel']).not.toBe('host-a')

  const hook = ask({ id: 'hook-reveal', source: 'terminal-hook', askerPanelId: 'terminal', affordances: {}, payload: { questions: [] } })
  useInterruptStore.setState({ pending: [hook], resolvedIds: [] })
  await act(async () => { await revealInterrupt(hook.id) })
  expect(getActivePanelId()).toBe('terminal')

  useUIStore.setState({ activeRightSidebarView: null, rightSidebarHidden: true })
  const acquire = ask({ id: 'acquire-reveal', source: 'ask_user', reason: 'acquire', surfaceId: 'browser', askerPanelId: 'cate-direct:sidebar-chat', actor: { ...actor, id: 'cate-agent:ws-a:cate-direct:sidebar-chat' }, payload: { site: 'archive.example', panelId: 'browser' } })
  useInterruptStore.setState({ pending: [acquire], resolvedIds: [] })
  await act(async () => { await revealInterrupt(acquire.id) })
  expect(getActivePanelId()).toBe('browser')
  expect(useUIStore.getState()).toMatchObject({ activeRightSidebarView: null, rightSidebarHidden: true })
})

// The asking chat renders only after Reveal shows it, so the
// card's first layout pass is not visible. Reveal must still focus the card.
function revealChatScene() {
  const chats = [
    { id: 'sidebar-chat', title: 'Sidebar', createdAt: 1, updatedAt: 1 },
    { id: 'other-chat', title: 'Other', createdAt: 2, updatedAt: 2 },
    { id: 'host-a', title: 'First', hostPanelId: 'agent-panel', createdAt: 3, updatedAt: 3 },
    { id: 'host-b', title: 'Second', hostPanelId: 'agent-panel', createdAt: 4, updatedAt: 4 },
  ]
  useChatsStore.setState({ chatsByRoot: { '/ws-a': chats }, loadedRoots: { '/ws-a': true } })
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', {
    'agent-panel': { id: 'agent-panel', type: 'cateAgent', title: 'Agent', isDirty: false } as never,
  })] })
  getOrCreateWorkspaceDockStore('ws-a').getState().dockPanel('agent-panel', 'center')
  const composer = document.createElement('textarea')
  composer.dataset.composer = ''
  document.body.appendChild(composer)
  composer.focus()
  /** The chat's element, mounted the way the sidebar or hosted panel mounts it once shown. */
  const mountChat = (chatId: string) => {
    const element = visiblePanel(`chat-${chatId}`)
    delete element.dataset.panelHost
    element.dataset.interruptChat = `cate-direct:${chatId}`
    return element
  }
  return { composer, mountChat }
}
const sidebarAsk = ask({ id: 'sidebar-reveal', source: 'ask_user', askerPanelId: 'cate-direct:sidebar-chat', actor: { ...actor, id: 'cate-agent:ws-a:cate-direct:sidebar-chat' } })
const hostedAsk = ask({ id: 'hosted-reveal', source: 'ask_user', askerPanelId: 'agent-panel', actor: { ...actor, id: 'cate-agent:ws-a:cate-direct:host-b' } })

it.each([
  ['opens the hidden sidebar', sidebarAsk, 'sidebar-chat', () => {}],
  ['switches the sidebar\'s active chat', sidebarAsk, 'sidebar-chat', () => {
    useUIStore.setState({ activeRightSidebarView: 'cateAgent', rightSidebarHidden: false })
    useCateAgentStore.getState().setActiveChat('ws-a', 'other-chat')
  }],
  ['switches a hosted Cate Agent panel\'s chat', hostedAsk, 'host-b', () => useCateAgentStore.getState().setPanelActiveChat('agent-panel', 'host-a')],
] as const)('T-I-083 / T-U-4.1.36 a Reveal that %s focuses the card once the asking chat renders', async (_label, record, chatId, arrange) => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const { composer, mountChat } = revealChatScene()
  try {
    arrange()
    render(<QuestionSlideoutHost />)
    act(() => useInterruptStore.setState({ pending: [record], resolvedIds: [] }))
    // Nothing shows the asking chat yet, so the arrival presents nothing.
    expect(document.querySelector('[data-interrupt-floating]')).toBeNull()
    if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })
    expect(document.querySelector(`[data-interrupt-floating="${record.id}"]`)).toBeNull()
    expect(document.activeElement).toBe(composer)
    // The shown chat mounts a frame later.
    act(() => vi.advanceTimersByTime(16))
    const chat = mountChat(chatId)
    act(() => vi.advanceTimersByTime(32))
    const overlay = document.querySelector<HTMLElement>(`[data-interrupt-floating="${record.id}"]`)!
    expect(overlay).not.toBeNull()
    expect(chat.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(composer)
  } finally { composer.remove() }
})

it.each(['none', 'camera', 'pointer', 'keyboard'] as const)('T-I-083 / T-U-4.1.36 delayed Reveal with %s intervening action', async action => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const { composer, mountChat } = revealChatScene()
  const canvas = getOrCreateCanvasStoreForPanel('focus-test')
  try {
    render(<QuestionSlideoutHost />)
    act(() => useInterruptStore.setState({ pending: [sidebarAsk], resolvedIds: [] }))
    await act(async () => { await revealInterrupt(sidebarAsk.id) })
    act(() => vi.advanceTimersByTime(2_000))
    expect(document.querySelector('[data-question-slideout]')).toBeNull()
    if (action === 'camera') act(() => canvas.getState().setViewportOffset({ x: 100, y: 0 }))
    if (action === 'pointer') act(() => { composer.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    if (action === 'keyboard') act(() => { composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    mountChat('sidebar-chat')
    act(() => vi.advanceTimersByTime(32))
    expect(document.querySelector('[data-question-slideout]')).not.toBeNull()
    expect(document.activeElement).toBe(composer)
  } finally { composer.remove(); releaseCanvasStoreForPanel('focus-test') }
})

it.each(['empty', 'cancelled'] as const)('T-U-4.1.36 keydown preserves store identity with %s sessions', async state => {
  const { composer } = revealChatScene()
  try {
    render(<QuestionSlideoutHost />)
    if (state === 'cancelled') {
      act(() => useInterruptStore.setState({ pending: [sidebarAsk], resolvedIds: [] }))
      await act(async () => { await revealInterrupt(sidebarAsk.id) })
      act(() => { composer.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
      expect(useAnswerSessions.getState().sessions[0].focusPending).toBe(false)
    }
    const before = useAnswerSessions.getState()
    const changed = vi.fn()
    const unsubscribe = useAnswerSessions.subscribe(changed)
    try {
      act(() => { composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
      expect(useAnswerSessions.getState().sessions).toBe(before.sessions)
      expect(useAnswerSessions.getState()).toBe(before)
      expect(changed).not.toHaveBeenCalled()
    } finally { unsubscribe() }
  } finally { composer.remove() }
})

it.each(['none', 'pointer', 'camera'] as const)('T-I-083 / T-U-4.1.36 re-Reveal after earlier %s action preserves typing focus when a chat mounts 100 ms later', async action => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const { composer, mountChat } = revealChatScene()
  const canvas = getOrCreateCanvasStoreForPanel('re-reveal-test')
  try {
    render(<QuestionSlideoutHost />)
    const chat = mountChat('sidebar-chat')
    act(() => useInterruptStore.setState({ pending: [sidebarAsk], resolvedIds: [] }))
    expect(document.activeElement).toBe(composer)
    if (action === 'pointer') act(() => { composer.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    if (action === 'camera') act(() => canvas.getState().setViewportOffset({ x: 100, y: 0 }))
    act(() => vi.advanceTimersByTime(5_000))
    act(() => document.querySelector('[data-question-slideout]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    chat.remove()
    composer.focus()
    await act(async () => { await revealInterrupt(sidebarAsk.id) })
    act(() => vi.advanceTimersByTime(100))
    mountChat('sidebar-chat')
    act(() => vi.advanceTimersByTime(32))
    expect(document.activeElement).toBe(composer)
  } finally { composer.remove(); releaseCanvasStoreForPanel('re-reveal-test') }
})

it('AUX-4.1.40 treats a partial true affordance as eligible and an all-false object as ineligible', () => {
  useInterruptStore.setState({ pending: [ask({ id: 'cancel-only', affordances: { cancel: true } }), ask({ id: 'all-false', affordances: { accept: false, decline: false, cancel: false } })], resolvedIds: [] })
  render(<NeedsInputSection />)
  expect(rows().map(row => row.dataset.interruptId)).toStrictEqual(['cancel-only'])
})

it('AUX-4.1.41 removes an open terminal form when another window resolves its mirrored record', async () => {
  useInterruptStore.setState({ pending: [ask()], resolvedIds: [] })
  getOrCreateWorkspaceDockStore('ws-a').getState().dockPanel('terminal-a', 'center')
  render(<QuestionSlideoutHost />)
  visibleTerminal()
  await act(async () => { await revealInterrupt('ask') })
  expect(document.querySelector('[role=dialog]')).not.toBeNull()
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['ask'] }))
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

function visibleTerminal(panelId = 'terminal-a') {
  const terminal = document.createElement('div')
  terminal.dataset.terminalPanelId = panelId
  terminal.dataset.workspaceId = 'ws-a'
  host.appendChild(terminal)
  vi.spyOn(terminal, 'getBoundingClientRect').mockReturnValue({ x: 40, y: 40, left: 40, top: 40, right: 340, bottom: 340, width: 300, height: 300 } as DOMRect)
  return terminal
}

function visiblePanel(panelId = 'agent-panel') {
  const panel = visibleTerminal(panelId)
  delete panel.dataset.terminalPanelId
  panel.dataset.panelHost = panelId
  return panel
}

it.each(['cate-ask', 'ask_user', 'extension-dialog'] as const)('automatically shows %s approvals over a visible nonterminal requester', source => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render(<QuestionSlideoutHost />)
  const requester = visiblePanel()
  const target = visiblePanel('target')
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'takeover', source, reason: 'claim-return-request', askerPanelId: 'agent-panel', surfaceId: 'target', payload: { panelId: 'target' }, narrative: 'Please return control.' })] }))
  expect(document.querySelector('[data-interrupt-floating]')?.getAttribute('data-question-slideout')).toBe('ws-a:target')
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('Give it back')
  expect(requester.hasAttribute('inert')).toBe(false)
  expect(target.hasAttribute('inert')).toBe(false)
})

it('T-I-090 / T-U-071 groups requests per host without replacing drafts, retaining every unanswered group', async () => {
  render(<QuestionSlideoutHost />); visiblePanel(); visiblePanel('second-panel')
  const first = ask({ id: 'first', askerPanelId: 'agent-panel', createdAt: 1 })
  const second = ask({ id: 'second', askerPanelId: 'agent-panel', createdAt: 2 })
  const third = ask({ id: 'third', askerPanelId: 'second-panel', createdAt: 3 })
  act(() => useInterruptStore.setState({ pending: [first] }))
  const textarea = document.querySelector('textarea')!
  act(() => { textarea.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Keep my draft'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
  act(() => useInterruptStore.setState({ pending: [first, third, second] }))
  expect(document.querySelectorAll('[data-question-slideout]')).toHaveLength(2)
  expect(document.querySelectorAll('[data-question-group]')).toHaveLength(3)
  expect(document.querySelector('[data-question-group="first"] textarea')).toBe(textarea)
  await act(async () => { await revealInterrupt('second') })
  expect(document.querySelectorAll('[data-question-group]')).toHaveLength(3)
  act(() => useInterruptStore.setState({ pending: [first, third], resolvedIds: ['second'] }))
  expect(textarea.value).toBe('Keep my draft')
  expect(document.querySelectorAll('[data-question-group]')).toHaveLength(2)
})

it('T-U-067 uses the concerned panel even while the requester is hidden', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render(<QuestionSlideoutHost />)
  const requester = visiblePanel()
  requester.hidden = true
  visiblePanel('target')
  const record = ask({ id: 'hidden-requester', askerPanelId: 'agent-panel', surfaceId: 'target' })
  act(() => useInterruptStore.setState({ pending: [record] }))
  expect(document.querySelector('[data-question-slideout]')?.getAttribute('data-question-slideout')).toBe('ws-a:target')
  requester.remove()
  if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })
  expect(document.querySelector('[data-interrupt-floating]')?.getAttribute('data-question-slideout')).toBe('ws-a:target')
})

it('T-U-067 keeps the concerned target local even when its asker is remote', async () => {
  render(<QuestionSlideoutHost />)
  visiblePanel('target')
  useWindowPanelStore.setState({ panels: [{ workspaceId: 'ws-a', panelId: 'remote-agent', ownerWindowId: 22 }] as never })
  const record = ask({ id: 'remote', askerPanelId: 'remote-agent', surfaceId: 'target', reason: 'claim-return-request', payload: { panelId: 'target' } })
  act(() => useInterruptStore.setState({ pending: [record] }))
  if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })
  expect(window.electronAPI.focusWindowPanel).not.toHaveBeenCalledWith('remote-agent', 'remote')
  expect(document.querySelector('[data-question-slideout]')?.getAttribute('data-question-slideout')).toBe('ws-a:target')
})

it('shows sidebar chat questions once, with no embedded duplicate', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const chat = { id: 'sidebar', title: 'Chat', createdAt: 1, updatedAt: 1 }
  useChatsStore.setState({ chatsByRoot: { '/ws-a': [chat] }, loadedRoots: { '/ws-a': true } })
  const actorId = 'cate-agent:ws-a:cate-direct:sidebar'
  render(<QuestionSlideoutHost />)
  const chatElement = visiblePanel()
  delete chatElement.dataset.panelHost
  chatElement.dataset.interruptChat = 'cate-direct:sidebar'
  const record = ask({ id: 'sidebar-ask', source: 'ask_user', dialogId: 'dialog', askerPanelId: 'cate-direct:sidebar', actor: { ...actor, id: actorId } })
  act(() => useInterruptStore.setState({ pending: [record] }))
  expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1)
  expect(chatElement.hasAttribute('inert')).toBe(false)
  expect(document.querySelector('[data-interrupt-floating]')?.getAttribute('data-question-slideout')).toBe('ws-a:sidebar-chat')
})

it.each(['Yes', 'No', 'Decline'] as const)('keeps the extension confirm %s response intact in the shared overlay', async label => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const actorId = 'cate-agent:ws-a:agent-session'
  const request = { id: 'confirm-dialog', method: 'confirm' as const, title: 'Proceed?', message: 'Confirm the operation.' }
  useCodingStore.setState({ panels: { 'agent-session': { uiRequests: [request] } } as never })
  render(<QuestionSlideoutHost />)
  visiblePanel()
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'confirm', askerPanelId: 'agent-panel', source: 'extension-dialog', dialogId: request.id, actor: { ...actor, id: actorId } })] }))
  expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1)
  if (label === 'Decline') click(document.querySelector('[aria-label=More]')!)
  const button = [...document.querySelectorAll<HTMLButtonElement>('[data-interrupt-floating] button')].find(button => button.textContent === (label === 'Decline' ? 'Decline to answer' : label))!
  await act(async () => button.click())
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledWith(label === 'Decline'
    ? { id: 'confirm', resolution: 'decline' }
    : { id: 'confirm', resolution: 'accept', answer: { text: String(label === 'Yes') } })
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['confirm'] }))
  expect(document.querySelectorAll('button')).toHaveLength(0)
})

it('T-I-106 preserves extension editor prefills and drafts through Escape and Reveal', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const request = { id: 'edit-dialog', method: 'editor' as const, title: 'Edit the plan', prefill: 'Initial text' }
  useCodingStore.setState({ panels: { 'agent-session': { uiRequests: [request] } } as never })
  render(<QuestionSlideoutHost />)
  visiblePanel()
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'edit', askerPanelId: 'agent-panel', source: 'extension-dialog', dialogId: request.id, actor: { ...actor, id: 'cate-agent:ws-a:agent-session' } })] }))
  const textarea = document.querySelector('textarea')!
  expect(textarea.value).toBe('Initial text')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Edited text')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => document.querySelector('[data-question-slideout]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await act(async () => { await revealInterrupt('edit') })
  expect(document.querySelector('textarea')?.value).toBe('Edited text')
  await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Send')!.click() })
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledWith({ id: 'edit', resolution: 'accept', answer: { choices: [[]], text: 'Edited text' } })
})

it('AUX-4.1.81 opens a newly pending terminal ask in its focused visible window without a click', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render(<QuestionSlideoutHost />)
  visibleTerminal()
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'auto-open' })] }))
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('Which source?')
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['auto-open'] }))
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

// Phase 4 Ask Channel Gaps names this check AUX-4.1.82.
it.each(['unfocused', 'other-window', 'hidden', 'offscreen', 'clipped', 'other-workspace', 'terminal-hook'])(
  'T-I-107 %s arrival: the slideout shows only where its terminal can be seen, and a terminal-hook record never gets or replaces one', condition => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(condition !== 'unfocused')
    render(<QuestionSlideoutHost />)
    const terminal = visibleTerminal(condition === 'other-window' ? 'remote-terminal' : 'terminal-a')
    if (condition === 'hidden') terminal.style.visibility = 'hidden'
    if (condition === 'clipped') { host.style.overflowX = 'hidden'; host.style.overflowY = 'hidden'; vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({ left: 400, right: 700, top: 40, bottom: 340 } as DOMRect) }
    if (condition === 'offscreen') vi.mocked(terminal.getBoundingClientRect).mockReturnValue({ left: -400, right: -100, top: 40, bottom: 340, width: 300, height: 300 } as DOMRect)
    if (condition === 'other-workspace') terminal.dataset.workspaceId = 'ws-b'
    const record = ask({ id: `silent-${condition}`, ...(condition === 'terminal-hook' ? { source: 'terminal-hook' as const } : {}) })
    act(() => useInterruptStore.setState({ pending: [record] }))
    expect(!!document.querySelector('[role=dialog]')).toBe(['unfocused', 'offscreen', 'clipped'].includes(condition))
    focus.mockReturnValue(true)
    terminal.style.visibility = 'visible'
    act(() => { window.dispatchEvent(new Event('focus')); useInterruptStore.setState({ pending: [{ ...record }] }) })
    expect(!!document.querySelector('[role=dialog]')).toBe(['unfocused', 'hidden', 'offscreen', 'clipped'].includes(condition))
    if (condition === 'terminal-hook') {
      const active = ask({ id: 'keep-terminal-form' })
      act(() => useInterruptStore.setState({ pending: [active] }))
      expect(document.querySelector('[role=dialog]')).not.toBeNull()
      act(() => useInterruptStore.setState({ pending: [active, { ...record, id: 'new-embedded-arrival' }] }))
      expect(document.querySelector('[data-interrupt-floating]')?.getAttribute('data-interrupt-floating')).toBe(active.id)
    }
  },
)

it('anchors to the visible requesting panel and follows transform-only motion', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render(<QuestionSlideoutHost />)
  const terminal = visibleTerminal()
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'anchored' })] }))
  const overlay = document.querySelector<HTMLElement>('[data-interrupt-floating]')!
  expect(overlay.style.left).toBe('40px')
  expect(overlay.style.top).toBe('75px')
  expect(overlay.style.width).toBe('300px')
  expect(terminal.hasAttribute('inert')).toBe(false)
  vi.mocked(terminal.getBoundingClientRect).mockReturnValue({ left: 150, right: 550, top: 200, bottom: 600, width: 400, height: 400 } as DOMRect)
  act(() => vi.advanceTimersByTime(32))
  expect(overlay.style.left).toBe('220px')
  expect(overlay.style.top).toBe('235px')
  expect(overlay.style.width).toBe('330px')
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['anchored'] }))
  expect(terminal.hasAttribute('inert')).toBe(false)
})

// Show Related's camera fit can bring a sub-agent's question card on screen;
// the card must not take keyboard focus from the user's composer.
it('T-I-083 / T-U-012 an answer card focuses once when presented, never when a camera move brings it back on screen', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render(<QuestionSlideoutHost />)
  const terminal = visibleTerminal()
  const composer = document.createElement('textarea')
  composer.dataset.composer = ''
  document.body.appendChild(composer)
  try {
    act(() => useInterruptStore.setState({ pending: [ask({ id: 'pan-back' })] }))
    const overlay = document.querySelector<HTMLElement>('[data-interrupt-floating="pan-back"]')!
    expect(overlay.contains(document.activeElement)).toBe(true)
    // The slideout follows its window off screen without losing its draft.
    vi.mocked(terminal.getBoundingClientRect).mockReturnValue({ left: -900, right: -600, top: 40, bottom: 340, width: 300, height: 300 } as DOMRect)
    act(() => vi.advanceTimersByTime(32))
    expect(document.querySelector('[data-question-slideout]')).toBe(overlay)
    act(() => composer.focus())
    expect(document.activeElement).toBe(composer)
    // A camera move (the Show Related fit) brings the anchor back on screen.
    vi.mocked(terminal.getBoundingClientRect).mockReturnValue({ left: 40, right: 340, top: 40, bottom: 340, width: 300, height: 300 } as DOMRect)
    act(() => vi.advanceTimersByTime(32))
    expect(overlay.style.display).toBe('')
    expect(terminal.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(composer)
    // Reveal must not steal typing focus.
    await act(async () => { await revealInterrupt('pan-back') })
    act(() => vi.advanceTimersByTime(32))
    expect(document.activeElement).toBe(composer)
  } finally { composer.remove() }
})

it('G-7: preserves right-edge geometry when a floating sidebar flyout opens', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render(<QuestionSlideoutHost />)
  visibleTerminal()
  const flyout = document.createElement('div')
  flyout.dataset.sidebarFlyout = 'workspaces'
  document.body.appendChild(flyout)
  const bounds = vi.spyOn(flyout, 'getBoundingClientRect').mockReturnValue({ left: 200, right: 500, top: 0, bottom: 768, width: 300, height: 768 } as DOMRect)
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'clamped' })] }))
  const overlay = document.querySelector<HTMLElement>('[data-interrupt-floating]')!
  expect(overlay.style.left).toBe('40px')
  expect(overlay.style.width).toBe('300px')
  bounds.mockReturnValue({ left: 0, right: 100, top: 0, bottom: 768, width: 100, height: 768 } as DOMRect)
  act(() => vi.advanceTimersByTime(32))
  expect(overlay.style.left).toBe('40px')
  expect(overlay.style.width).toBe('300px')
  flyout.style.display = 'none'
  act(() => vi.advanceTimersByTime(32))
  expect(overlay.style.left).toBe('40px')
  expect(overlay.style.width).toBe('300px')
  flyout.remove()
})

it('T-I-081 keeps host and other panels usable; Escape never hides or responds', async () => {
  const outside = vi.fn()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render(<><button onClick={outside}>Outside control</button><QuestionSlideoutHost /></>)
  const terminal = visibleTerminal()
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'panel-modal' })] }))
  expect(terminal.hasAttribute('inert')).toBe(false)
  click([...document.querySelectorAll('button')].find(button => button.textContent === 'Outside control')!)
  expect(outside).toHaveBeenCalledOnce()
  expect(document.querySelector('[aria-modal=true]')).toBeNull()
  act(() => document.querySelector('[data-question-slideout]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.querySelector('[role=dialog]')).not.toBeNull()
  expect(terminal.hasAttribute('inert')).toBe(false)
  expect(window.electronAPI.interruptRespond).not.toHaveBeenCalled()
  expect(useInterruptStore.getState().pending).toHaveLength(1)
  await act(async () => { await revealInterrupt('panel-modal') })
  expect(document.querySelector('[role=dialog]')).not.toBeNull()
  act(() => document.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.querySelector('[role=dialog]')).not.toBeNull()
  expect(window.electronAPI.interruptRespond).not.toHaveBeenCalled()
})

it('AUX-4.2.01 never opens the terminal answer form for Acquire on arrival or reveal', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', {
    browser: { id: 'browser', type: 'browser', title: 'Archive', isDirty: false } as never,
  })] })
  render(<QuestionSlideoutHost />)
  visibleTerminal()
  act(() => useInterruptStore.setState({ pending: [ask({
    id: 'acquire-no-form', reason: 'acquire', surfaceId: 'browser',
    payload: { site: 'archive.example', panelId: 'browser' },
  })] }))
  expect(document.querySelector('[role=dialog]')).toBeNull()
  await act(async () => { await revealInterrupt('acquire-no-form') })
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(window.electronAPI.interruptRespond).not.toHaveBeenCalled()
})

it('T-U-5.1.53 shows narrative, reason, actor dot/name and waited time; join has an answer surface without an asker panel', async () => {
  const record = ask({ id: 'join-new', askerPanelId: undefined, source: 'ask_user', reason: 'join-request', blocking: false,
    narrative: 'The human assigned me to compare the sources.', payload: { boardId: 'brd_123456', boardName: 'Plan' } })
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { board: { id: 'board', type: 'kanban', title: 'Plan', boardId: 'brd_123456' } as never })] })
  act(() => { useInterruptStore.setState({ pending: [record] }); root.render(<><NeedsInputSection /><QuestionSlideoutHost /></>) })
  visibleTerminal('board')
  const row = document.querySelector('[data-interrupt-id="join-new"]')!
  expect(row.textContent).toContain('Ada asks to join board Plan')
  expect(row.querySelector('[data-actor-dot]')).not.toBeNull()
  expect(row.querySelector('[data-reason-chip]')?.textContent).toBe('join-request')
  expect(row.textContent).toContain('1m')
  expect(row.querySelector('[data-interrupt-narrative]')?.classList.contains('line-clamp-2')).toBe(true)
  if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain(record.narrative)
  const accept = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Accept')!
  expect(accept.disabled).toBe(false)
  act(() => accept.click())
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledWith({ id: record.id, resolution: 'accept' })
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: [record.id] }))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('T-U-5.1.48 resolved card chips reveal the complete read-only record and close locally', async () => {
  const record = ask({ id: 'resolved-chip', state: 'answered', resolution: 'accept', narrative: 'The sources disagree.', answer: { text: 'Use the archive.' } })
  act(() => root.render(<QuestionSlideoutHost />))
  visibleTerminal()
  await act(async () => { await revealInterrupt(record.id, record) })
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('The sources disagree.')
  expect(dialog.textContent).toContain('Use the archive.')
  expect(dialog.querySelector('textarea')).toBeNull()
  act(() => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Close')!.click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(window.electronAPI.interruptRespond).not.toHaveBeenCalled()
})

it('keeps the same answer form and draft through a transient missing snapshot, then closes on resolution', async () => {
  const record = ask({ id: 'transient-answer', askerPanelId: 'terminal-a' })
  act(() => useInterruptStore.setState({ pending: [record], resolvedIds: [] }))
  render(<QuestionSlideoutHost />)
  if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })
  const textarea = document.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Answer from detached window')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: [] }))
  expect(document.querySelector('textarea')).toBe(textarea)
  act(() => useInterruptStore.setState({ pending: [{ ...record }], resolvedIds: [] }))
  expect(document.querySelector('textarea')).toBe(textarea)
  expect(textarea.value).toBe('Answer from detached window')
  const send = [...document.querySelectorAll('button')].find(button => button.textContent === 'Send')!
  expect(send.disabled).toBe(false)
  act(() => {
    useInterruptStore.setState({ pending: [], resolvedIds: [record.id] })
    useInterruptStore.setState({ pending: [], resolvedIds: [] })
  })
  expect(document.querySelector('textarea')).toBeNull()
})

it('T-U-5.3.04 REQ-042 one merged row carries every asker dot and name', () => {
  const peer = ask({ id: 'peer', actor: { ...actor, id: 'b', displayName: 'Bea', color: '#654321' }, mergedInto: 'ask' })
  useInterruptStore.setState({ pending: [ask({ mergedFrom: ['peer'] }), peer] })
  act(() => root.render(<NeedsInputSection />))
  expect(document.querySelectorAll('[data-interrupt-id]')).toHaveLength(1)
  expect(document.querySelectorAll('[data-actor-dot]')).toHaveLength(2)
  expect(host.textContent).toContain('(also asked by Bea)')
})
it('T-U-5.3.06 REQ-043 collapse above three at first position and reset expansion below threshold', () => {
  const rows = [1, 2, 3, 4].map(n => ask({ id: `a${n}`, createdAt: n }))
  const other = ask({ id: 'other', createdAt: 2.5, actor: { ...actor, id: 'b', displayName: 'Bea' } })
  useInterruptStore.setState({ pending: [...rows, other] })
  act(() => root.render(<NeedsInputSection />))
  const group = () => document.querySelector<HTMLButtonElement>('[data-pending-actor-group]')!
  expect(group().textContent).toBe('Ada has 4 pending')
  expect(group().style.color).toBe('rgb(18, 52, 86)')
  expect(document.querySelectorAll('[data-interrupt-id]')).toHaveLength(1)
  expect(group().compareDocumentPosition(document.querySelector('[data-interrupt-id="other"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  act(() => group().click())
  expect(document.querySelectorAll('[data-interrupt-id]')).toHaveLength(5)
  act(() => group().click())
  expect(document.querySelectorAll('[data-interrupt-id]')).toHaveLength(1)
  act(() => group().click())
  act(() => useInterruptStore.setState({ pending: rows.slice(0, 3) }))
  expect(group()).toBeNull()
  expect(document.querySelectorAll('[data-interrupt-id]')).toHaveLength(3)
  act(() => useInterruptStore.setState({ pending: rows }))
  expect(group().getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelectorAll('[data-interrupt-id]')).toHaveLength(0)
})
it('T-U-5.3.06 REQ-043 actors never collapse together; merged asks count once; no store actor cap', () => {
  const rows = [1, 2, 3].flatMap(n => [ask({ id: `a${n}` }), ask({ id: `b${n}`, actor: { ...actor, id: 'b' } })])
  useInterruptStore.setState({ pending: [...rows, ask({ id: 'hidden', mergedInto: 'a1' })] })
  act(() => root.render(<NeedsInputSection />))
  expect(document.querySelectorAll('[data-pending-actor-group]')).toHaveLength(0)
  expect(document.querySelectorAll('[data-interrupt-id]')).toHaveLength(6)
  const source = readFileSync('src/main/interrupts/interruptStore.ts', 'utf8')
  const create = source.slice(source.indexOf('function create('), source.indexOf('function resolve('))
  expect(create).not.toMatch(/actor.*(?:count|length)|(?:count|length).*actor/)
})


it.each(['map', 'board'] as const)('opens a closed %s only on request and reveals an existing detached resource', async kind => {
  const payload = kind === 'map' ? { mapId: 'resource', mapName: 'Plan' } : { boardId: 'resource', boardName: 'Plan' }
  const record = ask({ id: 'join-open', reason: 'join-request', payload, askerPanelId: undefined })
  const create = vi.fn()
  useAppStore.setState(kind === 'map' ? { createMap: create } : { createKanban: create })
  useInterruptStore.setState({ pending: [record] })
  render(<NeedsInputSection />)
  expect(create).not.toHaveBeenCalled()
  await act(async () => { ([...document.querySelectorAll('button')].find(button => button.textContent === `Open ${kind}`) as HTMLButtonElement).click() })
  expect(create).toHaveBeenCalledWith('ws-a', 'resource', undefined, { target: 'canvas', focus: true })
  create.mockClear()
  act(() => useWindowPanelStore.setState({ panels: [{ workspaceId: 'ws-a', panelId: 'detached', [kind === 'map' ? 'mapId' : 'boardId']: 'resource' }] as never }))
  await act(async () => { await revealInterruptResource(record) })
  expect(window.electronAPI.focusWindowPanel).toHaveBeenCalledWith('detached', undefined)
  expect(create).not.toHaveBeenCalled()
})

it('keeps a join approval form pending and exposes the backend failure for retry', async () => {
  const record = ask({ id: 'join-retry', reason: 'join-request', payload: { mapId: 'map', mapName: 'Plan' }, askerPanelId: 'terminal-a' })
  useInterruptStore.setState({ pending: [record] })
  render(<QuestionSlideoutHost />)
  if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })
  vi.mocked(window.electronAPI.interruptRespond).mockRejectedValueOnce(new Error('Could not persist membership'))
  const approve = [...document.querySelectorAll('button')].find(button => button.textContent === 'Accept')!
  await act(async () => approve.click())
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Couldn't send: Could not persist membership. Your answers are kept; press Send to try again.")
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => approve.click())
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('offers completion and disables decline and clearing after membership is already applied', async () => {
  const record = ask({ id: 'join-applied', reason: 'join-request', payload: { mapId: 'map', mapName: 'Plan' }, askerPanelId: 'terminal-a',
    joinApproval: { answeredBy: 'human', applied: true } })
  useInterruptStore.setState({ pending: [record] })
  render(<><NeedsInputSection /><QuestionSlideoutHost /></>)
  expect((document.querySelector('[aria-label="Skip"]') as HTMLButtonElement).disabled).toBe(true)
  if (!document.querySelector('[data-terminal-panel-id]')) visibleTerminal()
  await act(async () => { await revealInterrupt(record.id) })
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain('Access has been granted')
  expect(dialog.querySelector('[aria-label="Close"]')).toBeNull()
  expect([...dialog.querySelectorAll('button')].find(button => button.textContent === 'Decline')?.disabled).toBe(true)
  await act(async () => { [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Finish approval')!.click() })
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledWith({ id: record.id, resolution: 'accept' })
})

// Use the title and body independently to keep the question path in view.
it.each(['kanban', 'map', 'terminal', 'browser', 'editor', 'document', 'extension', 'canvas'] as const)('%s chrome reveals the first pending approval after an unfocused arrival, separately from history', async type => {
  const id = `chrome-${type}`
  const panel = { id: 'approval-panel', type, title: 'Work', isDirty: false, owner: null, creatorActorId: 'agent:one' }
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { 'approval-panel': panel as never })] })
  getOrCreateWorkspaceDockStore('ws-a').getState().dockPanel('approval-panel', 'center')
  window.electronAPI.panelAttribution = vi.fn().mockResolvedValue({ ok: true, actors: [], history: [] })
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await act(async () => root.render(<><div data-window-title="approval-panel"><PanelOwnerZone workspaceId="ws-a" panelId="approval-panel" titleStrip="standard" attention /></div><PanelHost workspaceId="ws-a" panelId="approval-panel" panels={{ 'approval-panel': panel }} /><QuestionSlideoutHost /></>))
  act(() => useInterruptStore.setState({ pending: [ask({ id, askerPanelId: undefined, surfaceId: 'approval-panel', source: 'extension-dialog', reason: 'authorize' }), ask({ id: `${id}-second`, askerPanelId: 'approval-panel' }), ask({ id: `${id}-merged`, askerPanelId: 'approval-panel', mergedInto: id }), ask({ id: `${id}-resolved`, askerPanelId: 'approval-panel', state: 'answered' }), ask({ id: `${id}-other-workspace`, askerPanelId: 'approval-panel', workspaceId: 'ws-b' })], resolvedIds: [] }))
  expect(document.querySelector('[data-question-slideout]')).not.toBeNull()
  expect(document.querySelector('[data-panel-body]')?.getAttribute('data-panel-body')).toBe(type)
  expect(document.querySelectorAll('[data-panel-needs-input]')).toHaveLength(1)
  expect(document.querySelector('[data-panel-host] [data-panel-needs-input]')).toBeNull()
  const attention = document.querySelector<HTMLButtonElement>('[data-window-title] [data-panel-needs-input]')!
  expect(attention.tagName).toBe('BUTTON'); expect(attention.textContent).toContain('Needs You'); expect(attention.textContent).not.toContain('2')
  expect(document.querySelector('[data-panel-owner-badge]')).toBeNull()
  await act(async () => { attention.click(); await Promise.resolve() })
  expect(getActivePanelId()).toBe('approval-panel')
  const floating = document.querySelector<HTMLElement>('[data-interrupt-floating]')!
  expect(floating.dataset.interruptFloating).toBe(id)
  expect(floating.style.position).toBe('fixed'); expect(Number(floating.style.zIndex)).toBeGreaterThan(100)
  expect(document.querySelector('[aria-label="Panel write history"]')).toBeNull()
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: [id, `${id}-second`] }))
  expect(document.querySelector('[data-panel-needs-input]')).toBeNull()
})


it.each([
  ['asker', { askerPanelId: 'approval-panel' }, true],
  ['surface', { askerPanelId: undefined, surfaceId: 'approval-panel' }, true],
  ['merged', { askerPanelId: 'approval-panel', mergedInto: 'parent' }, false],
  ['resolved', { askerPanelId: 'approval-panel', state: 'answered' }, false],
  ['other workspace', { askerPanelId: 'approval-panel', workspaceId: 'ws-b' }, false],
  ['unrelated panel', { askerPanelId: 'elsewhere' }, false],
] as const)('panel interrupt list and needs-input frame flag agree for %s', (_label, overrides, expected) => {
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { 'approval-panel': { id: 'approval-panel', type: 'terminal', title: 'Approval', isDirty: false } as never })] })
  const pending = [ask(overrides)]
  expect(panelInterrupts(pending, 'ws-a', 'approval-panel')).toStrictEqual(expected ? pending : [])
  expect(panelNeedsInput(pending, 'ws-a', 'approval-panel')).toBe(expected)
  expect(panelInterrupts(pending, 'ws-a', undefined)).toStrictEqual([])
  expect(panelNeedsInput(pending, 'ws-a', undefined)).toBe(false)
})

it('T-I-084 a culled offscreen app still has its question in the canvas world without camera movement', () => {
  const store = getOrCreateCanvasStoreForPanel('offscreen-canvas')
  const nodeId = store.getState().addNode('offscreen-panel', 'editor', { x: 3000, y: 100 }, { width: 640, height: 500 })
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { 'offscreen-panel': { id: 'offscreen-panel', type: 'editor', title: 'Editor' } as never })] })
  render(<QuestionSlideoutHost />)
  const canvas = document.createElement('div'); canvas.dataset.canvasPanelId = 'offscreen-canvas'
  const world = document.createElement('div'); world.dataset.canvasWorld = ''; canvas.append(world); host.append(canvas)
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 800 } as DOMRect)
  store.setState(state=>({nodes:{...state.nodes,[nodeId]:{...state.nodes[nodeId],questionSlideoutWidth:420}}}))
  const before = store.getState().viewportOffset
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'culled', surfaceId: 'offscreen-panel' })] }))
  expect(world.querySelector('[data-question-slideout]')?.textContent).toContain('Which source?')
  expect(world.querySelector<HTMLElement>('[data-question-slideout]')!.style.width).toBe('420px')
  expect(document.querySelector('[data-panel-host="offscreen-panel"]')).toBeNull()
  expect(store.getState().viewportOffset).toStrictEqual(before)
  expect(store.getState().nodes[nodeId]).toBeDefined()
  releaseCanvasStoreForPanel('offscreen-canvas')
})

it('T-I-101 resize accumulates a complete multi-event drag and double click resets the stored preference', () => {
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { 'wide': { id: 'wide', type: 'editor', title: 'Editor' } as never })] })
  render(<QuestionSlideoutHost />)
  const panel = visiblePanel('wide')
  vi.mocked(panel.getBoundingClientRect).mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 } as DOMRect)
  act(() => useInterruptStore.setState({ pending: [ask({ surfaceId: 'wide' })] }))
  const handle = document.querySelector('[data-slideout-resize] > div')!
  act(() => handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 })))
  expect(document.body.classList.contains('canvas-interacting')).toBe(true)
  for (const clientX of [490, 480, 470]) act(() => document.dispatchEvent(new MouseEvent('mousemove', { clientX })))
  expect(document.querySelector<HTMLElement>('[data-question-slideout]')!.style.width).toBe('360px')
  act(() => document.dispatchEvent(new MouseEvent('mouseup')))
  expect(document.body.classList.contains('canvas-interacting')).toBe(false)
  expect(useAppStore.getState().workspaces[0].panels.wide.questionSlideoutWidth).toBe(360)
  act(() => handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(useAppStore.getState().workspaces[0].panels.wide.questionSlideoutWidth).toBe(330)
})

it('T-I-21a.4.18 and T-I-21a.4.22 review opens explicitly and remembers its own width with a 400px reset', async () => {
  const workspaceWithPanel = workspace('ws-a', 'Alpha', {
    wide: { id: 'wide', type: 'editor', title: 'Editor', questionSlideoutWidth: 350, reviewSlideoutWidth: 480 } as never,
  })
  useAppStore.setState({ workspaces: [workspaceWithPanel] })
  Object.assign(window.electronAPI, { interruptValidateTool: vi.fn().mockResolvedValue(undefined) })
  render(<QuestionSlideoutHost />)
  const panel = visiblePanel('wide')
  vi.mocked(panel.getBoundingClientRect).mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 } as DOMRect)
  const review: Interrupt = {
    ...ask({ id: 'review', surfaceId: 'wide' }), source: 'external-tool', reason: 'authorize',
    payload: { toolApproval: { toolId: 'mail', service: 'Mail', action: 'send_message', group: 'sends', catchAll: false, callerKind: 'agent',
      items: [{ id: 'one', args: {}, summary: '', schemaRef: { type: 'object' } }] } },
  }
  await act(async () => { useInterruptStore.setState({ pending: [review] }) })
  expect(document.querySelector('[data-question-slideout]')).toBeNull()
  await act(async () => { presentAnswer(review, 'ws-a:wide', true) })
  const sheet = document.querySelector<HTMLElement>('[data-question-slideout]')!
  expect(sheet.style.width).toBe('480px')
  const handle = sheet.querySelector('[data-slideout-resize] > div')!
  act(() => handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(sheet.style.width).toBe('400px')
  expect(useAppStore.getState().workspaces[0].panels.wide.questionSlideoutWidth).toBe(350)
  expect(useAppStore.getState().workspaces[0].panels.wide.reviewSlideoutWidth).toBe(400)
})

it('T-I-076 / T-U-071 split panels in one canvas window share one slideout with both groups', () => {
  render(<QuestionSlideoutHost />)
  const node = document.createElement('div'); node.dataset.nodeId = 'split-window'; host.append(node)
  node.append(visiblePanel('left'), visiblePanel('right'))
  act(() => useInterruptStore.setState({ pending: [ask({ id: 'left-ask', surfaceId: 'left' }), ask({ id: 'right-ask', surfaceId: 'right' })] }))
  expect(document.querySelectorAll('[data-question-slideout]')).toHaveLength(1)
  expect(document.querySelectorAll('[data-question-group]')).toHaveLength(2)
})

it('T-I-079 closed concerned board opens only from About or explicit Needs Input Reveal, even with an open asker', async () => {
  const original = useAppStore.getState().createKanban
  const createKanban = vi.fn().mockReturnValue('new-board')
  useAppStore.setState({createKanban})
  try {
    render(<QuestionSlideoutHost />)
    visibleTerminal()
    const record = ask({surfaceId:'closed-board',sourceBoardId:'board-id',concernedWindow:{type:'kanban',title:'Research',boardId:'board-id'}})
    act(()=>useInterruptStore.setState({pending:[record]}))
    expect(createKanban).not.toHaveBeenCalled()
    const about = [...document.querySelectorAll('button')].find(b=>b.textContent==='↗ About Research')!
    expect(about).toBeTruthy()
    await act(async()=>about.click())
    expect(createKanban).toHaveBeenCalledExactlyOnceWith('ws-a','board-id',undefined,{target:'canvas',focus:true})
    createKanban.mockClear()
    await act(async()=>revealInterrupt(record.id))
    expect(createKanban).not.toHaveBeenCalled()
    await act(async()=>revealInterrupt(record.id, undefined, true))
    expect(createKanban).toHaveBeenCalledExactlyOnceWith('ws-a','board-id',undefined,{target:'canvas',focus:true})
  } finally {useAppStore.setState({createKanban:original})}
})

// -----------------------------------------------------------------------------
// Extension requests under Needs input (Extensions REQ-041.2, REQ-007.8,
// REQ-011.7, REQ-011.9; Build Spec C-14).
// -----------------------------------------------------------------------------
const stickyBoard = { id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 1, state: 'ready' as const, origin: 'agent' as const, removed: false, whenToUse: '', howTo: null,
  serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Sticky Board', icon: 'note', whenToUse: '' }, itemKinds: [], recordKinds: [] }
const ownNotes = { id: 'own', kind: 'own', records: 'notes' } as unknown as AccessEntry
const readFiles = { id: 'scope:workspace.read', kind: 'scope', scope: 'workspace.read' } as unknown as AccessEntry
const showNotices = { id: 'scope:ui.notify', kind: 'scope', scope: 'ui.notify', added: true } as unknown as AccessEntry & { added: true }
const terminalApproval = (overrides: Partial<ExtensionApproval> = {}): ExtensionApproval => ({ requestId: 'req-t', kind: 'install', extensionId: 'sticky-board', name: 'Sticky Board', icon: 'note',
  source: '/apps/sticky-board', fingerprint: 'f1', installedVersion: null, newVersion: 1, accessEntries: [ownNotes, readFiles], chat: null, actorId: 'terminal:one', workspaceId: 'ws-a',
  interruptId: 'approval', createdAt: '2026-11-12T00:00:00Z', ...overrides })
const approvalAsk = (approval = terminalApproval()) => ask({ id: 'approval', source: 'cate-ask', reason: 'authorize', affordances: { accept: true, decline: true }, payload: { extensionApproval: approval } })
const controlAsk = (overrides: Partial<Interrupt> = {}) => ask({ id: 'control', actor: { ...actor, id: 'cate-agent:ws-a:cate-direct:chat-9' }, source: 'ask_user', reason: 'join-request', askerPanelId: undefined,
  narrative: 'The contract has two clauses that affect the renewal date.', payload: { itemId: 'itm_1a2b3c', itemName: 'Vendor renewal', extensionId: 'sticky-board', recordPlural: 'notes' }, ...overrides })
function extensionApi(extra: Record<string, unknown> = {}) {
  Object.assign(window.electronAPI, { extensionList: vi.fn(async () => []), extensionInstalled: vi.fn(async () => [stickyBoard]), extensionApprovals: vi.fn(async () => []),
    onExtensionsChanged: vi.fn(() => () => {}), extensionApprovalAnswer: vi.fn(async () => ({ ok: true, state: 'approved' })), ...extra })
  useExtensionsStore.setState({ entries: [], installed: [stickyBoard], approvals: [], installedLoaded: true })
  extensionOpens.openExtensionItemAsUser.mockClear()
}
const rowButtons = (row: Element) => [...row.querySelectorAll('button')].map(button => button.textContent)
const rowButton = (row: Element, label: string) => [...row.querySelectorAll('button')].find(button => button.textContent === label)!

it('T-U-108 an item control request shows its content in order: heading, item with icon, who and what, the narrative, Allow, Decline, Open it', () => {
  extensionApi()
  useChatsStore.setState({ chatsByRoot: { '/ws-a': [{ id: 'chat-9', title: 'Contract review', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/ws-a': true } } as never)
  useInterruptStore.setState({ pending: [controlAsk()] })
  render(<NeedsInputSection />)
  const row = document.querySelector('[data-item-control-request="itm_1a2b3c"]')!
  expect(row.getAttribute('data-interrupt-id')).toBe('control')
  expect([...row.children].slice(0, 4).map(child => child.textContent)).toStrictEqual([
    'Asking to change something',
    'Vendor renewal',
    'The agent in Contract review wants to change notes.',
    '"The contract has two clauses that affect the renewal date."',
  ])
  expect(row.children[0].textContent).toBe(translate('extensions:needsInput.controlTitle'))
  expect((row.querySelector('[data-request-item] svg') as SVGElement).style.color).toBe('var(--panel-extension)')
  expect(row.querySelector('[data-request-line] strong')?.textContent).toBe('Contract review')
  expect(rowButtons(row)).toStrictEqual([translate('extensions:needsInput.allow'), translate('extensions:needsInput.decline'), translate('extensions:needsInput.openIt')])
  expect(rowButtons(row)).toStrictEqual(['Allow', 'Decline', 'Open it'])
  expect(rowButton(row, 'Allow').className).toContain('bg-primary-fill')
  expect(row.querySelector('[data-reason-chip]')).toBeNull()
})

it('T-U-108 Allow and Decline answer through the interrupt, as board and map join requests do; Open it opens the item', async () => {
  extensionApi()
  useInterruptStore.setState({ pending: [controlAsk()] })
  render(<NeedsInputSection />)
  const row = document.querySelector('[data-item-control-request]')!
  await act(async () => rowButton(row, 'Allow').click())
  expect(window.electronAPI.interruptRespond).toHaveBeenLastCalledWith({ id: 'control', resolution: 'accept' })
  await act(async () => rowButton(row, 'Decline').click())
  expect(window.electronAPI.interruptRespond).toHaveBeenLastCalledWith({ id: 'control', resolution: 'decline' })
  await act(async () => rowButton(row, 'Open it').click())
  expect(extensionOpens.openExtensionItemAsUser).toHaveBeenCalledWith('ws-a', 'itm_1a2b3c')
  expect(window.electronAPI.interruptClear).not.toHaveBeenCalled()
})

it('T-U-108 an agent whose chat is not known is named as it names itself, and a failed answer shows on the row', async () => {
  extensionApi()
  window.electronAPI.interruptRespond = vi.fn().mockRejectedValue(new Error('The item was deleted.'))
  useInterruptStore.setState({ pending: [controlAsk({ actor, narrative: undefined })] })
  render(<NeedsInputSection />)
  const row = document.querySelector('[data-item-control-request]')!
  expect(row.querySelector('[data-request-line]')?.textContent).toBe('The agent in Ada wants to change notes.')
  expect(row.querySelector('[data-interrupt-narrative]')).toBeNull()
  await act(async () => rowButton(row, 'Allow').click())
  expect(row.querySelector('[role="alert"]')?.textContent).toBe('The item was deleted.')
})

it('T-U-034 a terminal agent\'s install approval shows the title, the version line, the access list, Install and Not now', async () => {
  extensionApi()
  useInterruptStore.setState({ pending: [approvalAsk()] })
  render(<NeedsInputSection />)
  const row = document.querySelector('[data-install-approval-request="req-t"]')!
  expect(row.getAttribute('data-interrupt-id')).toBe('approval')
  expect(row.querySelector('[data-install-card-title]')?.textContent).toBe('Install the Sticky Board extension?')
  expect(row.querySelector('[data-install-card-version]')?.textContent).toBe('Version 1')
  expect([...row.querySelectorAll('[data-access-entry]')].map(entry => entry.textContent)).toStrictEqual(['Save notes in the folders it creates', 'Read files in your workspaces'])
  expect(rowButtons(row)).toStrictEqual(['Install', 'Not now'])
  await act(async () => rowButton(row, 'Install').click())
  expect(window.electronAPI.extensionApprovalAnswer).toHaveBeenCalledWith('req-t', 'install')
  // Never the generic interrupt answer: the approval has one way in.
  expect(window.electronAPI.interruptRespond).not.toHaveBeenCalled()
  expect(window.electronAPI.interruptClear).not.toHaveBeenCalled()
})

it('T-U-034 a terminal agent\'s replace approval shows both versions, New on what is added, Replace and Not now', async () => {
  extensionApi()
  useInterruptStore.setState({ pending: [approvalAsk(terminalApproval({ kind: 'replace', installedVersion: 3, newVersion: 4, accessEntries: [ownNotes, readFiles, showNotices] }))] })
  render(<NeedsInputSection />)
  const row = document.querySelector('[data-install-approval-request]')!
  expect(row.querySelector('[data-install-card-title]')?.textContent).toBe('Replace the Sticky Board extension?')
  expect(row.querySelector('[data-install-card-version]')?.textContent).toBe('Version 3 is installed. This is version 4.')
  expect([...row.querySelectorAll('[data-access-entry]')].map(entry => !!entry.querySelector('[data-access-new]'))).toStrictEqual([false, false, true])
  expect(rowButtons(row)).toStrictEqual(['Replace', 'Not now'])
  await act(async () => rowButton(row, 'Not now').click())
  expect(window.electronAPI.extensionApprovalAnswer).toHaveBeenCalledWith('req-t', 'not-now')
})

it('T-U-034 a refused approval answer shows its message on the row', async () => {
  extensionApi({ extensionApprovalAnswer: vi.fn(async () => ({ ok: false, code: 'invalid-extension', message: 'The folder is gone.' })) })
  useInterruptStore.setState({ pending: [approvalAsk()] })
  render(<NeedsInputSection />)
  const row = document.querySelector('[data-install-approval-request]')!
  await act(async () => rowButton(row, 'Install').click())
  expect(row.querySelector('[role="alert"]')?.textContent).toBe('The folder is gone.')
})

it('T-U-148 a chat caller\'s approval makes no Needs input row; a terminal caller\'s interrupt makes exactly one', () => {
  extensionApi()
  // A chat's pending request lives in the approvals list (its card answers it); main makes no interrupt for it.
  useExtensionsStore.setState({ approvals: [{ ...terminalApproval({ requestId: 'req-chat', chat: 'chat-1', interruptId: undefined }), state: 'pending', resolvedAt: null }] })
  useInterruptStore.setState({ pending: [] })
  render(<NeedsInputSection />)
  expect(document.querySelector('[data-install-approval-request]')).toBeNull()
  expect(document.querySelector('[aria-label="Needs Input"]')).toBeNull()
  act(() => useInterruptStore.setState({ pending: [approvalAsk()] }))
  expect([...document.querySelectorAll('[data-install-approval-request]')].map(row => row.getAttribute('data-install-approval-request'))).toStrictEqual(['req-t'])
  expect(document.querySelector('[data-install-card]')).toBeNull()
})

it('T-U-148 a terminal approval is answered only on its row: no shared answer form is offered for it', () => {
  expect(hasSharedAnswer(approvalAsk())).toBe(false)
  expect(hasSharedAnswer(ask({ source: 'cate-ask', reason: 'authorize' }))).toBe(true)
})
