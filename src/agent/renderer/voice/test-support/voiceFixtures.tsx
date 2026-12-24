// Shared fixtures for the Voice view's unit tests: a stubbed preload API,
// seeded stores, and events as main would send them.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { Chat, CodingModelDescriptor, VoiceChatRecord } from '../../../../shared/types'
import type { CaptureRecord, ContextEnvelope } from '../../../../shared/contextCapture'
import type { AgentOverview } from '../../../../shared/agentOverview'
import { DEFAULT_SETTINGS } from '../../../../shared/types'
import { useAppStore } from '../../../../renderer/stores/appStore'
import { useChatsStore } from '../../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../../renderer/stores/settingsStore'
import { useUIStore } from '../../../../renderer/stores/uiStore'
import { useAgentOverviewStore } from '../../../../renderer/stores/agentOverviewStore'
import { useInterruptStore } from '../../../../renderer/interrupts/interruptStore'
import { useCateAgentStore } from '../../agentChatStore'
import { handleCodingEvent, useCodingStore } from '../../codingStore'
import { directAgentKey } from '../../directChatSession'
import { resetVoiceModeStore } from '../voiceStore'
import { useVoiceSetupStore } from '../voiceSetup'
import { resetWatchedMemory } from '../watched'
import { PROJECT_DIR } from '../../../../shared/brandFolders'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export const WS = 'ws'
export const ROOT = '/repo'
export const MODEL: CodingModelDescriptor = { provider: 'google', id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', contextWindow: 1_000_000, reasoning: true, thinkingLevels: ['low', 'medium', 'high'] }

export const voiceRecord = (patch: Partial<VoiceChatRecord> = {}): VoiceChatRecord => ({
  model: { provider: MODEL.provider, id: MODEL.id }, thinkingLevel: 'low', createdVia: 'key', lastActiveAt: 100, overviewAutoOpened: false, ...patch,
})
export const voiceChat = (id: string, patch: Partial<Chat> = {}): Chat => ({
  id, title: 'New conversation', createdAt: 1, updatedAt: 1, model: { provider: MODEL.provider, model: MODEL.id }, sessionFile: `/repo/${PROJECT_DIR}/sessions/${id}.jsonl`, voice: voiceRecord(), ...patch,
})

export function envelope(kind: 'node' | 'card' | 'workspace' = 'node', label = 'Beta feedback triage'): ContextEnvelope {
  const path: ContextEnvelope['path'] = [{ kind: 'workspace', id: WS, label: 'Q4 Launch' }]
  if (kind === 'node') path.push({ kind: 'map', id: 'map-1', label: 'Q4 Launch Plan' }, { kind: 'node', id: 'n1', label })
  if (kind === 'card') path.push({ kind: 'board', id: 'b1', label: 'Launch board' }, { kind: 'card', id: 'c1', label })
  return { capturedAt: '2026-09-29T14:02:00.000Z', path, rendering: { panel: kind === 'workspace' ? null : { id: 'p1', type: kind === 'node' ? 'map' : 'kanban' }, location: null } } as ContextEnvelope
}
export const captureRecord = (value: ContextEnvelope = envelope()): CaptureRecord => ({ envelope: value, seq: 1, source: 'voice', assemblyMs: 1, windowId: 1, readoutFocused: false })

export type Api = Record<string, ReturnType<typeof vi.fn>>

/** The preload API as the Voice view uses it. Every call is a spy. */
export function stubVoiceElectron(extra: Record<string, unknown> = {}): Api {
  const listeners: ((envelope: unknown) => void)[] = []
  const api = {
    voiceKeyStatus: vi.fn(async () => ({ deepgram: 'stored', groq: 'missing' })),
    voiceMicAccess: vi.fn(async () => 'granted'),
    voiceRequestMicAccess: vi.fn(async () => 'granted'),
    voiceOpenMicSettings: vi.fn(async () => true),
    voiceLogTurn: vi.fn(async () => {}),
    voiceRetry: vi.fn(async () => ({ transcript: 'Add a bugs child under this node.', service: 'deepgram', model: 'nova-3', audioMs: 2500, firstWordMs: 200, finalizeMs: 150 })),
    voiceRelease: vi.fn(async () => {}),
    onVoiceKeyStatusChanged: vi.fn(() => () => {}),
    onAuthChanged: vi.fn(() => () => {}),
    agentListModels: vi.fn(async () => [MODEL]),
    agentCreate: vi.fn(async () => ({ ok: true })),
    agentPrompt: vi.fn(async () => {}),
    agentSteer: vi.fn(async () => {}),
    agentStop: vi.fn(async () => ({ steering: [], followUp: [] })),
    agentDispose: vi.fn(async () => {}),
    agentGetSessionStats: vi.fn(async () => null),
    agentGetState: vi.fn(async () => null),
    agentGetForkMessages: vi.fn(async () => []),
    agentGetCommands: vi.fn(async () => []),
    agentLoadSessionMessages: vi.fn(async () => []),
    agentAppendVoiceEvent: vi.fn(async () => true),
    agentSetThinkingLevel: vi.fn(async () => {}),
    agentSetModel: vi.fn(async () => {}),
    agentSetAutoCompaction: vi.fn(async () => {}),
    agentSetGoal: vi.fn(async () => ({ ok: true, previous: null })),
    agentUiResponse: vi.fn(),
    agentOverviewGet: vi.fn(async (workspaceId: string) => useAgentOverviewStore.getState().workspaces[workspaceId] ?? []),
    onAgentOverviewChanged: vi.fn(() => () => {}),
    onAgentEvent: vi.fn((listener: (envelope: unknown) => void) => { listeners.push(listener); return () => { listeners.splice(listeners.indexOf(listener), 1) } }),
    interruptRespond: vi.fn(async () => {}),
    interruptState: vi.fn(async () => ({ pending: [], resolvedIds: [] })),
    pauseSet: vi.fn(async () => ({ workspace: false, teams: [], actors: [] })),
    pauseState: vi.fn(async () => ({ workspace: false, teams: [], actors: [] })),
    projectChatsLoad: vi.fn(async () => useChatsStore.getState().chatsByRoot[ROOT] ?? []),
    projectChatsSave: vi.fn(async () => {}),
    projectChatsWatchedGet: vi.fn(async () => null),
    projectChatsWatchedSet: vi.fn(async () => {}),
    contextWindowId: vi.fn(() => 1),
    contextCaptured: vi.fn(),
    settingsSet: vi.fn(async () => {}),
    showContextMenu: vi.fn(async () => null),
    authStatus: vi.fn(async () => []),
    ...extra,
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api })
  // jsdom has neither observer; the chat thread uses both.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  ;(api as unknown as { emit(envelope: unknown): void }).emit = (envelope: unknown) => { for (const listener of [...listeners]) listener(envelope) }
  return api as never
}

/** One workspace at /repo with these sidebar chats, voice set up and ready. */
export function seedVoice(chats: Chat[] = [], options: { watched?: string | null; settings?: Partial<typeof DEFAULT_SETTINGS> } = {}): void {
  useAppStore.setState({ workspaces: [{ id: WS, rootPath: ROOT, name: 'Q4 Launch', panels: {} }] as never, selectedWorkspaceId: WS } as never)
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, ...options.settings } as never)
  useChatsStore.setState({ chatsByRoot: { [ROOT]: chats }, loadedRoots: { [ROOT]: true } })
  useCateAgentStore.setState({ byWs: options.watched ? { [WS]: { activeChatId: options.watched } } : {}, activeChatByPanel: {} })
  useCodingStore.setState({ panels: {} })
  useAgentOverviewStore.setState({ workspaces: {} })
  useInterruptStore.setState({ pending: [] } as never)
  useUIStore.setState({ activeLeftSidebarView: null, activeRightSidebarView: null, leftSidebarHidden: false, rightSidebarHidden: true })
  useVoiceSetupStore.setState({ setup: { state: 'ready', model: MODEL, thinkingLevel: 'low' } })
  resetVoiceModeStore()
  resetWatchedMemory()
}

export const panelOf = (chatId: string): string => directAgentKey(chatId)
export const actorOf = (chatId: string): string => `cate-agent:${WS}:${directAgentKey(chatId)}`

export function overviewFor(chatId: string, patch: Partial<AgentOverview> = {}): AgentOverview {
  return {
    actor: { id: actorOf(chatId), name: 'Voice', host: 'pi', workspaceId: WS },
    status: 'idle', goal: 'Split Beta feedback triage into bugs and feature requests.', activity: null, activityKind: null,
    since: new Date(Date.now() - 8000).toISOString(), stalled: false,
    stats: { tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 15000 }, models: [], messages: { user: 1, agent: 1 }, toolCalls: 2, startedAt: new Date(Date.now() - 60000).toISOString() },
    subAgents: [], resources: [], files: [], ...patch,
  } as AgentOverview
}

/** Events in the order main sends them for one turn. */
export const agentEvents = {
  working: (chatId: string) => handleCodingEvent(panelOf(chatId), { type: 'cate_agent_state', state: 'working', openDialogs: 0 }),
  tool: (chatId: string, toolCallId: string, toolName: string, args: unknown, outcome: 'ok' | 'error' = 'ok') => {
    handleCodingEvent(panelOf(chatId), { type: 'tool_execution_start', toolCallId, toolName, args })
    handleCodingEvent(panelOf(chatId), { type: 'tool_execution_end', toolCallId, isError: outcome === 'error', result: { content: [{ type: 'text', text: outcome === 'ok' ? '{"ok":true}' : 'Tool failed' }] } })
  },
  reply: (chatId: string, text: string, stopReason: 'stop' | 'error' | 'toolUse' = 'stop') => {
    const panel = panelOf(chatId)
    // The agent's message names the model it ran on: the chat's model at the time.
    useCodingStore.getState().beginAssistant(panel, useCodingStore.getState().panels[panel]?.model?.model)
    useCodingStore.getState().appendAssistantDelta(panel, text)
    useCodingStore.getState().endAssistant(panel, { stopReason })
  },
  settled: (chatId: string, state: 'settled' | 'failed' | 'aborted' = 'settled', errorMessage?: string) => {
    handleCodingEvent(panelOf(chatId), { type: 'agent_settled' })
    handleCodingEvent(panelOf(chatId), { type: 'cate_agent_state', state, openDialogs: 0, ...(errorMessage ? { errorMessage } : {}) })
  },
  event: (chatId: string, event: Record<string, unknown>, id = `event-${Math.random().toString(36).slice(2)}`) =>
    handleCodingEvent(panelOf(chatId), { type: 'cate_chat_event', message: { type: 'event', id, event } }),
}

export interface Rendered { host: HTMLDivElement; root: Root; unmount(): void }
export function render(element: React.ReactElement): Rendered {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  return { host, root, unmount: () => { act(() => root.unmount()); host.remove() } }
}
export function click(element: Element | null | undefined): void {
  if (!element) throw new Error('click target missing')
  act(() => { (element as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}
export async function settle(ms = 0): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}
