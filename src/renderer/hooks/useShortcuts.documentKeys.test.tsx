// Document shortcuts — through the window handler and the editor's per-panel state
// Test Plan: hotkey-review §4.1.2
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { makeTerminalKeyEventHandler } from '../lib/terminal/terminalInput'
import { setActivePanel } from '../lib/activePanel'
import { EditorPanelHeader } from '../panels/EditorPanelHeader'
import { useAppStore } from '../stores/appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { useShortcuts } from './useShortcuts'

const app = useAppStore.getState()
const url = location.href
const panel = { isDirty: false, owner: null, creatorActorId: 'human:test' }

beforeEach(() => {
  history.replaceState(null, '', '?platform=darwin')
  vi.stubGlobal('electronAPI', {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
    uiBreakpoint: vi.fn<Window['electronAPI']['uiBreakpoint']>(),
  })
  useAppStore.setState({
    selectedWorkspaceId: 'ws',
    workspaces: [{
      id: 'ws', name: 'Workspace', color: '', rootPath: '',
      panels: {
        canvas: { ...panel, id: 'canvas', type: 'canvas', title: 'Canvas' },
        notes: { ...panel, id: 'notes', type: 'editor', title: 'Notes', filePath: 'notes.md' },
        code: { ...panel, id: 'code', type: 'editor', title: 'Code', filePath: 'code.ts' },
        term: { ...panel, id: 'term', type: 'terminal', title: 'Terminal' },
        browser: { ...panel, id: 'browser', type: 'browser', title: 'Browser' },
        chat: { ...panel, id: 'chat', type: 'cateAgent', title: 'Chat' },
      },
    }],
  })
})

afterEach(() => {
  setActivePanel(null)
  releaseCanvasStoreForPanel('canvas')
  act(() => useAppStore.setState(app, true))
  history.replaceState(null, '', url)
})

function press(key: 'v' | 'o', linux = false) {
  return fireEvent.keyDown(document.activeElement!, { key, shiftKey: true, metaKey: !linux, ctrlKey: linux })
}

function NotesHeader() {
  const notes = useAppStore(s => s.workspaces[0]?.panels.notes)
  return <EditorPanelHeader isMarkdown markdownPreview={!!notes?.markdownPreview} outlineOpen={!!notes?.outlineOpen}
    toggleOutline={() => {}} toggleMarkdownPreview={() => {}} search={() => {}} reload={null} />
}

// Requirement: REQ-002 AC1. When the focused Markdown document switches modes by key, the header shall indicate the current mode.
test('T-I-27A.2.01 toggles a focused Markdown document and its header together', () => {
  setActivePanel('notes')
  renderHook(() => useShortcuts())
  render(<><NotesHeader /><textarea /></>)
  screen.getByRole('textbox').focus()
  press('v')
  expect(screen.getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true')
  press('v')
  expect(screen.getByRole('button', { name: 'Edit' })).toHaveAttribute('aria-pressed', 'true')
})

// Requirement: REQ-002 AC1. When a Markdown window is selected without keyboard focus, the key shall preview it.
test('T-I-27A.2.02 previews the selected window without focusing it', () => {
  const canvas = getOrCreateCanvasStoreForPanel('canvas')
  const node = canvas.getState().addNode('notes', 'editor', { x: 0, y: 0 })
  canvas.getState().selectNodes([node], false)
  setActivePanel('canvas')
  renderHook(() => useShortcuts())
  press('v')
  expect(useAppStore.getState().workspaces[0].panels.notes.markdownPreview).toBe(true)
})

// Requirement: REQ-002 AC2. While typing in a code document, the outline key shall open and close its outline.
test('T-I-27A.2.03 toggles the outline from the code editor', () => {
  setActivePanel('code')
  renderHook(() => useShortcuts())
  render(<div className="monaco-editor"><textarea /></div>)
  screen.getByRole('textbox').focus()
  expect(press('o')).toBe(false)
  expect(useAppStore.getState().workspaces[0].panels.code.outlineOpen).toBe(true)
  expect(press('o')).toBe(false)
  expect(useAppStore.getState().workspaces[0].panels.code.outlineOpen).toBe(false)
})

// Requirement: REQ-002 AC3. When preview is pressed in a non-Markdown document, the app shall leave it unchanged.
test('T-I-27A.2.04 ignores preview in code', () => {
  setActivePanel('code')
  renderHook(() => useShortcuts())
  const before = useAppStore.getState().workspaces[0].panels
  expect(press('v')).toBe(true)
  expect(useAppStore.getState().workspaces[0].panels).toStrictEqual(before)
})

// Requirement: REQ-002 AC4. While another surface is active, both document keys shall reach it unchanged, including Linux terminal paste.
describe('T-I-27A.2.05 keys with no document in front', () => {
  it.each(['term', 'browser', 'chat', 'canvas'])('passes both keys through to %s', id => {
    setActivePanel(id)
    renderHook(() => useShortcuts())
    const before = useAppStore.getState().workspaces[0].panels
    expect(press('v')).toBe(true)
    expect(press('o')).toBe(true)
    expect(useAppStore.getState().workspaces[0].panels).toStrictEqual(before)
  })

  it('Ctrl Shift V reaches terminal paste on Linux', () => {
    history.replaceState(null, '', '?platform=linux')
    setActivePanel('term')
    renderHook(() => useShortcuts())
    const paste = vi.fn<() => void>()
    const terminal = makeTerminalKeyEventHandler({ hasSelection: () => false }, () => {}, { copy: () => {}, paste })
    render(<textarea onKeyDown={event => terminal(event.nativeEvent)} />)
    screen.getByRole('textbox').focus()
    press('v', true)
    expect(paste).toHaveBeenCalledExactlyOnceWith()
  })
})
