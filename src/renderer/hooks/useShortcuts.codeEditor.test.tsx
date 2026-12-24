// Keyboard ownership in the code editor — Phase 27A (REQ-007)
// Test Plan: hotkey-review §4.1.7
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { setActivePanel } from '../lib/activePanel'
import { releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useShortcuts } from './useShortcuts'

const app = useAppStore.getState()
const ui = useUIStore.getState()
const url = location.href

beforeEach(() => {
  vi.stubGlobal('electronAPI', {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
    uiBreakpoint: vi.fn<Window['electronAPI']['uiBreakpoint']>(),
  })
  const panel = { isDirty: false, owner: null, creatorActorId: 'human:test' }
  useAppStore.setState({
    selectedWorkspaceId: 'ws',
    workspaces: [{
      id: 'ws', name: 'Workspace', rootPath: '/tmp/code-editor', color: '',
      panels: {
        code: { ...panel, id: 'code', type: 'editor', title: 'Code', filePath: 'example.ts' },
        canvas: { ...panel, id: 'canvas', type: 'canvas', title: 'Canvas' },
        term: { ...panel, id: 'term', type: 'terminal', title: 'Terminal' },
        chat: { ...panel, id: 'chat', type: 'cateAgent', title: 'Chat' },
        browser: { ...panel, id: 'browser', type: 'browser', title: 'Browser' },
      },
    }],
  })
})

afterEach(() => {
  setActivePanel(null)
  releaseWorkspaceDockStore('ws')
  act(() => {
    useAppStore.setState(app, true)
    useUIStore.setState(ui, true)
  })
  history.replaceState(null, '', url)
})

function focusSurface(platform: string, id: string) {
  history.replaceState(null, '', '?platform=' + platform)
  setActivePanel(id)
  renderHook(() => useShortcuts())
  if (id === 'canvas') return document.body
  render(<div className={id === 'code' ? 'monaco-editor' : undefined}><textarea /></div>)
  const input = screen.getByRole('textbox')
  input.focus()
  return input
}

const space = { key: ' ', code: 'Space', ctrlKey: true }

// Requirement: REQ-007 AC1. While typing in the code editor, Control Space shall reach autocomplete without changing tools.
describe('T-I-27A.7.01 Control Space belongs to autocomplete', () => {
  it.each(['darwin', 'linux'])('leaves the event and tool alone on %s', platform => {
    const editor = focusSurface(platform, 'code')
    expect(fireEvent.keyDown(editor, space)).toBe(true)
    expect(useUIStore.getState().activeTool).toBe('select')
  })
})

// Requirement: REQ-007 AC2. Outside the code editor except in Linux terminals, Control Space shall switch the canvas tool.
describe('T-I-27A.7.02 Control Space elsewhere', () => {
  it.each([
    ['darwin', 'canvas'], ['darwin', 'term'], ['darwin', 'browser'], ['darwin', 'chat'],
    ['linux', 'canvas'], ['linux', 'browser'], ['linux', 'chat'],
  ])('switches to Hand on %s in %s', (platform, id) => {
    const target = focusSurface(platform, id)
    expect(fireEvent.keyDown(target, space)).toBe(false)
    expect(useUIStore.getState().activeTool).toBe('hand')
  })
})

// Requirement: REQ-007 AC3. While the code editor has focus, palette, outline and new agent shortcuts shall run the app commands.
describe('T-I-27A.7.03 application shortcuts from the editor', () => {
  it.each(['darwin', 'linux'])('opens the command palette on %s', platform => {
    const editor = focusSurface(platform, 'code')
    fireEvent.keyDown(editor, { key: 'k', metaKey: platform === 'darwin', ctrlKey: platform === 'linux' })
    expect(useUIStore.getState().showCommandPalette).toBe(true)
  })

  it.each(['darwin', 'linux'])('opens the outline on %s', platform => {
    const editor = focusSurface(platform, 'code')
    fireEvent.keyDown(editor, { key: 'o', shiftKey: true, metaKey: platform === 'darwin', ctrlKey: platform === 'linux' })
    expect(useAppStore.getState().workspaces[0].panels.code.outlineOpen).toBe(true)
  })

  it('creates a second agent panel on Linux', async () => {
    const editor = focusSurface('linux', 'code')
    fireEvent.keyDown(editor, { key: 'a', ctrlKey: true, shiftKey: true })
    await vi.waitFor(() => {
      const panels = useAppStore.getState().workspaces[0].panels
      expect(Object.values(panels).filter(panel => panel.type === 'cateAgent')).toHaveLength(2)
    })
  })
})
