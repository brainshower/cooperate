// Voice view — watched transcripts, recording controls and composer availability.
// Test Plans: voice-interface §4, voice-chats-in-nav §4, provenance-foundations §4.5.3
// NO-TRACE: The steering HUD and reopening a saved voice archive have no dedicated unit cases.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { BRAND } from '../../../shared/brand'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, test, vi } from 'vitest'
vi.mock('../../../renderer/voice/tones', () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
const modules = vi.hoisted(() => ({ header: vi.fn(), toolCard: vi.fn(), messageRow: vi.fn() }))
vi.mock('../header/AgentHeader', async (original) => {
  const actual = await original<typeof import('../header/AgentHeader')>()
  return { ...actual, AgentHeader: (props: Parameters<typeof actual.AgentHeader>[0]) => { modules.header(props); return actual.AgentHeader(props) } }
})
vi.mock('../ChatToolCard', async (original) => {
  const actual = await original<typeof import('../ChatToolCard')>()
  return { ...actual, ToolCard: (props: Parameters<typeof actual.ToolCard>[0]) => { modules.toolCard(props); return actual.ToolCard(props) } }
})
// Board and map calls render through the chat's own board/map card.
vi.mock('../ChatCanvasCard', async (original) => {
  const actual = await original<typeof import('../ChatCanvasCard')>()
  return { ...actual, CanvasToolCard: (props: Parameters<typeof actual.CanvasToolCard>[0]) => { modules.toolCard(props); return actual.CanvasToolCard(props) } }
})
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useLiveWords } from '../../../renderer/voice/liveWords'
import { voiceController } from '../../../renderer/voice/voiceRuntime'
import { useCodingStore, type CodingMessage } from '../codingStore'
import { installVoiceConversations } from './voiceConversations'
import { useVoiceModeStore, type VoiceTurn } from './voiceStore'
import { VoiceView } from './VoiceView'
import { captureRecord, click, overviewFor, panelOf, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, voiceRecord, WS, type Rendered } from './test-support/voiceFixtures'

let views: Rendered[] = []
let uninstall: () => void
beforeEach(() => { stubVoiceElectron(); seedVoice([voiceChat('c1')], { watched: 'c1' }); uninstall = installVoiceConversations(); Object.values(modules).forEach(spy => spy.mockClear()) })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = []; vi.restoreAllMocks() })
async function view() { const rendered = render(<VoiceView wsId={WS} rootPath={ROOT} />); views.push(rendered); await settle(20); return rendered.host }

const thread: CodingMessage[] = [
  { type: 'user', id: 'u1', text: 'Split this into bugs and feature requests and add a child for each.', createdAt: 1 },
  { type: 'tool', id: 't1', toolCallId: 't1', name: 'map_apply', args: { map: 'plan', ops: [{ op: 'add', title: 'Bugs' }] }, status: 'success', result: '{"ok":true}' },
  { type: 'tool', id: 't2', toolCallId: 't2', name: 'map_apply', args: { map: 'plan', ops: [{ op: 'add', title: 'Feature requests' }] }, status: 'success', result: '{"ok":true}' },
  { type: 'assistant', id: 'a1', text: 'Added two children under Beta feedback triage.', streaming: false, stopReason: 'stop' },
  { type: 'event', id: 'f1', event: { kind: 'voice-finished', at: '2026-09-29T14:02:03.400Z', durationMs: 3400 } },
]
function seedThread(messages = thread) {
  useCodingStore.getState().init(panelOf('c1'))
  useCodingStore.getState().loadMessages(panelOf('c1'), messages)
  useCodingStore.setState(state => ({ panels: { ...state.panels, [panelOf('c1')]: { ...state.panels[panelOf('c1')], sessionReady: true, model: { provider: 'google', model: 'gemini-3.6-flash' } } } }))
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1')] } })
}

// Covers: T-I-25.2.01
// Requirement (draft): REQ-020: When the watched chat is archived, the voice view shall keep its transcript and replace the composer with the archived bar.
test('keeps the watched voice transcript read-only when archived in place', async () => {
  seedThread()
  await view()
  expect(screen.getByRole('textbox')).toBeVisible()

  await act(async () => useChatsStore.getState().patchChat(ROOT, 'c1', { archivedAt: 123 }))

  expect(screen.getByText('Added two children under Beta feedback triage.')).toBeVisible()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.getByText('This chat is archived')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Restore' })).toBeVisible()
})

test('opens an archived voice transcript without starting an agent and returns the composer on Restore', async () => {
  const user = userEvent.setup()
  seedVoice([voiceChat('c1', { archivedAt: 123 })], { watched: 'c1' })
  vi.mocked(window.electronAPI.agentLoadSessionMessages).mockResolvedValue([
    { type: 'user', id: 'u1', text: 'List the milestones.', createdAt: 1 },
    { type: 'assistant', id: 'a1', text: 'Design and delivery.', streaming: false, stopReason: 'stop' },
  ])
  const {requestChatJump} = await import('../chatJumpRequests')
  const jumped = vi.fn<(found: boolean) => void>()
  requestChatJump({chatId: 'c1', role: 'user', text: 'List the milestones.'}, jumped)
  const restore = vi.fn<Window['electronAPI']['projectChatArchive']>().mockResolvedValue({ ok: true })
  window.electronAPI.projectChatArchive = restore

  await view()
  await expect(screen.findByText('List the milestones.')).resolves.toBeVisible()
  expect(screen.getByText('Design and delivery.')).toBeVisible()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(window.electronAPI.agentCreate).not.toHaveBeenCalled()
  expect(jumped).toHaveBeenCalledWith(true)

  vi.mocked(window.electronAPI.projectChatsLoad).mockResolvedValue([voiceChat('c1')])
  await user.click(screen.getByRole('button', { name: 'Restore' }))
  expect(restore).toHaveBeenCalledExactlyOnceWith(ROOT, 'c1', 'restore')
  await expect(screen.findByRole('textbox')).resolves.toBeVisible()
  expect(screen.queryByText('This chat is archived')).not.toBeInTheDocument()
})

it("T-U-085 renders Phase 9's AgentHeader and the chat's ChatMessageRow and ToolCard: the same modules, no fork", async () => {
  seedThread()
  const host = await view()
  // The header is Phase 9's component, given the agent's own overview.
  expect(modules.header).toHaveBeenCalled()
  const props = modules.header.mock.calls.at(-1)![0]
  expect(props).toMatchObject({ workspaceId: WS, actorId: `cate-agent:${WS}:cate-direct:c1`, stacked: true, standalone: true, displayStatus: { kind: 'finished' } })
  expect(props.overview.goal).toBe('Split Beta feedback triage into bugs and feature requests.')
  expect(host.querySelector('[data-voice-header] [data-agent-header] [data-header-goal]')!.textContent).toBe('Split Beta feedback triage into bugs and feature requests.')
  expect(host.querySelector('[data-header-goal]')!.getAttribute('data-editable')).toBe('true')
  // Tool calls render through the chat's tool cards, one row each.
  expect([...new Set(modules.toolCard.mock.calls.map(([call]) => call.msg.toolCallId))]).toStrictEqual(['t1', 't2'])
  expect([...host.querySelectorAll('[data-testid="user-message-text"], [data-voice-finished]')]).toHaveLength(2)
  expect(host.querySelectorAll('[data-testid="user-message-text"]')).toHaveLength(1)
  expect(host.textContent).toContain('Added two children under Beta feedback triage.')
  expect(host.querySelector('[data-voice-finished]')!.textContent).toBe('Finished3.4 s')
  // The derived status stays idle; only what is shown says Finished.
  expect(host.querySelector('[data-agent-header]')!.getAttribute('data-agent-header')).toBe('idle')
  expect(host.querySelector('[data-status-chip]')!.textContent).toBe('Finished')
  expect(host.querySelector('[data-voice-header]')!.getAttribute('data-voice-display')).toBe('finished')
})

it('T-U-085 the voice folder holds no copy of the header, the message row or the tool card', () => {
  const folder = path.resolve('src/agent/renderer/voice')
  const files = readdirSync(folder).filter(name => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  expect(files.length).toBeGreaterThan(10)
  for (const name of files) {
    expect(name).not.toMatch(/AgentHeader|ToolCard|ChatMessageRow|MessageRow|StatusChip|ChatThread|NeedsYou/)
    const source = readFileSync(path.join(folder, name), 'utf8')
    expect(source, name).not.toMatch(/function (AgentHeader|ToolCard|MessageRow|StatusChip|NeedsYouPill|ChatThread)\b/)
    expect(source, name).not.toMatch(/toolVerb|cate-notif-pulse|data-header-goal|data-status-chip=/)
  }
  const source = readFileSync(path.join(folder, 'VoiceView.tsx'), 'utf8')
  expect(source).toContain("from '../header/AgentHeader'")
  expect(source).toContain("from '../ChatThread'")
  // The thread renders rows through the chat's own message row, which owns ToolCard.
  expect(readFileSync(path.resolve('src/agent/renderer/ChatThread.tsx'), 'utf8')).toContain("from './ChatMessageRow'")
  expect(readFileSync(path.resolve('src/agent/renderer/ChatMessageRow.tsx'), 'utf8')).toContain("import { ToolCard, AskUserToolView } from './ChatToolCard'")
})

it('T-U-085 the focus bar is on the header only: nothing else in the live view has a left bar', async () => {
  seedThread()
  useVoiceModeStore.setState({ strip: { kind: 'agent', wsId: WS, chatId: 'c1', reason: 'error', text: 'q' } })
  const host = await view()
  const header = host.querySelector<HTMLElement>('[data-voice-header]')!
  expect(header.className).toBe('voice-header')
  expect(host.querySelectorAll('.voice-header')).toHaveLength(1)
  // The rule that draws it, and the only rule in the view that draws any left bar.
  const css = readFileSync(path.resolve('src/agent/renderer/voice/voice.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => [match[1].trim(), match[2]] as const)
  const bars = rules.filter(([, body]) => /inset\s+\d+px\s+0|border-left/.test(body)).map(([selector]) => selector)
  // The header's alone (Build Spec B.4 rule 3). History's watched card went with History.
  expect(bars).toStrictEqual(['.voice-header'])
  expect(host.querySelectorAll('[data-watched="true"]')).toHaveLength(0)
  expect(rules.find(([selector]) => selector === '.voice-header')![1]).toContain('box-shadow: inset 3px 0 0 var(--voice-continue)')
  for (const element of host.querySelectorAll<HTMLElement>('[data-voice-view] *')) {
    expect(element.style.borderLeft, element.className).toBe('')
    if (element !== header) expect(element.style.boxShadow, element.className).not.toMatch(/inset\s+\dpx\s+0/)
  }
})

it('T-U-085 an interrupted conversation shows Failed — "Cate quit before this finished", with Retry and no "Why it failed"', async () => {
  seedVoice([voiceChat('c1', { title: 'Split Beta feedback triage', voice: voiceRecord({ interrupted: { at: 5, lastUserMessage: 'Add a bugs child under this node.' } }) })], { watched: 'c1' })
  seedThread([{ type: 'user', id: 'u1', text: 'Add a bugs child under this node.', createdAt: 1 }])
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1', { status: 'idle', goal: null })] } })
  const host = await view()
  expect(host.querySelector('[data-agent-header]')!.getAttribute('data-agent-header')).toBe('failed')
  expect(host.querySelector('[data-status-chip]')!.textContent).toBe('Failed')
  expect(host.querySelector('[data-header-activity-line]')!.textContent).toBe(`${BRAND.name} quit before this finished`)
  expect(host.querySelector('[data-header-goal]')!.textContent).toBe('Split Beta feedback triage')
  expect(host.querySelector('[data-why-failed]')).toBeNull()
  expect(host.querySelector('[data-voice-header]')!.getAttribute('data-voice-display')).toBe('failed')
  const strip = host.querySelector('[data-voice-strip="interrupted"]')!
  expect(strip.querySelector('[data-voice-strip-text]')!.textContent).toBe(`${BRAND.name} quit before this finished`)
  expect([...strip.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Retry'])
  // Its transcript is there.
  expect(host.querySelector('[data-testid="user-message-text"]')!.textContent).toBe('Add a bugs child under this node.')
  click(strip.querySelector('[data-voice-retry]'))
  await settle(30)
  expect(vi.mocked(window.electronAPI.agentPrompt).mock.calls.map(call => call.slice(0, 2))).toStrictEqual([['cate-direct:c1', 'Add a bugs child under this node.']])
  expect(host.querySelector('[data-voice-strip="interrupted"]')).toBeNull()
})

it('T-U-085 while a voice-mode recording runs, the recording card takes the composer\'s place; a dictation does not', async () => {
  seedThread()
  const turn: VoiceTurn = { id: 't', sessionId: 's1', wsId: WS, rootPath: ROOT, mode: 'continue', acts: 'continue', chatId: 'c1', capture: captureRecord(), include: false, startedAt: 1 }
  let state: Record<string, unknown> = { kind: 'idle' }
  vi.spyOn(voiceController, 'getSnapshot').mockImplementation(() => state as never)
  const host = await view()
  expect(host.querySelector('[data-voice-composer]')).not.toBeNull()
  expect(host.querySelector('[data-voice-card]')).toBeNull()
  state = { kind: 'recording', mode: 'continue', sessionId: 's1', startedAt: 1, level: 0.1, seconds: 6 }
  useVoiceModeStore.setState({ recording: turn })
  await settle(10)
  const card = host.querySelector('[data-voice-card]')!
  expect(card.getAttribute('data-voice-mode')).toBe('continue')
  expect(card.querySelector('[data-voice-timer]')!.textContent).toBe('0:06')
  expect(host.querySelector('[data-voice-composer]')).toBeNull()
  // The header and the thread stay: the message will land below them.
  expect(host.querySelector('[data-voice-header]')).not.toBeNull()
  expect(host.querySelectorAll('[data-testid="user-message-text"]')).toHaveLength(1)
  const conversation = host.querySelector('[data-voice-conversation="c1"]')!
  expect(conversation.lastElementChild).toBe(card)
  // ⌘⌃S: the message will land in a conversation of its own.
  state = { kind: 'recording', mode: 'new', sessionId: 's2', startedAt: 1, level: 0, seconds: 0 }
  useVoiceModeStore.setState({ recording: { ...turn, mode: 'new', acts: 'new', chatId: null, include: true } })
  await settle(10)
  expect(host.querySelector('[data-voice-card]')!.getAttribute('data-voice-mode')).toBe('new')
  expect(host.querySelector('[data-voice-header]')).toBeNull()
  expect(host.querySelectorAll('[data-testid="user-message-text"]')).toHaveLength(0)
  // A dictation is not voice mode: no card, and the composer stays.
  state = { kind: 'recording', mode: 'dictate', sessionId: 's3', startedAt: 1, level: 0, seconds: 0 }
  useVoiceModeStore.setState({ recording: null })
  await settle(10)
  expect(host.querySelector('[data-voice-card]')).toBeNull()
  expect(host.querySelector('[data-voice-composer]')).not.toBeNull()
})

// Voice Models GAP-036, Plan §7 Decisions 13a and 14, Build Spec C-12: words come from whichever
// service is transcribing, if it can. With Groq as Primary the card has no words block of its own,
// and shows the words once a fallback that can sends them for this recording.
it('T-I-016 Groq Primary with a Deepgram fallback: the card shows words only once they arrive for its recording', async () => {
  seedThread()
  const settings = useSettingsStore.getState()
  useSettingsStore.setState({ voiceLiveWords: true, voiceSpeechChain: [{ service: 'groq' }, { service: 'deepgram' }] })
  try {
    const recording = { kind: 'recording', mode: 'continue', sessionId: 's1', startedAt: 1, level: 0.1, seconds: 2 }
    vi.spyOn(voiceController, 'getSnapshot').mockImplementation(() => recording as never)
    useVoiceModeStore.setState({ recording: { id: 't', sessionId: 's1', wsId: WS, rootPath: ROOT, mode: 'continue', acts: 'continue', chatId: 'c1', capture: captureRecord(), include: false, startedAt: 1 } })
    const host = await view()
    const card = () => host.querySelector('[data-voice-card]')!
    // None delivered (Groq transcribing, or nothing said yet): today's card, no words element.
    expect(card()).not.toBeNull()
    expect(card().querySelector('[data-voice-card-words]')).toBeNull()
    // Words for another recording are not this card's.
    await act(async () => useLiveWords.setState({ bySession: { s0: { sessionId: 's0', seq: 1, settled: 'older words', unsettled: '' } } }))
    expect(card().querySelector('[data-voice-card-words]')).toBeNull()
    // The fallback (Deepgram) sends words for this recording: the card shows them.
    await act(async () => useLiveWords.setState({ bySession: { s1: { sessionId: 's1', seq: 1, settled: 'split this', unsettled: 'into bugs' } } }))
    const words = card().querySelector('[data-voice-card-words]')!
    expect(words.textContent).toBe('split this into bugs')
    expect(words.querySelector('[data-voice-card-unsettled]')!.textContent).toBe('into bugs')
  } finally {
    useLiveWords.setState({ bySession: {} })
    useSettingsStore.setState({ voiceLiveWords: settings.voiceLiveWords, voiceSpeechChain: settings.voiceSpeechChain })
  }
})

it('T-I-080 / T-I-106 sidebar chat reserves its composer and renders no inline extension dialog', async () => {
  seedThread()
  useCodingStore.setState(state => ({ panels: { ...state.panels, [panelOf('c1')]: { ...state.panels[panelOf('c1')], uiRequests: [{ id:'extension',method:'confirm',title:'Extension approval' }] } } }))
  const host = await view()
  expect(host.querySelector('[data-voice-composer] textarea')).not.toBeNull()
  expect(host.textContent).not.toContain('Extension approval')
})

it('renders live steering status through the voice HUD shared message row', async () => {
  seedThread([])
  const store = useCodingStore.getState()
  const id = store.appendUser(panelOf('c1'), 'Cate, not Kate', 'queued')
  const host = await view()
  expect(host.querySelector('[data-steering-delivery="queued"]')?.textContent?.trim()).toBe('Queued')
  expect(host.querySelector('[data-testid="user-message-text"]')?.textContent).toBe('Cate, not Kate')
  act(() => store.setUserDelivery(panelOf('c1'), id, 'delivered'))
  await settle(20)
  expect(host.querySelector('[data-steering-delivery="delivered"]')?.textContent?.trim()).toBe('Delivered')
})

it('T-U-1A.2.06 a chat dragged over the Voice view is not accepted, and a drop changes nothing: a typed chat stays where it was (Voice Chats in Nav REQ-007 c4)', async () => {
  const { useChatsStore } = await import('../../../renderer/stores/chatsStore')
  const { useCateAgentStore } = await import('../agentChatStore')
  useChatsStore.setState(state => ({ chatsByRoot: { ...state.chatsByRoot, [ROOT]: [...state.chatsByRoot[ROOT], { id: 'typed', title: 'Typed chat', createdAt: 1, updatedAt: 1, hostPanelId: 'panel-1' }] } }))
  const host = await view()
  const target = host.querySelector<HTMLElement>('[data-voice-view]')!
  const transfer = { types: ['application/cate-chat'], getData: () => JSON.stringify({ chatId: 'typed', rootPath: ROOT }), dropEffect: 'none' }
  const fire = (type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    act(() => { target.dispatchEvent(event) })
    return event
  }
  // Not a drop target: the browser's default (refuse the drop) stands, and no drop effect is offered.
  expect(fire('dragover').defaultPrevented).toBe(false)
  expect(transfer.dropEffect).toBe('none')
  expect(fire('drop').defaultPrevented).toBe(false)
  expect(useChatsStore.getState().getChat(ROOT, 'typed')!.hostPanelId).toBe('panel-1')
  expect(useCateAgentStore.getState().byWs[WS]?.activeChatId).toBe('c1')
  expect(host.querySelector('[data-voice-conversation]')!.getAttribute('data-voice-conversation')).toBe('c1')
})
