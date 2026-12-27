// Keyboard handoff — switching windows or tabs by keyboard lets go of the text field left behind
// @vitest-environment jsdom
// NO-TRACE: Regression: after Ctrl+Tab, typing went on into the document switched away from.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { commitToItem, type CommitEnv } from '../../canvas/switcher/commit'
import type { SwitcherItem } from '../canvas/switcherItems'
import { cycleActiveTab } from '../canvas/tabCycling'
import { setActivePanel } from '../activePanel'
import { mayAutofocusPanel } from './editorFocus'

const stack = vi.hoisted(() => ({ panelIds: ['first', 'second'] }))
vi.mock(import('../workspace/panelStack'), async importOriginal => ({
  ...await importOriginal(),
  panelStack: () => ({ stack: { type: 'tabs', id: 'stack', panelIds: stack.panelIds, activeIndex: 0 }, select: () => true }) as never,
}))

let draft: HTMLTextAreaElement
beforeEach(() => {
  draft = document.createElement('textarea')
  document.body.append(draft)
  draft.focus()
  setActivePanel('first')
})
afterEach(() => {
  draft.remove()
  stack.panelIds = ['first', 'second']
})

test('committing a window in the switcher lets the chosen window take the keyboard', () => {
  const canvas = { focusNode: vi.fn(), touchItem: vi.fn(), zoomToSelection: vi.fn(), setNodeDockLayout: vi.fn() }
  const env = { canvas, dockStoreFor: () => undefined, setActivePanel: vi.fn() } as unknown as CommitEnv
  expect(mayAutofocusPanel(null)).toBe(false)
  commitToItem({ nodeId: 'node', panelId: 'second', key: 'p:second', stackId: 'stack', indexInStack: 1 } as SwitcherItem, env)
  expect(document.activeElement).not.toBe(draft)
  expect(mayAutofocusPanel(null)).toBe(true)
})

test('moving to the next tab lets that tab take the keyboard', () => {
  expect(cycleActiveTab('next')).toBe('dockTab')
  expect(document.activeElement).not.toBe(draft)
})

test('with no other tab to move to, the draft keeps the keyboard', () => {
  stack.panelIds = ['first']
  expect(cycleActiveTab('next')).toBe('none')
  expect(document.activeElement).toBe(draft)
})
