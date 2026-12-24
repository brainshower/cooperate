import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { DockLayoutNode } from '../../../shared/types'
import { ownsCanvasNodeFocus, useActivePanelStore } from '../activePanel'
import { mayAutofocusPanel, scheduleEditorFocus, suspendPanelAutofocus } from './editorFocus'

let frames: Map<number, FrameRequestCallback>
let next: number
beforeEach(() => {
  frames = new Map(); next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++next, callback); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
})
afterEach(() => vi.unstubAllGlobals())
function frame() {
  const callbacks = [...frames.values()]; frames.clear()
  for (const callback of callbacks) callback(0)
}

test('cancels pending editor focus when Search is focused before Monaco is ready', () => {
  let focusEpoch = 1
  const store = { getState: () => ({ focusEpoch }) }
  const editor = { focus: vi.fn() }
  let ready: typeof editor | null = null
  scheduleEditorFocus(store, () => ready)
  frame()
  suspendPanelAutofocus([store])
  ready = editor
  frame()
  expect(editor.focus).not.toHaveBeenCalled()
  expect(mayAutofocusPanel(store)).toBe(false)
  focusEpoch++
  scheduleEditorFocus(store, () => ready)
  frame()
  expect(editor.focus).toHaveBeenCalledExactlyOnceWith()
})

test('also cancels when the editor component mounts after Search has taken focus', () => {
  const store = { getState: () => ({ focusEpoch: 1 }) }
  const editor = { focus: vi.fn() }
  suspendPanelAutofocus([store])
  scheduleEditorFocus(store, () => editor)
  frame()
  expect(editor.focus).not.toHaveBeenCalled()
})

test('focuses a ready editor and cancels scheduled work when unmounted', () => {
  const store = { getState: () => ({ focusEpoch: 1 }) }
  const editor = { focus: vi.fn() }
  scheduleEditorFocus(store, () => editor)
  frame()
  expect(editor.focus).toHaveBeenCalledExactlyOnceWith()
  const stop = scheduleEditorFocus(store, () => editor)
  stop(); frame()
  expect(editor.focus).toHaveBeenCalledExactlyOnceWith()
})

test('leaves keyboard focus with the preferred browser pane when restoring a split', () => {
  const layout: DockLayoutNode = { type: 'split', id: 'split', direction: 'horizontal', ratios: [0.5, 0.5], children: [
    { type: 'tabs', id: 'left', panelIds: ['editor'], activeIndex: 0 },
    { type: 'tabs', id: 'right', panelIds: ['browser'], activeIndex: 0 },
  ] }
  const store = useActivePanelStore.getState()
  const editor = { focus: vi.fn() }
  try {
    store.setActivePanel('editor')
    scheduleEditorFocus(null, () => editor, () => ownsCanvasNodeFocus('editor', layout))
    store.setActivePanel('browser')
    frame()
    expect(editor.focus).not.toHaveBeenCalled()
    store.setActivePanel('editor')
    scheduleEditorFocus(null, () => editor, () => ownsCanvasNodeFocus('editor', layout))
    frame()
    expect(editor.focus).toHaveBeenCalledExactlyOnceWith()
  } finally {
    store.setActivePanel(null)
  }
})
