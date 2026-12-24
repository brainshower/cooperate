// Voice in the right sidebar. Toolbar and Sidebar REQ-004 and REQ-008 (Test
// Plan §4.1.4, §4.1.8): the rail's microphone moved to the toolbar, so with a
// canvas the right side is the Voice panel alone; with no canvas, the rail.
import React, { act } from 'react'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
vi.mock(import('../voice/tones'), () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../panels/registry', () => ({ getPanelDef: () => ({ create: vi.fn(), icon: (props: { size?: number }) => <svg width={props.size} /> }) }))
vi.mock('../stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
const mounted = vi.hoisted(() => ({ voiceView: vi.fn() }))
vi.mock(import('../../agent/renderer/voice/VoiceView'), async (original) => {
  const actual = await original<typeof import('../../agent/renderer/voice/VoiceView')>()
  return { ...actual, VoiceView: (props: { wsId: string; rootPath: string }) => { mounted.voiceView(props); return <div data-voice-view-stub data-ws={props.wsId} data-root={props.rootPath} /> } }
})
import { Microphone } from '@phosphor-icons/react'
import type { Interrupt } from '../../shared/types'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { revealInterrupt } from '../interrupts/NeedsInputSection'
import { voiceController } from '../voice/voiceRuntime'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { useVoiceModeStore, type VoiceTurn } from '../../agent/renderer/voice/voiceStore'
import { render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Rendered } from '../../agent/renderer/voice/test-support/voiceFixtures'
import { RightSidebar, SidebarViewContent, VIEW_META } from './Sidebar'
import { openVoiceView } from '../../agent/renderer/voice/voiceConversations'
import { t } from '../../shared/i18n'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { releaseCanvasStoreForPanel } from '../stores/canvasStore'

let views: Rendered[] = []
let state: Record<string, unknown>
beforeEach(() => {
  stubVoiceElectron({ windowIsFullscreen: vi.fn(async () => false), onWindowFullscreenChange: vi.fn(() => () => {}), interruptReveal: vi.fn(async () => {}) })
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  useSettingsStore.setState({ sidebarLayout: { left: ['workspaces', 'explorer'], right: ['git', 'search', 'cateAgent'] } } as never)
  state = { kind: 'idle' }
  vi.spyOn(voiceController, 'getSnapshot').mockReturnValue(state as never)
  mounted.voiceView.mockClear()
})
afterEach(() => { views.forEach(view => view.unmount()); views = []; vi.restoreAllMocks() })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }
const turn = (acts: 'new' | 'continue', mode: 'new' | 'continue' = acts): VoiceTurn => ({ id: 't', sessionId: 's', wsId: WS, rootPath: ROOT, mode, acts, chatId: acts === 'continue' ? 'c1' : null, capture: null, include: acts === 'new', startedAt: 1 })
const right = (host: Element) => host.querySelector<HTMLElement>('[data-sidebar-side="right"]')!
const widthOf = (host: Element) => right(host).style.width
const close = (host: Element) => host.querySelector<HTMLButtonElement>('[data-voice-panel-close]')
const railVoice = (host: Element) => host.querySelector<HTMLButtonElement>('[data-sidebar-side="right"] [data-toolbar-voice]')
/** Give the workspace a canvas panel, or take it away (tabs only). */
const withCanvas = (on: boolean) => act(() => {
  useAppStore.setState(s => ({ workspaces: s.workspaces.map(ws => ws.id === WS ? { ...ws, panels: on ? { cv: { id: 'cv', type: 'canvas', title: 'Canvas' } } : { t1: { id: 't1', type: 'terminal', title: 'Terminal' } } } as never : ws) }))
})

test('T-U-066 the view with id cateAgent is titled "Voice", has the microphone icon, and renders the Voice view', async () => {
  expect(t(VIEW_META.cateAgent.titleKey)).toBe('Voice')
  expect(VIEW_META.cateAgent.icon).toBe(Microphone)
  // The id is kept: saved layouts and the harness name it (INV-02).
  expect(Object.keys(VIEW_META)).toContain('cateAgent')
  expect(Object.values(VIEW_META).map(meta => t(meta.titleKey))).not.toContain('Cate Agent')

  const content = show(<SidebarViewContent view="cateAgent" rootPath={ROOT} />)
  expect(content.querySelector('[data-voice-view-stub]')).not.toBeNull()
  expect(mounted.voiceView).toHaveBeenCalledWith({ wsId: WS, rootPath: ROOT })
})

test('T-U-066 NeedsInputSection.showChat still resolves the view, on the right rail even from an old left-rail arrangement', async () => {
  const record: Interrupt = { id: 'int-1', state: 'pending', source: 'ask_user', workspaceId: WS, createdAt: 1, dialogId: 'q1', actor: { id: `cate-agent:${WS}:cate-direct:c1`, displayName: 'Voice', kind: 'agent', workspaceId: WS },
    askerPanelId: 'cate-direct:c1', affordances: { accept: true, cancel: true }, payload: { questions: [{ text: 'Which region?' }] } } as unknown as Interrupt
  useInterruptStore.setState({ pending: [record] } as never)
  useCateAgentStore.setState({ byWs: {} })
  useUIStore.setState({ rightSidebarHidden: true, activeRightSidebarView: 'git' })
  await act(async () => { await revealInterrupt('int-1') })
  expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
  expect(useCateAgentStore.getState().byWs[WS]?.activeChatId).toBe('c1')
  // A layout saved with Voice on the left rail loads with Voice on the right
  // (Navigation Consolidation removed the left rail).
  useSettingsStore.setState({ sidebarLayout: { left: ['cateAgent', 'explorer'], right: ['git', 'search'] } } as never)
  useUIStore.setState({ leftSidebarHidden: true, rightSidebarHidden: true, activeRightSidebarView: null })
  await act(async () => { await revealInterrupt('int-1') })
  expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent', leftSidebarHidden: true })
})

test('T-U-008 with a canvas and Voice closed: width 0, no rail, no rail icon, no panel close button', async () => {
  withCanvas(true)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: null })
  const host = show(<RightSidebar />)
  await settle()
  expect(widthOf(host)).toBe('0px')
  expect(right(host).className).not.toContain('border-l')
  expect(host.querySelector('[data-sidebar-view]')).toBeNull()
  expect(host.querySelector('[data-toolbar-layout="rail"]')).toBeNull()
  expect(host.querySelector('[data-toolbar-voice]')).toBeNull()
  expect(close(host)).toBeNull()
})

test('T-U-009 with a canvas and Voice open: the panel alone at 340 px, resizable, with a close button that closes Voice', async () => {
  withCanvas(true)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
  const host = show(<RightSidebar />)
  await settle()
  expect(widthOf(host)).toBe('340px')
  expect(right(host).className).toContain('border-l')
  expect(host.querySelector('[data-toolbar-layout="rail"]')).toBeNull()
  expect(host.querySelector('[data-voice-view-stub]')!.getAttribute('data-root')).toBe(ROOT)
  // Resize from the inner edge: drag 100 px towards the canvas, then past the 600 px maximum.
  const handle = right(host).querySelector<HTMLElement>('.cursor-col-resize')!
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 0 })
  act(() => { handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 900 })) })
  act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 800 })) })
  expect(widthOf(host)).toBe('440px')
  act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 200 })) })
  expect(widthOf(host)).toBe('600px')
  act(() => { window.dispatchEvent(new MouseEvent('mouseup')) })
  // The strip's button: "Hide sidebar", 32 px, closing Voice without hiding the sidebar (ASSUMPTION-02).
  const button = close(host)!
  expect(button.getAttribute('aria-label')).toBe('Hide sidebar')
  expect(button.className).toContain('w-8 h-8')
  act(() => { button.click() })
  expect(useUIStore.getState()).toMatchObject({ activeRightSidebarView: null, rightSidebarHidden: false })
  expect(widthOf(host)).toBe('0px')
})

test('T-U-010 with a canvas, a hidden flag left over from the tabs-only rail keeps the panel shut until Voice opens', async () => {
  withCanvas(true)
  useUIStore.setState({ rightSidebarHidden: true, activeRightSidebarView: 'cateAgent' })
  const host = show(<RightSidebar />)
  await settle()
  expect(widthOf(host)).toBe('0px')
  act(() => { openVoiceView() })
  expect(widthOf(host)).toBe('340px')
})

test('T-U-019 with no canvas the rail shows: Terminal … extensions, a divider, then Voice, and no canvas-only button', async () => {
  withCanvas(false)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: null })
  const host = show(<RightSidebar />)
  await settle()
  expect(widthOf(host)).toBe('40px')
  const rail = host.querySelector('[data-toolbar-layout="rail"]')!
  const sequence = [...rail.querySelectorAll<HTMLElement>('button, [data-toolbar-divider]')].map(el => (el.hasAttribute('data-toolbar-divider') ? '|' : el.getAttribute('aria-label')!.replace(/^New /, '').split(/[ .(]/)[0]))
  expect(sequence).toEqual(['Terminal', 'Browser', 'Document', 'Agent', 'Board', 'Map', '|', 'Voice'])
  expect(rail.querySelector('[data-toolbar-zoom-level]')).toBeNull()
  // The rail's header keeps its Hide sidebar button, which hides rail and panel.
  act(() => { railVoice(host)!.click() })
  expect(widthOf(host)).toBe('380px')
  const hide = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === 'Hide sidebar' && !b.hasAttribute('data-voice-panel-close'))!
  act(() => { hide.click() })
  expect(useUIStore.getState().rightSidebarHidden).toBe(true)
  expect(widthOf(host)).toBe('0px')
  // No panel close strip beside a rail: the rail is how it closes.
  expect(close(host)).toBeNull()
})

test('T-U-021 the rail appears when the last canvas closes and goes when one is added, without a reload', async () => {
  withCanvas(true)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: null })
  const host = show(<RightSidebar />)
  await settle()
  expect(railVoice(host)).toBeNull()
  withCanvas(false)
  expect(railVoice(host)).not.toBeNull()
  expect(widthOf(host)).toBe('40px')
  withCanvas(true)
  expect(railVoice(host)).toBeNull()
  expect(widthOf(host)).toBe('0px')
})

// Toolbar and Sidebar REQ-011 and REQ-013 (Test Plan §4.2.3, §4.2.5): in Right
// position the rail holds the full list for the workspace's canvas.
const toolbarRight = (on: boolean) => act(() => { useSettingsStore.setState({ toolbarPosition: on ? 'right' : 'bottom' }) })
/** The canvas as a centre tab of this window, so the rail can act on it. */
const dockCanvas = () => { withCanvas(true); getOrCreateWorkspaceDockStore(WS).getState().dockPanel('cv', 'center') }
afterEach(() => { toolbarRight(false); releaseWorkspaceDockStore(WS); releaseCanvasStoreForPanel('cv') })

test('T-U-027 Right: the rail shows the full list, zoom in a footer outside the scrolling column, the header outside it too, and one Voice button', async () => {
  dockCanvas()
  toolbarRight(true)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: null })
  const host = show(<RightSidebar />)
  await settle()
  expect(widthOf(host)).toBe('40px')
  const rail = host.querySelector('[data-toolbar-layout="rail"]')!
  const column = rail.querySelector<HTMLElement>('[data-onboarding="toolbar"]')!
  expect(column.className).toContain('overflow-y-auto')
  const sequence = [...column.querySelectorAll<HTMLElement>('button, [data-toolbar-divider]')].map(el => (el.hasAttribute('data-toolbar-divider') ? '|' : el.getAttribute('aria-label')!.replace(/^New /, '').split(/[ .(]/)[0]))
  expect(sequence).toEqual(['Hand', 'Parallel', '|', 'Terminal', 'Browser', 'Document', 'Agent', 'Board', 'Map', '|', 'Voice', 'Show'])
  // Zoom − % + sits in a footer outside the scrolling column.
  const footer = rail.querySelector('[data-toolbar-zoom]')!
  expect(column.contains(footer)).toBe(false)
  expect(footer.querySelector('[data-toolbar-zoom-level]')!.textContent).toBe('100%')
  // The Hide sidebar header is outside the column too.
  const hide = [...right(host).querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === 'Hide sidebar')!
  expect(column.contains(hide)).toBe(false)
  expect(document.querySelectorAll('[data-toolbar-voice]')).toHaveLength(1)
  // Bottom takes the rail away again (the bar comes back on the canvas).
  toolbarRight(false)
  expect(host.querySelector('[data-toolbar-layout="rail"]')).toBeNull()
  expect(widthOf(host)).toBe('0px')
})

test('T-U-030 Right: hiding gives width 0, and showing again restores the rail with Voice open as it was', async () => {
  dockCanvas()
  toolbarRight(true)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
  const host = show(<RightSidebar />)
  await settle()
  expect(widthOf(host)).toBe('380px')
  const hide = [...right(host).querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === 'Hide sidebar')!
  act(() => { hide.click() })
  expect(useUIStore.getState().rightSidebarHidden).toBe(true)
  expect(widthOf(host)).toBe('0px')
  // The floating Show sidebar toggle (MainWindowShell, T-U-032) clears the flag.
  act(() => { useUIStore.getState().setRightSidebarHidden(false) })
  expect(widthOf(host)).toBe('380px')
  expect(host.querySelector('[data-toolbar-layout="rail"]')).not.toBeNull()
  expect(host.querySelector('[data-voice-view-stub]')).not.toBeNull()
})
