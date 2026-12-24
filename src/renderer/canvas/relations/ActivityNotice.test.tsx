// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
import { ActivityNotice } from './ActivityNotice'
import { announceActivity, NOTICE_FADE_MS, NOTICE_MS, useShowRelatedStore } from '../../stores/showRelatedStore'
import { runAction } from '../../lib/runAction'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { setActivePanel } from '../../lib/activePanel'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
const panel = (id: string, type: string) => ({ id, type, title: id, isDirty: false })
beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'ws', rootPath: '/repo', panels: { one: panel('one', 'canvas'), two: panel('two', 'canvas') } }] } as never)
  getOrCreateCanvasStoreForPanel('one'); getOrCreateCanvasStoreForPanel('two')
  setActivePanel('one')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(<><div data-canvas="one"><ActivityNotice canvasPanelId="one" /></div><div data-canvas="two"><ActivityNotice canvasPanelId="two" /></div></>))
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  useShowRelatedStore.getState().close(); vi.advanceTimersByTime(2000)
  useShowRelatedStore.setState({ view: null, notice: null })
  setActivePanel(null)
  releaseCanvasStoreForPanel('one'); releaseCanvasStoreForPanel('two')
  vi.useRealTimers()
})
const notice = (canvas = 'one') => host.querySelector<HTMLElement>(`[data-canvas="${canvas}"] [role="status"]`)

test('A-U-33 the hotkey action shows "Agent activity on", then "Agent activity off"; it is a status; gone after 1.5 s and the fade', async () => {
  await act(() => runAction('showRelated'))
  expect(useShowRelatedStore.getState().view?.canvasPanelId).toBe('one')
  expect(notice()!.textContent).toBe('Agent activity on')
  expect(notice()!.dataset.activityNotice).toBe('on')
  act(() => vi.advanceTimersByTime(NOTICE_MS - 1))
  expect(notice()!.style.opacity).toBe('1')
  act(() => vi.advanceTimersByTime(1))
  expect(notice()!.style.opacity).toBe('0')
  act(() => vi.advanceTimersByTime(NOTICE_FADE_MS))
  expect(notice()).toBeNull()
  await act(() => runAction('showRelated'))
  expect(notice()!.textContent).toBe('Agent activity off')
  expect(notice()!.dataset.activityNotice).toBe('off')
})
test('A-U-34 a second change within 1.5 s replaces the text and restarts the time; another canvas\'s message does not show here; with no canvas nothing shows', async () => {
  await act(() => runAction('showRelated'))
  act(() => vi.advanceTimersByTime(1000))
  await act(() => runAction('showRelated'))
  expect(notice()!.textContent).toBe('Agent activity off')
  act(() => vi.advanceTimersByTime(1000))
  expect(notice()!.style.opacity).toBe('1')
  act(() => vi.advanceTimersByTime(NOTICE_MS + NOTICE_FADE_MS))
  expect(notice()).toBeNull()
  act(() => announceActivity('two'))
  expect(notice('two')!.textContent).toBe('Agent activity off')
  expect(notice('one')).toBeNull()
  act(() => vi.advanceTimersByTime(2000))
  useAppStore.setState({ selectedWorkspaceId: null } as never)
  setActivePanel(null)
  await act(() => runAction('showRelated'))
  expect(useShowRelatedStore.getState().notice).toBeNull()
  expect(host.querySelector('[role="status"]')).toBeNull()
})
