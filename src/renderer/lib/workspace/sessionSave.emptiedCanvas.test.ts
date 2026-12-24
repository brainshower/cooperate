// @vitest-environment jsdom
// Whether a workspace's canvases are empty because the user emptied them (issue #220).
import { beforeEach, expect, vi, test } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import { noteCanvasWindows } from './sessionSave'
import { lastCanvasWindows, layoutRestores } from './deferredRestore'
import { useAppStore } from '../../stores/appStore'
import type { PanelState } from '../../../shared/types'

const panels = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, { id } as PanelState]))
const docked = (...ids: string[]) => new Set(ids)
const note = (id: string, onCanvases: string[], elsewhere: Set<string>, open: Record<string, PanelState>, root = '/root') => noteCanvasWindows(id, root, onCanvases, elsewhere, open)
let ws = '', seq = 0
beforeEach(() => { ws = `ws-${seq++}`; layoutRestores.running = 0 })

test('closing or moving every window empties the canvases, until one has a window again', () => {
  expect(note(ws, ['a', 'b'], docked(), panels('a', 'b'))).toBe(false)
  expect(note(ws, [], docked('a'), panels('a'))).toBe(true)
  expect(note(ws, [], docked(), panels())).toBe(true)
  expect(note(ws, ['c'], docked(), panels('c'))).toBe(false)
  expect(note(ws, [], docked(), panels())).toBe(true)
})

test('a window that is open but not placed yet means the canvases are still being filled', () => {
  note(ws, ['a', 'b'], docked(), panels('a', 'b'))
  expect(note(ws, [], docked('a'), panels('a', 'b'))).toBe(false)
})

test('canvases never seen with windows, another workspace\'s, and any layout while one is being restored are not emptied', () => {
  expect(note(ws, [], docked(), panels())).toBe(false)
  note(ws, ['a'], docked(), panels('a'))
  expect(note(`${ws}-other`, [], docked(), panels())).toBe(false)
  layoutRestores.running = 1
  expect(note(ws, [], docked(), panels())).toBe(false)
  layoutRestores.running = 0
  expect(note(ws, [], docked(), panels())).toBe(true)
})

test('a workspace pointed at another folder, or closed and opened again, starts over', () => {
  note(ws, ['a'], docked(), panels('a'))
  expect(note(ws, [], docked(), panels(), '/another')).toBe(false)
  expect(note(ws, [], docked(), panels())).toBe(true)
  const id = useAppStore.getState().addWorkspace('W')
  note(id, ['a'], docked(), panels('a'))
  useAppStore.getState().removeWorkspace(id)
  expect(lastCanvasWindows.has(id)).toBe(false)
  expect(note(id, [], docked(), panels())).toBe(false)
})
