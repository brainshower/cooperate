// @vitest-environment jsdom
// The palette's Build an extension… (Extensions REQ-004.6, Build Spec C-27): a
// new chat beside the active panel, in Build an extension mode, with focus in
// its composer and nothing sent.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const h = vi.hoisted(() => ({
  send: vi.fn(() => 'chat-1'),
  besideTab: vi.fn(), forActive: vi.fn(), location: vi.fn(),
  openDeck: vi.fn(async () => {}), openAsPanel: vi.fn(() => 'file-panel'),
}))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false } }))
vi.mock('../lib/workspace/canvasAccess', async (original) => ({ ...await original<typeof import('../lib/workspace/canvasAccess')>(), placementBesideTab: h.besideTab, placementForActivePanel: h.forActive }))
vi.mock('../lib/workspace/panelReveal', async (original) => ({ ...await original<typeof import('../lib/workspace/panelReveal')>(), resolvePanelLocation: h.location }))
vi.mock('../chat/useComposerModels', () => ({ useComposerModels: () => ({ models: [], refreshModels: vi.fn() }) }))
vi.mock('../chat/useComposerWorktrees', () => ({ useComposerWorktrees: () => ({ worktrees: [], onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() }) }))
vi.mock('../../agent/renderer/OrchestrationPreflight', () => ({ useOrchestrationPreflight: () => ({ status: null }), OrchestrationPreflight: () => null }))
vi.mock('../../agent/renderer/agentSend', () => ({ sendDirectAgentMessage: h.send }))
vi.mock('../lib/fs/presentationFiles', async (original) => ({ ...await original<typeof import('../lib/fs/presentationFiles')>(), openPresentationFile: h.openDeck }))
vi.mock('../lib/fs/fileRouting', async (original) => ({ ...await original<typeof import('../lib/fs/fileRouting')>(), openFileAsPanel: h.openAsPanel }))

import { PuzzlePiece } from '@phosphor-icons/react'
import common from '../../shared/i18n/locales/en/common.json'
import { CommandPalette } from './CommandPalette'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { useNavStore } from '../nav/navStore'
import { DEFAULT_NAV_SIDEBAR } from '../../shared/navSidebar'
import { setActivePanel } from '../lib/activePanel'
import { runAction } from '../lib/runAction'
import { useProviderReadinessStore } from '../stores/providerReadinessStore'
import { useBuildExtensionStarts } from '../../agent/renderer/buildExtensionStart'
import { CateAgentChatView } from '../../agent/renderer/AgentChatView'
import { recordRecentFile } from '../lib/fs/recentFiles'

let host: HTMLDivElement
let root: Root
const createCateAgent = vi.fn((_ws: string, _position?: unknown, _placement?: unknown) => 'new-chat-panel')
const row = (title: string) => [...host.querySelectorAll<HTMLElement>('[data-palette-command]')].find(el => el.textContent?.includes(title))
function draw(windowType: 'main' | 'dock' = 'main') {
  act(() => root.render(<WindowTypeContext.Provider value={windowType}><CommandPalette /></WindowTypeContext.Provider>))
}
const pick = async () => { await act(async () => { row('Build an extension…')!.click() }) }

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  for (const mock of [h.send, h.besideTab, h.forActive, h.location, h.openDeck, h.openAsPanel, createCateAgent]) mock.mockClear()
  h.forActive.mockReturnValue({ target: 'dock', zone: 'center', stackId: 'stack-a' })
  h.besideTab.mockReturnValue({ target: 'dock', zone: 'center', stackId: 'stack-a', split: 'right', focus: true })
  h.location.mockReturnValue({ kind: 'dock' })
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/p', panels: { canvas: { id: 'canvas', type: 'canvas', title: 'Canvas' } } } as never], selectedWorkspaceId: 'ws', createCateAgent } as never)
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, byRoot: {} }, loaded: true, searchFocusRequest: 0 })
  useProviderReadinessStore.setState({ loaded: true, statuses: [{ id: 'anthropic', connected: true, method: 'oauth' }], ensureStarted: vi.fn() } as never)
  useBuildExtensionStarts.setState({ waiting: {} })
  useUIStore.getState().setShowCommandPalette(true)
  setActivePanel('editor-1')
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); setActivePanel(null); useUIStore.getState().setShowCommandPalette(false); localStorage.clear() })

describe('Build an extension…', () => {
  it('T-U-163: is a palette command with the puzzle-piece glyph, in the main window and a detached one', () => {
    draw()
    const command = row('Build an extension…')!
    expect(command.getAttribute('data-palette-command')).toBe('buildExtension')
    expect(common.commandPalette.buildExtension).toBe('Build an extension…')
    const reference = document.createElement('div'); const referenceRoot = createRoot(reference)
    act(() => referenceRoot.render(<PuzzlePiece size={16} />))
    expect(command.querySelector('svg')!.innerHTML).toBe(reference.querySelector('svg')!.innerHTML)
    act(() => referenceRoot.unmount())
    draw('dock')
    expect(row('Build an extension…')).toBeTruthy()
  })

  it('T-U-163: opens a new chat in a split beside the active tab, and the chat starts in Build an extension mode with focus in its composer; nothing is sent', async () => {
    draw()
    await pick()
    expect(h.besideTab).toHaveBeenCalledExactlyOnceWith('ws', 'editor-1')
    expect(createCateAgent).toHaveBeenCalledExactlyOnceWith('ws', undefined, { target: 'dock', zone: 'center', stackId: 'stack-a', split: 'right', focus: true })
    expect(useUIStore.getState().showCommandPalette).toBe(false)

    // The new panel's chat, mounting after the command ran.
    const panel = document.createElement('div'); document.body.appendChild(panel); const panelRoot = createRoot(panel)
    await act(async () => { panelRoot.render(<CateAgentChatView wsId="ws" rootPath="/tmp/p" chatId={null} hostPanelId="new-chat-panel" />) })
    const chip = panel.querySelector('button[aria-label="Remove Build an extension mode"]')
    expect(chip?.textContent).toBe('Build an extension')
    expect(document.activeElement).toBe(panel.querySelector('textarea'))
    expect(panel.querySelector('textarea')!.value).toBe('')
    expect(h.send).not.toHaveBeenCalled()
    expect(useBuildExtensionStarts.getState().waiting).toStrictEqual({})

    // Another new chat, opened the ordinary way, has no mode.
    const plain = document.createElement('div'); document.body.appendChild(plain); const plainRoot = createRoot(plain)
    await act(async () => { plainRoot.render(<CateAgentChatView wsId="ws" rootPath="/tmp/p" chatId={null} hostPanelId="some-other-panel" />) })
    expect(plain.querySelector('button[aria-label="Remove Build an extension mode"]')).toBeNull()
    act(() => { panelRoot.unmount(); plainRoot.unmount() }); panel.remove(); plain.remove()
  })

  it('T-U-163: beside a panel on a canvas the chat lands next to that panel\'s node', async () => {
    h.forActive.mockReturnValue(undefined)
    h.location.mockReturnValue({ kind: 'canvas', canvasPanelId: 'canvas-1' })
    await runAction('buildExtension', undefined, { source: 'palette' })
    expect(h.location).toHaveBeenCalledWith('ws', 'editor-1')
    expect(createCateAgent).toHaveBeenCalledExactlyOnceWith('ws', undefined, { target: 'canvas', canvasPanelId: 'canvas-1', placementGroupId: 'editor-1' })
    expect(useBuildExtensionStarts.getState().waiting).toStrictEqual({ 'new-chat-panel': 1 })
  })

  it('T-U-163: with a canvas active the chat lands on that canvas; with nothing active it takes the default place', async () => {
    h.forActive.mockReturnValue({ target: 'canvas', canvasPanelId: 'editor-1' })
    await runAction('buildExtension')
    expect(createCateAgent).toHaveBeenLastCalledWith('ws', undefined, { target: 'canvas', canvasPanelId: 'editor-1' })
    expect(h.besideTab).not.toHaveBeenCalled()
    setActivePanel(null)
    h.forActive.mockReturnValue(undefined)
    await runAction('buildExtension')
    expect(createCateAgent).toHaveBeenLastCalledWith('ws', undefined, undefined)
    // A tab that cannot be split falls back to a tab in the same stack.
    setActivePanel('editor-1')
    h.forActive.mockReturnValue({ target: 'dock', zone: 'center', stackId: 'stack-a' })
    h.besideTab.mockReturnValue(null)
    await runAction('buildExtension')
    expect(createCateAgent).toHaveBeenLastCalledWith('ws', undefined, { target: 'dock', zone: 'center', stackId: 'stack-a' })
  })

  it('T-U-163: with no workspace folder chosen, cancelling the folder dialog opens no chat and leaves no mode waiting', async () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '', panels: {} } as never] })
    window.electronAPI = { ...(window.electronAPI ?? {}), openFolderDialog: vi.fn(async () => null) } as unknown as Window['electronAPI']
    await runAction('buildExtension')
    expect(createCateAgent).not.toHaveBeenCalled()
    expect(useBuildExtensionStarts.getState().waiting).toStrictEqual({})
  })

  it('T-U-163: with no provider set up the chat still opens, showing the usual notice with the mode on', async () => {
    useProviderReadinessStore.setState({ loaded: true, statuses: [] } as never)
    await runAction('buildExtension')
    expect(createCateAgent).toHaveBeenCalledTimes(1)
    const panel = document.createElement('div'); document.body.appendChild(panel); const panelRoot = createRoot(panel)
    await act(async () => { panelRoot.render(<CateAgentChatView wsId="ws" rootPath="/tmp/p" chatId={null} hostPanelId="new-chat-panel" />) })
    expect(panel.querySelector('[role=status]')!.textContent).toContain('Connect an AI model to start chatting.')
    expect(panel.querySelector('button[aria-label="Remove Build an extension mode"]')).not.toBeNull()
    expect(panel.querySelector('[data-starter]')).toBeNull()
    act(() => panelRoot.unmount()); panel.remove()
  })
})

describe('CommandPalette — opening a deck (PPTX Presentations REQ-013)', () => {
  const fileRow = (name: string) => [...host.querySelectorAll<HTMLElement>('.cursor-pointer')].find(el => el.querySelector('.text-primary')?.textContent === name)

  it('T-I-001 a deck picked in the palette opens in the default app and creates no panel', async () => {
    recordRecentFile('ws', '/tmp/p/Deck.pptx')
    draw()
    const deck = fileRow('Deck.pptx')
    expect(deck).toBeTruthy()
    await act(async () => { deck!.click() })
    expect(h.openDeck).toHaveBeenCalledExactlyOnceWith('/tmp/p/Deck.pptx', 'ws')
    expect(h.openAsPanel).not.toHaveBeenCalled()
    expect(useUIStore.getState().showCommandPalette).toBe(false)
  })

  it('T-I-001 any other file picked in the palette still opens as a panel', async () => {
    recordRecentFile('ws', '/tmp/p/notes.md')
    draw()
    await act(async () => { fileRow('notes.md')!.click() })
    expect(h.openAsPanel).toHaveBeenCalledWith('ws', '/tmp/p/notes.md')
    expect(h.openDeck).not.toHaveBeenCalled()
  })
})
