// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import { ReadingContext } from './readingContext'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import agent from '../../shared/i18n/locales/en/agent.json'

const h = vi.hoisted(() => ({ send: vi.fn(() => 'chat-1') }))
vi.mock('../../renderer/chat/useComposerModels', () => ({ useComposerModels: () => ({ models: [], refreshModels: vi.fn() }) }))
vi.mock('../../renderer/chat/useComposerWorktrees', () => ({ useComposerWorktrees: () => ({ worktrees: [], onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() }) }))
vi.mock('./OrchestrationPreflight', () => ({ useOrchestrationPreflight: () => ({ status: null }), OrchestrationPreflight: () => null }))
vi.mock('./agentSend', () => ({ sendDirectAgentMessage: h.send }))

import { useProviderReadinessStore } from '../../renderer/stores/providerReadinessStore'
import { CateAgentChatView } from './AgentChatView'
import { useReplyCardsStore } from './replyCardsStore'
import { useBuildExtensionStarts } from './buildExtensionStart'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  localStorage.clear(); h.send.mockClear()
  useReplyCardsStore.setState({byChat:{},editing:{}})
  useBuildExtensionStarts.setState({ waiting: {} })
  useProviderReadinessStore.setState({ loaded: true, statuses: [{ id: 'anthropic', connected: true, method: 'oauth' }], ensureStarted: vi.fn() } as never)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear() })

const starters = () => [...host.querySelectorAll<HTMLButtonElement>('[data-starter]')]
const textarea = () => host.querySelector('textarea')!
const chip = () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove Build an extension mode"]')
const view = (props: Partial<React.ComponentProps<typeof CateAgentChatView>> = {}) =>
  act(async () => { root.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId={null} {...props} />) })

const extension=()=>starters().find(b=>b.dataset.starter==='build-extension')!
const fixture = () => [{kind:'chat',text:'Continue fixing menus',quoteChatId:'old'}, {kind:'map',text:'Keep working on the map Menus'}]
function setup(quote?:string) {
  vi.stubGlobal('electronAPI',{agentStartingPointsGet:async()=>fixture(),agentStartingPointQuote:async()=>quote})
}
afterEach(()=>vi.unstubAllGlobals())
test('T-U-26.1.50 renders the question and four window icons above a bottom composer',async()=>{
  await view()
  expect(host.textContent).toContain(agent.emptyState.title)
  expect(starters()[0].closest('[data-reading-column]')?.contains(host.querySelector('h2'))).toBe(true)
  expect(starters().map(b=>b.querySelector('svg')?.getAttribute('width'))).toStrictEqual(['18','18','18','18'])
  expect(textarea().closest('[data-question-composer]')).not.toBeNull()
})
test('T-U-26.1.51 shows examples through failed loads and keeps the same textarea on success',async()=>{
  let resolve!:(items:unknown)=>void
  vi.stubGlobal('electronAPI',{agentStartingPointsGet:()=>new Promise(done=>{resolve=done})})
  await view()
  const original=textarea()
  expect(starters()).toHaveLength(4)
  await act(async()=>resolve(fixture()))
  expect(starters()[0].textContent).toBe('Continue fixing menus')
  expect(textarea()).toBe(original)
  vi.stubGlobal('electronAPI',{agentStartingPointsGet:async()=>{throw Error('offline')}})
  await view({hostPanelId:'other'})
  expect(starters()).toHaveLength(4)
})
test('T-U-26.1.52 suppresses the title and list on read-only and quick chats',async()=>{
  await view({readOnlySlot:<div>Read only</div>})
  expect(host.textContent).not.toContain(agent.emptyState.title)
  await view({quick:true})
  expect(host.textContent).not.toContain(agent.emptyState.title)
  expect(starters()).toHaveLength(0)
})
test('T-U-26.1.66 fills the draft with caret at the end without sending',async()=>{
  await view()
  act(()=>starters()[0].click())
  expect(textarea().value).toMatch(/^Research how/)
  expect(textarea().selectionStart).toBe(textarea().value.length)
  expect(h.send).not.toHaveBeenCalled()
})
test.each(['Final answer',undefined])('T-U-26.1.68 quotes only a text reply: %s',async quote=>{
  setup(quote)
  await view()
  await act(async()=>starters()[0].click())
  const card=host.querySelector('[data-reply-card]')
  if(quote) expect(card?.textContent).toContain(quote)
  else expect(card).toBeNull()
  expect(textarea().value).toBe('Continue fixing menus')
})
test('T-U-26.1.69 drops the card on repick and keeps edits on a separate line',async()=>{
  setup('Answer')
  await view()
  await act(async()=>starters()[0].click())
  expect(host.querySelector('[data-reply-card]')).not.toBeNull()
  const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!
  act(()=>{setter.call(textarea(),'My edit'); textarea().dispatchEvent(new Event('input',{bubbles:true}))})
  act(()=>starters()[1].click())
  expect(host.querySelector('[data-reply-card]')).toBeNull()
  expect(textarea().value).toBe('My edit\nKeep working on the map Menus')
})
describe('on a new chat', () => {
  it('T-U-26.1.67 picking it sets the composer\'s mode to Build an extension and moves focus to the composer; nothing is sent', async () => {
    await view()
    expect(starters()).toHaveLength(4)
    expect(chip()).toBeNull()
    expect(document.activeElement).not.toBe(textarea())
    act(() => extension().click())
    expect(chip()).not.toBeNull()
    expect(chip()!.textContent).toBe('Build an extension')
    expect(document.activeElement).toBe(textarea())
    expect(textarea().value).toContain('Build an extension:')
    expect(h.send).not.toHaveBeenCalled()
    // The ask is used up: it does not turn the mode back on after the user removes it.
    expect(useBuildExtensionStarts.getState().waiting).toStrictEqual({})
    act(() => chip()!.click())
    expect(chip()).toBeNull()
    // Picked again, it works again.
    act(() => extension().click())
    expect(chip()).not.toBeNull()
  })

  it('T-U-007 what was already typed stays, and the first message then starts the chat in that mode', async () => {
    await view({ hostPanelId: 'panel-1' })
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => { setter.call(textarea(), 'sticky notes for the canvas'); textarea().dispatchEvent(new Event('input', { bubbles: true })) })
    act(() => extension().click())
    expect(textarea().value).toBe('sticky notes for the canvas\nBuild an extension: a timer for focus sessions')
    expect(h.send).not.toHaveBeenCalled()
    await act(async () => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(h.send).toHaveBeenCalledTimes(1)
    const call = h.send.mock.calls[0] as unknown as [string, string, string, unknown, { promptMode?: string; promptModeCommand?: string }]
    expect(call[2]).toBe('sticky notes for the canvas\nBuild an extension: a timer for focus sessions')
    expect(call[4]).toMatchObject({ promptMode: 'extension', promptModeCommand: undefined })
  })

  it('T-U-007 a starter in one panel leaves another panel\'s composer alone', async () => {
    const other = document.createElement('div'); document.body.appendChild(other); const otherRoot = createRoot(other)
    await act(async () => { otherRoot.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId={null} hostPanelId="panel-2" />) })
    await view({ hostPanelId: 'panel-1' })
    act(() => extension().click())
    expect(chip()).not.toBeNull()
    expect(other.querySelector('button[aria-label="Remove Build an extension mode"]')).toBeNull()
    act(() => otherRoot.unmount()); other.remove()
  })

  it('T-U-010 no starter when the no-provider notice shows', async () => {
    useProviderReadinessStore.setState({ loaded: true, statuses: [] } as never)
    await view()
    expect(host.querySelector('[role=status]')!.textContent).toContain('Connect an AI model to start chatting.')
    expect(starters()).toHaveLength(0)
    expect(host.textContent).not.toContain('Build an extension')
    // It appears once a provider is connected.
    act(() => useProviderReadinessStore.setState({ statuses: [{ id: 'anthropic', connected: true, method: 'oauth' }] } as never))
    expect(host.querySelector('[role=status]')).toBeNull()
    expect(starters()).toHaveLength(4)
  })

  it('T-U-010 no starter where there is no composer (a read-only chat)', async () => {
    await view({ readOnlySlot: <div>Read only</div> })
    expect(host.querySelector('textarea')).toBeNull()
    expect(starters()).toHaveLength(0)
  })

  it('T-U-010 while providers are still loading the notice is not up, so the starter shows', async () => {
    useProviderReadinessStore.setState({ loaded: false, statuses: [] } as never)
    await view()
    expect(host.querySelector('[role=status]')).toBeNull()
    expect(starters()).toHaveLength(4)
  })
})

test('does not show or fetch starting points while a selected chat record is missing', async () => {
  const get = vi.fn(async () => fixture())
  vi.stubGlobal('electronAPI', { agentStartingPointsGet: get })
  await view({ chatId: 'loading' })
  expect(starters()).toHaveLength(0)
  expect(get).not.toHaveBeenCalled()
})

test('does not flash or fetch starting points while a saved transcript loads', async () => {
  const get = vi.fn(async () => fixture())
  const load = vi.fn(() => new Promise(() => {}))
  vi.stubGlobal('electronAPI', { ...window.electronAPI, agentStartingPointsGet: get, agentLoadSessionMessages: load })
  useChatsStore.setState({ chatsByRoot: { '/repo': [
    { id: 'saved', title: 'Saved', createdAt: 1, updatedAt: 1, sessionFile: '/repo/saved.jsonl' },
  ] } })
  await view({ chatId: 'saved' })
  expect(load).toHaveBeenCalled()
  expect(starters()).toHaveLength(0)
  expect(get).not.toHaveBeenCalled()
})

test('keeps the new-chat worktree picker in sync with details', async () => {
  const picker = () => host.querySelector(`button[data-testid="composer-worktree"]`)
  const paint = (details: 'hidden' | 'shown') => act(async () => {
    root.render(<ReadingContext.Provider value={{ width: 'medium', details }}>
      <CateAgentChatView wsId="ws" rootPath="/repo" chatId={null} />
    </ReadingContext.Provider>)
  })
  await paint('shown')
  expect(picker()).not.toBeNull()
  await paint('hidden')
  expect(picker()).toBeNull()
})

test('all starting points use the agent keyboard ring', async () => {
  await view()
  expect(starters().length).toBeGreaterThan(0)
  for (const point of starters()) expect(point.classList.contains('focus-visible:ring-agent')).toBe(true)
})
