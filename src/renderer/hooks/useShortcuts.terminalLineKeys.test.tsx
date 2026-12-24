// Mac Command arrows — terminal line editing and canvas navigation
// Test Plan: hotkey-review §4.1
import { afterEach, assert, beforeEach, describe, expect, it, test, vi } from 'vitest'
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { storedShortcut } from '../../shared/types'
import { getActivePanelId, setActivePanel } from '../lib/activePanel'
import { registerNodeDockStore, unregisterNodeDockStore } from '../panels/nodeDockRegistry'
import { createDockStore } from '../stores/dockStore'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useShortcuts } from './useShortcuts'

const initialUI = useUIStore.getState()
const initialApp = useAppStore.getState()
const initialSettings = useSettingsStore.getState()
const initialUrl = location.href
let input: HTMLTextAreaElement
let canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>
let center: string
let targets: Record<string, string>

beforeEach(() => {
  history.replaceState(null, '', '?platform=darwin')
  vi.stubGlobal('electronAPI', {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
    uiBreakpoint: vi.fn<Window['electronAPI']['uiBreakpoint']>(),
  })
  const panel = { isDirty: false, owner: null, creatorActorId: 'human:test' }
  useAppStore.setState({
    selectedWorkspaceId: 'ws',
    workspaces: [{
      id: 'ws', name: 'Workspace', color: '', rootPath: '/tmp/line-keys',
      panels: {
        canvas: { ...panel, id: 'canvas', type: 'canvas', title: 'Canvas' },
        term: { ...panel, id: 'term', type: 'terminal', title: 'Terminal' },
      },
    }],
  })
  canvas = getOrCreateCanvasStoreForPanel('canvas')
  const add = (id: string, x: number, y: number) =>
    canvas.getState().addNode(id, id === 'term' ? 'terminal' : 'editor', { x, y }, { width: 300, height: 200 })
  targets = {
    ArrowUp: add('up', 400, 0), ArrowDown: add('down', 400, 600),
    ArrowLeft: add('left', 0, 300), ArrowRight: add('right', 800, 300),
  }
  center = add('term', 400, 300)
  canvas.getState().focusNode(center)
  setActivePanel('term')
})

function focusTerminal() {
  render(<textarea />)
  input = screen.getByRole('textbox')
  input.focus()
}

afterEach(() => {
  useUIStore.setState(initialUI, true)
  unregisterNodeDockStore('canvas', center)
  canvas.getState().cancelZoomAnimation()
  releaseCanvasStoreForPanel('canvas')
  setActivePanel(null)
  useAppStore.setState(initialApp, true)
  useSettingsStore.setState(initialSettings, true)
  history.replaceState(null, '', initialUrl)
})

function press(code: string, target: HTMLElement = input) {
  const event = new KeyboardEvent('keydown', { code, key: code, metaKey: true, bubbles: true, cancelable: true })
  fireEvent(target, event)
  return event
}

// Requirement: REQ-006: Command Left and Right in a Mac terminal shall reach the terminal with selection and focus unchanged.
test.each(['ArrowLeft', 'ArrowRight'])('T-I-27A.6.01 Command %s stays in the focused terminal', code => {
  focusTerminal()
  renderHook(() => useShortcuts(canvas))
  const received = vi.fn<(event: KeyboardEvent) => void>()
  input.addEventListener('keydown', received, { once: true })
  const event = press(code)
  expect(event.defaultPrevented).toBe(false)
  expect(received).toHaveBeenCalledExactlyOnceWith(event)
  expect(canvas.getState().selection).toStrictEqual([center])
  expect(getActivePanelId()).toBe('term')
  expect(input).toHaveFocus()
})

// Requirement: REQ-006: Command Up and Down shall move the selection out of the focused terminal.
test.each(['ArrowUp', 'ArrowDown'])('T-I-27A.6.02 Command %s selects the vertical neighbour', code => {
  focusTerminal()
  renderHook(() => useShortcuts(canvas))
  press(code)
  expect(canvas.getState().selection).toStrictEqual([targets[code]])
})

// Requirement: REQ-006: Command Left and Right on the canvas shall select the adjacent window.
test.each(['ArrowLeft', 'ArrowRight'])('T-I-27A.6.03 Command %s moves horizontally on the canvas', code => {
  focusTerminal()
  input.blur()
  setActivePanel('canvas')
  canvas.getState().selectNodes([center], false)
  renderHook(() => useShortcuts(canvas))
  press(code, document.body)
  expect(canvas.getState().selection).toStrictEqual([targets[code]])
})

// Requirement: REQ-006: A different command assigned to Command Left shall leave the key to the terminal.
test('T-I-27A.6.04 rebinding Command Left to the command palette preserves line editing', () => {
  focusTerminal()
  useSettingsStore.setState({ customShortcuts: {
    navigateLeft: storedShortcut('j', { command: true }),
    commandPalette: storedShortcut('←', { command: true }),
  } })
  renderHook(() => useShortcuts(canvas))
  expect(press('ArrowLeft').defaultPrevented).toBe(false)
  expect(canvas.getState().selection).toStrictEqual([center])
  expect(input).toHaveFocus()
})

function control(key: string, modifiers: KeyboardEventInit = {}, target: HTMLElement = input) {
  const event = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...modifiers })
  fireEvent(target, event)
  return event.defaultPrevented
}

describe('Linux terminal routing', () => {
  beforeEach(() => {
    history.replaceState(null, '', '?platform=linux')
  })

  // Requirement: REQ-005 AC1. Every plain control letter shall reach the shell.
  it.each(Array.from('abcdefghijklmnopqrstuvwxyz'))('T-I-27A.5.01 Ctrl+%s stays with the terminal', key => {
    focusTerminal()
    renderHook(() => useShortcuts(canvas))
    expect(control(key)).toBe(false)
    expect(input).toHaveFocus()
  })

  // Requirement: REQ-005 AC1. A custom control letter shall also reach the shell.
  it('T-I-27A.5.02 Ctrl+J stays with the shell after a palette rebinding', () => {
    focusTerminal()
    renderHook(() => useShortcuts(canvas))
    useSettingsStore.setState({ customShortcuts: { commandPalette: storedShortcut('j', { control: true }) } })
    expect(control('j')).toBe(false)
    expect(input).toHaveFocus()
  })

  // Requirement: REQ-005 AC2. Control arrows shall leave the terminal selected.
  it.each(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])('T-I-27A.5.03 Ctrl+%s reaches the shell', key => {
    focusTerminal()
    renderHook(() => useShortcuts(canvas))
    expect(control(key)).toBe(false)
    expect(canvas.getState().selection).toStrictEqual([center])
  })

  // Requirement: REQ-005 AC8. The terminal shall keep set-mark and undo while zoom reset and zoom in remain available.
  it('T-I-27A.5.08 reserves Ctrl+Space and Ctrl+minus for the shell', async () => {
    focusTerminal()
    renderHook(() => useShortcuts(canvas))
    canvas.setState({ zoomLevel: 0.6 })
    const { zoomLevel } = canvas.getState()
    const { activeTool } = useUIStore.getState()
    expect(control(' ', { code: 'Space' })).toBe(false)
    expect(control('-')).toBe(false)
    expect(canvas.getState().zoomLevel).toBe(zoomLevel)
    expect(useUIStore.getState().activeTool).toBe(activeTool)
    expect(control('0')).toBe(true)
    await vi.waitFor(() => expect(canvas.getState().zoomLevel).toBeCloseTo(1, 4))
    expect(control('=')).toBe(true)
    await vi.waitFor(() => expect(canvas.getState().zoomLevel).toBeCloseTo(1.1, 4))
  })
})

// Requirement: REQ-005 AC3. The application shall retain modified chords and navigation keys in the Linux terminal.
test.each([
  ['h', { shiftKey: true }], ['j', { altKey: true }], ['Tab', {}], ['Tab', { shiftKey: true }],
  ['PageDown', {}], ['PageUp', {}], ['1', {}], ['2', {}], ['3', {}], ['4', {}], ['Escape', {}],
] as const)('T-I-27A.5.04 Ctrl+%s with %j reaches the application', (key, modifiers) => {
  focusTerminal()
  history.replaceState(null, '', '?platform=linux')
  useSettingsStore.setState({ customShortcuts: { commandPalette: storedShortcut('j', { control: true, option: true }) } })
  renderHook(() => useShortcuts(canvas))
  expect(control(key, modifiers)).toBe(true)
})

// Requirement: REQ-005 AC1. The active terminal tab shall keep Ctrl+K.
test('T-I-27A.5.05 a terminal in a tab stack receives Ctrl+K', () => {
  focusTerminal()
  history.replaceState(null, '', '?platform=linux')
  setActivePanel('canvas')
  const dock = createDockStore()
  dock.getState().dockPanel('left', 'center')
  dock.getState().dockPanel('term', 'center')
  registerNodeDockStore('canvas', center, dock)
  renderHook(() => useShortcuts(canvas))
  expect(control('k')).toBe(false)
  expect(useUIStore.getState().showCommandPalette).toBe(false)
  const stack = dock.getState().zones.center.layout
  assert(stack?.type === 'tabs')
  dock.getState().setActiveTab(stack.id, 0)
  expect(control('k')).toBe(true)
  expect(useUIStore.getState().showCommandPalette).toBe(true)
})

// Requirement: REQ-005 AC7. Leaving a Linux terminal shall restore Ctrl+W and Ctrl+T.
test('T-I-27A.5.06 releasing to the canvas restores close and new terminal', async () => {
  focusTerminal()
  history.replaceState(null, '', '?platform=linux')
  renderHook(() => useShortcuts(canvas))
  expect(control('Escape')).toBe(true)
  expect(input).not.toHaveFocus()
  expect(control('w', {}, document.body)).toBe(true)
  await vi.waitFor(() => expect(useAppStore.getState().getWorkspace('ws')?.panels.term).toBeUndefined())
  expect(control('t', {}, document.body)).toBe(true)
  await vi.waitFor(() => expect(Object.values(useAppStore.getState().getWorkspace('ws')!.panels).map(p => p.type)).toContain('terminal'))
})

// Requirement: REQ-005 AC1. Mac Command W shall still close a focused terminal.
test('T-I-27A.5.07 Command W closes the Mac terminal', async () => {
  focusTerminal()
  renderHook(() => useShortcuts(canvas))
  expect(press('w').defaultPrevented).toBe(true)
  await vi.waitFor(() => expect(useAppStore.getState().getWorkspace('ws')?.panels.term).toBeUndefined())
})
