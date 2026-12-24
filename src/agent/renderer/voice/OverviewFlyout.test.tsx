// The overview flyout (Build Spec C-24; REQ-041, REQ-042): Phase 9's shell,
// placed on the canvas side of the sidebar; follows the watched conversation;
// opens itself once per conversation.
// Test Plan: voice-interface §4.5.1, voice-interface §4.5.2
import React, { act } from 'react'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
vi.mock('../../../renderer/voice/tones', () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import { DictationHost } from '../../../renderer/voice/dictation/DictationHost'
import { voiceController } from '../../../renderer/voice/voiceRuntime'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { PiAgentFrame } from '../PiAgentFrame'
import { SLIDEOUT_DEFAULT_WIDTH, reloadSlideOutPrefs, useSlideOutOpen, useSlideOutPrefs } from '../slideout/slideOutPrefs'
import { anchorShown, flyoutBox, flyoutSide, flyoutWidth } from '../slideout/flyoutPlacement'
import { overview, seed, subAgent } from '../test-support/overviewFixtures'
import { installVoiceConversations } from './voiceConversations'
import { watchConversation } from './watched'
import { useVoiceModeStore } from './voiceStore'
import { markOverviewAutoOpened, shouldAutoOpen } from './overviewAutoOpen'
import Breadcrumb from '../../../renderer/map/Breadcrumb'
import { VoiceView } from './VoiceView'
import { actorOf, click, overviewFor, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, voiceRecord, WS, type Api, type Rendered } from './test-support/voiceFixtures'

const RIGHT = { top: 0, bottom: 1000, left: 1260, right: 1600 }
const LEFT = { top: 0, bottom: 1000, left: 0, right: 340 }
let views: Rendered[] = []
let uninstall: () => void
let api: Api
let sidebarRect = RIGHT
beforeEach(() => {
  api = stubVoiceElectron()
  seedVoice([voiceChat('c1'), voiceChat('c2')], { watched: 'c1' })
  useSlideOutOpen.setState({ panels: {} })
  useSlideOutPrefs.setState({ width: SLIDEOUT_DEFAULT_WIDTH, collapsed: [] })
  localStorage.clear()
  uninstall = installVoiceConversations()
  sidebarRect = RIGHT
  Object.assign(window, { innerWidth: 1600, innerHeight: 1000 })
  // jsdom measures nothing: the sidebar element reports the box the test sets.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = this.hasAttribute('data-sidebar-scrollarea') ? sidebarRect : { top: 0, bottom: 0, left: 0, right: 0 }
    return { ...box, width: box.right - box.left, height: box.bottom - box.top, x: box.left, y: box.top, toJSON() {} } as DOMRect
  })
})
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = []; vi.restoreAllMocks() })

const aside = () => document.body.querySelector<HTMLElement>('[data-slideout]')
async function sidebar() {
  const rendered = render(<div data-sidebar-scrollarea><VoiceView wsId={WS} rootPath={ROOT} /></div>)
  views.push(rendered)
  await settle(30)
  return rendered.host
}
const withContent = (chatId: string, extra: Record<string, unknown> = {}) => overviewFor(chatId, { subAgents: [subAgent({ id: `${chatId}-worker` })], ...extra })
const setOverviews = (...items: ReturnType<typeof overviewFor>[]) => act(() => useAgentOverviewStore.setState({ workspaces: { [WS]: items } }))
const escape = (target: Element | Document = document.body) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })

test('T-U-110 Phase 9 shell and width key; opens toward the canvas; follows the watched conversation; empty sections not drawn; button dimmed with badge; closes with button, × and Esc; Esc during a recording cancels first', async () => {
  // Placement is pure geometry: left of a right sidebar, right of a left one, capped at the visible sidebar height.
  expect(flyoutSide('right')).toBe('left')
  expect(flyoutSide('left')).toBe('right')
  expect(flyoutBox(RIGHT, 'left', { width: 1600, height: 1000 })).toStrictEqual({ top: 0, maxHeight: 1000, right: 340 })
  expect(flyoutBox(LEFT, 'right', { width: 1600, height: 1000 })).toStrictEqual({ top: 0, maxHeight: 1000, left: 340 })
  expect(flyoutBox({ top: 36, bottom: 900, left: 1200, right: 1600 }, 'left', { width: 1600, height: 1000 })).toStrictEqual({ top: 36, maxHeight: 864, right: 400 })
  expect(flyoutBox({ top: -20, bottom: 1100, left: 1200, right: 1600 }, 'left', { width: 1600, height: 1000 })).toStrictEqual({ top: 0, maxHeight: 1000, right: 400 })
  expect([flyoutWidth(100), flyoutWidth(286), flyoutWidth(900)]).toStrictEqual([240, 286, 600])
  expect(anchorShown(null)).toBe(false)
  expect(anchorShown({ top: 0, bottom: 1000, left: 1600, right: 1600 })).toBe(false)
  expect(anchorShown(RIGHT)).toBe(true)

  setOverviews(withContent('c1', { files: [{ path: '/repo/a.md', marker: 'read', writeDeleted: false, lastAt: new Date().toISOString(), history: [] }] }), overviewFor('c2', { resources: [{ key: 'panel:t1', panelId: 't1', type: 'terminal', name: 'build', access: 'read', lastAt: new Date().toISOString(), open: true, history: [] }] }))
  // Both conversations have opened it once already: only the button opens it here.
  act(() => { for (const id of ['c1', 'c2']) useChatsStore.getState().patchChat(ROOT, id, { voice: voiceRecord({ overviewAutoOpened: true }) }) })
  const host = await sidebar()
  expect(aside()).toBeNull()
  // Dimmed until there is content, with Phase 9's badge.
  const button = () => host.querySelector<HTMLButtonElement>('[data-slideout-button]')!
  expect(host.querySelector('[data-voice-overview]')!.getAttribute('data-dim')).toBe('false')
  expect(host.querySelector('[data-slideout-badge]')!.textContent).toBe('1')
  click(button())
  await settle(30)
  // Phase 9's shell — title, ×, 286px default, the same remembered width — outside the sidebar, over the canvas.
  const shell = aside()!
  expect(shell.getAttribute('data-slideout')).toBe('flyout')
  expect(shell.getAttribute('aria-label')).toBe('In this chat')
  expect(shell.parentElement).toBe(document.body)
  expect(host.contains(shell)).toBe(false)
  expect(shell.firstElementChild!.nextElementSibling!.firstElementChild!.textContent).toBe('In this chat')
  expect(shell.querySelector('[aria-label="Close In this chat"]')).not.toBeNull()
  expect(shell.style.width).toBe('286px')
  expect(shell.style.transition).toBe('width 200ms ease-in-out')
  expect(shell.style.position).toBe('fixed')
  expect(shell.getAttribute('data-flyout-side')).toBe('left')
  expect([shell.style.top, shell.style.bottom, shell.style.maxHeight, shell.style.right, shell.style.left]).toStrictEqual(['0px', '', '1000px', '340px', ''])
  expect(shell.querySelector<HTMLElement>('[data-slideout-body]')!.parentElement!.style.maxHeight).toBe('1000px')
  expect(shell.style.borderLeft).toBe('1px solid var(--border-subtle)')
  expect(shell.style.boxShadow).toBe('-16px 0 36px rgba(0,0,0,.45)')
  expect(shell.querySelector<HTMLElement>('.pi-slideout-handle')!.style.left).toBe('-3px')
  expect(button().getAttribute('aria-expanded')).toBe('true')
  // Empty sections are not drawn: c1 has sub-agents and files, no resources.
  expect([...shell.querySelectorAll('[data-section]')].map(section => section.getAttribute('data-section'))).toStrictEqual(['sub-agents', 'files'])
  expect(shell.querySelector('[data-slideout-empty]')).toBeNull()
  // It follows the watched conversation: switching keeps it open and swaps its content.
  act(() => watchConversation(WS, ROOT, 'c2', 'card'))
  await settle(20)
  expect(aside()!.getAttribute('data-slideout-open')).toBe('true')
  expect([...aside()!.querySelectorAll('[data-section]')].map(section => section.getAttribute('data-section'))).toStrictEqual(['resources'])
  act(() => watchConversation(WS, ROOT, 'c1', 'card'))
  await settle(20)
  expect(aside()!.querySelector('[data-sub-agent-row="c1-worker"]')).not.toBeNull()
  // The one remembered width: the canvas Pi panel's slide-out and the flyout share it.
  localStorage.setItem('cate.piAgent.slideOutWidth', '346')
  act(() => reloadSlideOutPrefs())
  await settle(10)
  expect(aside()!.style.width).toBe('346px')
  seed(overview({ id: 'lead' }))
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(900)
  const panel = render(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
  views.push(panel)
  click(panel.host.querySelector('[data-slideout-button]'))
  await settle(30)
  expect(panel.host.querySelector<HTMLElement>('[data-slideout]')!.style.width).toBe('346px')
  panel.unmount(); views.pop()
  // (seed() replaced the workspace's overviews for the panel; put c1's back.)
  setOverviews(withContent('c1'), overviewFor('c2'))
  await settle(10)

  // Closes with the button, its ×, and Esc.
  click(button())
  await settle(250)
  expect(aside()).toBeNull()
  click(button())
  await settle(30)
  click(aside()!.querySelector('[aria-label="Close In this chat"]'))
  await settle(250)
  expect(aside()).toBeNull()
  click(button())
  await settle(30)
  escape()
  await settle(250)
  expect(aside()).toBeNull()
  // Esc inside a text field elsewhere belongs to that field while it holds
  // something to revert; an empty field lets the flyout, the top layer, close.
  click(button())
  await settle(30)
  const field = document.createElement('textarea')
  field.value = 'A title being edited'
  document.body.append(field)
  escape(field)
  await settle(250)
  expect(aside()).not.toBeNull()
  field.value = ''
  escape(field)
  await settle(250)
  expect(aside()).toBeNull()
  field.remove()
  click(button())
  await settle(30)

  // While a recording runs, the first Esc cancels the recording and the flyout stays open;
  // the recording controller listens on the window's capture phase, ahead of the flyout.
  const dictation = render(<DictationHost />)
  views.push(dictation)
  let recording = true
  const cancel = vi.spyOn(voiceController, 'escape').mockImplementation(() => { const was = recording; recording = false; return was })
  escape()
  await settle(250)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(aside()).not.toBeNull()
  expect(aside()!.getAttribute('data-slideout-open')).toBe('true')
  escape()
  await settle(250)
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(aside()).toBeNull()
})

test('T-U-111 auto-opens on first content while watched, or on switching to a conversation that got content in the background; once per conversation, persisted; the canvas Pi panel never auto-opens', async () => {
  expect(shouldAutoOpen(voiceChat('x'), overviewFor('x'))).toBe(false)
  expect(shouldAutoOpen(voiceChat('x'), withContent('x'))).toBe(true)
  expect(shouldAutoOpen(voiceChat('x', { voice: voiceRecord({ overviewAutoOpened: true }) }), withContent('x'))).toBe(false)
  // A typed chat has no voice record and no flag: it never opens by itself.
  expect(shouldAutoOpen({ voice: undefined }, withContent('x'))).toBe(false)

  setOverviews(overviewFor('c1'), overviewFor('c2'))
  const host = await sidebar()
  expect(aside()).toBeNull()
  // c1's first sub-agent arrives while it is watched: the flyout opens by itself and the flag is set.
  setOverviews(withContent('c1'), overviewFor('c2'))
  await settle(30)
  expect(aside()?.getAttribute('data-slideout-open')).toBe('true')
  expect(useChatsStore.getState().getChat(ROOT, 'c1')!.voice!.overviewAutoOpened).toBe(true)
  // The flag persists with the chat.
  const saved = api.projectChatsSave.mock.calls.at(-1)![1] as { id: string; voice?: { overviewAutoOpened: boolean } }[]
  expect(saved.find(chat => chat.id === 'c1')!.voice!.overviewAutoOpened).toBe(true)
  // Closed; a second sub-agent: it stays closed.
  click(host.querySelector('[data-slideout-button]'))
  await settle(250)
  expect(aside()).toBeNull()
  setOverviews(withContent('c1', { subAgents: [subAgent({ id: 'c1-worker' }), subAgent({ id: 'c1-second' })] }), overviewFor('c2'))
  await settle(30)
  expect(aside()).toBeNull()
  expect(host.querySelector('[data-slideout-badge]')!.textContent).toBe('2')
  // c2 gets its first content in the background: nothing opens until the user switches to it.
  setOverviews(withContent('c1', { subAgents: [subAgent({ id: 'c1-worker' }), subAgent({ id: 'c1-second' })] }), withContent('c2'))
  await settle(30)
  expect(aside()).toBeNull()
  expect(useChatsStore.getState().getChat(ROOT, 'c2')!.voice!.overviewAutoOpened).toBe(false)
  act(() => watchConversation(WS, ROOT, 'c2', 'card'))
  await settle(30)
  expect(aside()?.getAttribute('data-slideout-open')).toBe('true')
  expect(aside()!.querySelector('[data-sub-agent-row="c2-worker"]')).not.toBeNull()
  expect(useChatsStore.getState().getChat(ROOT, 'c2')!.voice!.overviewAutoOpened).toBe(true)
  // Back to c1: it follows, still open; c1's flag was already set, so nothing changes.
  const saves = api.projectChatsSave.mock.calls.length
  act(() => watchConversation(WS, ROOT, 'c1', 'card'))
  await settle(30)
  expect(aside()?.getAttribute('data-slideout-open')).toBe('true')
  expect(api.projectChatsSave).toHaveBeenCalledTimes(saves)
  // Another conversation's first content opens it too, once.
  click(host.querySelector('[data-slideout-button]'))
  await settle(250)
  seedVoice([voiceChat('c3')], { watched: 'c3' })
  expect(useChatsStore.getState().getChat(ROOT, 'c3')!.voice!.overviewAutoOpened).toBe(false)
  setOverviews(withContent('c3'))
  await settle(30)
  expect(aside()?.getAttribute('data-slideout-open')).toBe('true')
  expect(useChatsStore.getState().getChat(ROOT, 'c3')!.voice!.overviewAutoOpened).toBe(true)
  // Marking is idempotent and ignores chats without a voice record.
  markOverviewAutoOpened(ROOT, 'c3')
  markOverviewAutoOpened(ROOT, 'missing')
  expect(useChatsStore.getState().getChat(ROOT, 'c3')!.voice!.overviewAutoOpened).toBe(true)

  // Phase 9 INV-08 holds for the canvas Pi panel: a spawn and a question open nothing.
  const data = overview()
  seed(data)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(900)
  const panel = render(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
  views.push(panel)
  act(() => seed({ ...data, status: 'needs-input', subAgents: [subAgent({ id: 'a', status: 'needs-input' })] }))
  await settle(50)
  expect(panel.host.querySelector('[data-slideout]')).toBeNull()
})

test('T-U-110 with focus in a map that consumes every Escape: the recording takes the first, the flyout the next', async () => {
  setOverviews(withContent('c1'))
  act(() => useChatsStore.getState().patchChat(ROOT, 'c1', { voice: voiceRecord({ overviewAutoOpened: true }) }))
  const dictation = render(<DictationHost />)
  views.push(dictation)
  const host = await sidebar()
  // A map panel as the app has it: focused, and its own Escape rungs (close the
  // detail pane, clear the selection) prevent and stop every Escape it sees.
  const mapEscapes = vi.fn()
  const map = render(<section data-panel-key-scope tabIndex={-1} aria-label="Map" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); mapEscapes() } }}><div data-node-face tabIndex={-1}>Beta feedback triage</div></section>)
  views.push(map)
  const face = map.host.querySelector<HTMLElement>('[data-node-face]')!
  face.focus()
  click(host.querySelector('[data-slideout-button]'))
  await settle(30)
  expect(aside()).not.toBeNull()
  let recording = true
  const cancel = vi.spyOn(voiceController, 'escape').mockImplementation(() => { const was = recording; recording = false; return was })
  escape(face)
  await settle(250)
  // #1: the recording is cancelled; the flyout stays.
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(aside()).not.toBeNull()
  expect(mapEscapes).not.toHaveBeenCalled()
  escape(face)
  await settle(250)
  // #2: the flyout, the top layer, closes — the map does not take it.
  expect(aside()).toBeNull()
  expect(mapEscapes).not.toHaveBeenCalled()
  // With the flyout gone, the map's own rungs have Escape again.
  escape(face)
  expect(mapEscapes).toHaveBeenCalledTimes(1)
})

test('T-U-110 with the flyout open, an Escape stays with what owns it: the goal editor, an open composer popup, a terminal and Monaco keep theirs, a window listener still hears one, and an Escape nobody took closes the flyout', async () => {
  setOverviews(withContent('c1'))
  act(() => useChatsStore.getState().patchChat(ROOT, 'c1', { voice: voiceRecord({ overviewAutoOpened: true }) }))
  const host = await sidebar()
  const view = host.querySelector<HTMLElement>('[data-voice-view]')!
  const open = async () => { if (!aside()) { click(host.querySelector('[data-slideout-button]')); await settle(30) } expect(aside()).not.toBeNull() }
  await open()

  // The header's goal editor (GoalEditor.tsx): Esc cancels the edit — the
  // editor prevents and stops it — and the flyout stays open.
  const goal = document.createElement('textarea')
  goal.value = 'Triage the beta feedback'
  const editCancelled = vi.fn()
  goal.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); editCancelled() } })
  view.append(goal)
  escape(goal)
  await settle(250)
  expect(editCancelled).toHaveBeenCalledTimes(1)
  expect(aside()).not.toBeNull()
  goal.remove()

  // The composer's slash popup (ChatComposer.tsx): Esc closes the popup, which
  // only prevents the event; the flyout leaves a handled Escape alone.
  const composer = document.createElement('textarea')
  composer.value = '/'
  const popupClosed = vi.fn()
  composer.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); popupClosed() } })
  view.append(composer)
  escape(composer)
  await settle(250)
  expect(popupClosed).toHaveBeenCalledTimes(1)
  expect(aside()).not.toBeNull()
  composer.remove()

  // The model selector's window-level listener (ChatComposer.tsx) still
  // receives the Escape the flyout closes on.
  const windowListener = vi.fn()
  window.addEventListener('keydown', windowListener)
  escape()
  await settle(250)
  expect(aside()).toBeNull()
  expect(windowListener).toHaveBeenCalledTimes(1)
  window.removeEventListener('keydown', windowListener)
  await open()

  // A terminal: xterm's hidden textarea is empty between keys and takes every
  // key it gets (vim's Esc). The flyout never takes it.
  const terminal = document.createElement('div')
  terminal.className = 'xterm'
  const helper = document.createElement('textarea')
  helper.className = 'xterm-helper-textarea'
  const ptyKeys = vi.fn()
  helper.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); ptyKeys() } })
  terminal.append(helper)
  document.body.append(terminal)
  escape(helper)
  await settle(250)
  expect(ptyKeys).toHaveBeenCalledTimes(1)
  expect(aside()).not.toBeNull()
  terminal.remove()

  // Monaco: its hidden textarea, empty; with no keybinding for Escape nothing
  // prevents the event, and the flyout still leaves the editor its key.
  const editor = document.createElement('div')
  editor.className = 'monaco-editor'
  const input = document.createElement('textarea')
  input.className = 'inputarea'
  const editorKeys = vi.fn()
  input.addEventListener('keydown', editorKeys)
  editor.append(input)
  document.body.append(editor)
  escape(input)
  await settle(250)
  expect(editorKeys).toHaveBeenCalledTimes(1)
  expect(aside()).not.toBeNull()
  editor.remove()

  // An Escape nobody took — the bare canvas — still closes it.
  escape()
  await settle(250)
  expect(aside()).toBeNull()
})

test.each(['fold', 'popup'] as const)('T-U-110 expanded map breadcrumb keeps Escape on the %s', async focus => {
  setOverviews(withContent('c1'))
  const host = await sidebar()
  if (!aside()) { click(host.querySelector('[data-slideout-button]')); await settle(30) }
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(120)
  const map = render(<section data-panel-key-scope><Breadcrumb segments={[
    { id: null, title: 'Knowledge' }, { id: 'a', title: 'Architecture' },
    { id: 'b', title: 'Process model' }, { id: 'c', title: 'Current node' },
  ]} count={1} onNavigate={vi.fn()} /></section>)
  views.push(map)
  const fold = map.host.querySelector<HTMLButtonElement>('[aria-label="Expand map path"]')!
  click(fold)
  const popup = map.host.querySelector<HTMLElement>('[aria-label="Full map path"]')!
  expect(popup).not.toBeNull()
  const focused = focus === 'fold' ? fold : popup.querySelector('button')!
  focused.focus()
  escape(focused)
  await settle(250)
  expect(fold.getAttribute('aria-expanded')).toBe('false')
  expect(map.host.querySelector('[aria-label="Full map path"]')).toBeNull()
  expect(aside()).not.toBeNull()
})
