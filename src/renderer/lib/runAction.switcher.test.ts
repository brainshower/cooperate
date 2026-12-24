// @vitest-environment jsdom
// Phase 13 REQ-018 / REQ-020 — focusNext / focusPrevious through runAction.
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { WelcomeDialog } from '../dialogs/WelcomeDialog'
import { UpdateReadyDialog } from '../dialogs/UpdateReadyDialog'
import { PostUpdateFeedbackDialog } from '../dialogs/PostUpdateFeedbackDialog'
import { useSettingsStore } from '../stores/settingsStore'
import { TELEMETRY_NOTICE_VERSION } from '../../shared/types'

vi.mock('./terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import type { PanelState } from '../../shared/types'
import { runAction } from './runAction'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { getActivePanelId, setActivePanel } from './activePanel'
import { resetSwitcherForTest, useSwitcherStore } from '../canvas/switcher/switcherStore'

const WS = 'ws'
const CANVAS = 'canvas-1'
const panel = (id: string, type: PanelState['type']): PanelState => ({ id, type, title: id, isDirty: false }) as PanelState
let canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState({
    selectedWorkspaceId: WS,
    workspaces: [{ id: WS, rootPath: '/tmp/project', name: 'Project', panels: { [CANVAS]: panel(CANVAS, 'canvas'), a: panel('a', 'editor'), b: panel('b', 'terminal'), c: panel('c', 'editor') } } as never],
  } as never)
  canvas = getOrCreateCanvasStoreForPanel(CANVAS)
  canvas.setState({ containerSize: { width: 1200, height: 760 } })
  for (const id of ['a', 'b', 'c']) canvas.getState().addNode(id, id === 'b' ? 'terminal' : 'editor', { x: 0, y: 0 }, { width: 100, height: 100 })
  canvas.setState({ mru: ['p:c', 'p:b', 'p:a'] })
  setActivePanel('c')
})

afterEach(() => {
  resetSwitcherForTest()
  setActivePanel(null)
  useUIStore.getState().setShowCommandPalette(false)
  releaseCanvasStoreForPanel(CANVAS)
  vi.useRealTimers()
})

describe('runAction focusNext / focusPrevious', () => {
  it('T-U-067 from the keyboard they open the switcher, and nextNode / previousNode are not called', async () => {
    const nextNode = vi.spyOn(canvas.getState(), 'nextNode')
    const previousNode = vi.spyOn(canvas.getState(), 'previousNode')
    await runAction('focusNext')
    const state = useSwitcherStore.getState()
    expect(state.open).toBe(true)
    expect(state.items.map((item) => item.key)).toEqual(['p:c', 'p:b', 'p:a'])
    expect(state.highlight).toBe(1)
    expect(state.overlayShown).toBe(false)
    expect(getActivePanelId()).toBe('c')
    resetSwitcherForTest()
    await runAction('focusPrevious', undefined, { fromGuest: true })
    expect(useSwitcherStore.getState().open).toBe(true)
    expect(useSwitcherStore.getState().highlight).toBe(2)
    expect(nextNode).not.toHaveBeenCalled()
    expect(previousNode).not.toHaveBeenCalled()
  })

  it('T-U-074 a menu or palette origin commits immediately to the first-highlight item without opening', async () => {
    await runAction('focusNext', undefined, { source: 'menu' })
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(getActivePanelId()).toBe('b')
    expect(canvas.getState().mru).toEqual(['p:b', 'p:c', 'p:a'])
    vi.advanceTimersByTime(300)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    await runAction('focusPrevious', undefined, { source: 'palette' })
    expect(useSwitcherStore.getState().open).toBe(false)
    // Backwards from b: the last visited item is a.
    expect(getActivePanelId()).toBe('a')
  })

  it('T-U-081 with the command palette open, keyboard focusNext does not open the switcher and changes nothing; closed, it opens', async () => {
    useUIStore.getState().setShowCommandPalette(true)
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(getActivePanelId()).toBe('c')
    expect(canvas.getState().mru).toEqual(['p:c', 'p:b', 'p:a'])
    useUIStore.getState().setShowCommandPalette(false)
    // A modal dialog in the DOM also owns the keyboard.
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.getClientRects = () => [{ width: 100, height: 100 }] as unknown as DOMRectList
    document.body.appendChild(dialog)
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(false)
    dialog.remove()
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(true)
  })
})

test.each([false, true])('T-U-081 a non-modal dialog does not block (visible=%s)', async (visible) => {
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.getClientRects = () => (visible ? [{ width: 100, height: 100 }] : []) as unknown as DOMRectList
  document.body.append(dialog)
  try {
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(true)
  } finally { dialog.remove() }
})
test('T-U-081 a hidden modal does not block; a visible alertdialog does', async () => {
  const dialog = document.createElement('div')
  dialog.setAttribute('aria-modal', 'true')
  document.body.append(dialog)
  try {
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(true)
    resetSwitcherForTest()
    dialog.setAttribute('role', 'alertdialog')
    dialog.removeAttribute('aria-modal')
    dialog.getClientRects = () => [{ width: 100, height: 100 }] as unknown as DOMRectList
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(false)
  } finally { dialog.remove() }
})

test.each([
  ['Welcome', WelcomeDialog],
  ['Update Ready', UpdateReadyDialog],
  ['Post-Update Feedback', PostUpdateFeedbackDialog],
] as const)('T-U-081 %s blocks the switcher while mounted', async (_name, Dialog) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const settings = useSettingsStore.getState()
  const api = window.electronAPI
  window.electronAPI = {
    ...api,
    onUpdateStatus: () => () => {},
    getUpdateStatus: async () => ({ state: 'downloaded', version: '1.3.0' }),
    onFeedbackPrompt: () => () => {},
    getPendingFeedback: async () => ({ fromVersion: '1.2.0', toVersion: '1.3.0' }),
  } as typeof api
  useSettingsStore.setState({ _loaded: true, telemetryNoticeAcknowledgedVersion: Dialog === WelcomeDialog ? 0 : TELEMETRY_NOTICE_VERSION })
  // jsdom has no layout or canvas rendering; keep the actual dialogs and guard.
  const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{ width: 100, height: 100 }] as unknown as DOMRectList)
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(createElement(Dialog)) })
    expect(host.textContent).not.toBe('')
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(getActivePanelId()).toBe('c')
    expect(canvas.getState().mru).toEqual(['p:c', 'p:b', 'p:a'])
    expect(host.querySelector('[role="dialog"][aria-modal="true"][aria-label]')).not.toBeNull()
    await act(async () => { root.render(null) })
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(true)
  } finally {
    act(() => root.unmount())
    host.remove()
    rects.mockRestore()
    context.mockRestore()
    useSettingsStore.setState(settings)
    window.electronAPI = api
    vi.unstubAllGlobals()
  }
})

test('T-U-016 the palette action toggles the mode on and off; a click in between leaves it on (D-4)', async () => {
  const { useShowRelatedStore, discardRelatedForCanvas } = await import('../stores/showRelatedStore')
  canvas.setState({ selection: [] })
  try {
    await runAction('showRelated', undefined, { source: 'palette' })
    expect(useShowRelatedStore.getState().view?.closing).toBe(false)
    for (const type of ['pointerdown', 'pointerup']) {
      const event = new Event(type)
      Object.assign(event, { clientX: 10, clientY: 10, pointerId: 1, button: 0 })
      window.dispatchEvent(event)
    }
    expect(useShowRelatedStore.getState().view?.closing).toBe(false)
    await runAction('showRelated', undefined, { source: 'palette' })
    expect(useShowRelatedStore.getState().view?.closing).toBe(true)
  } finally { discardRelatedForCanvas(CANVAS) }
})
