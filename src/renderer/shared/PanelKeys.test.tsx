// Test Plan: map-panel §4.1.14
import { readFileSync } from 'node:fs'
import { expect, vi, test } from 'vitest'
import type { KeyboardEvent } from 'react'
import { SHORTCUT_DEFINITIONS, storedShortcut } from '../../shared/types'
import { panelKeyHandler } from './PanelKeys'
function handlers() { return { search: vi.fn(), escape: vi.fn(), home: vi.fn(), open: vi.fn(), move: vi.fn() } }
test('T-U-5B.1.66 handlers are attached to the panel container and never window', () => {
  const source = readFileSync('src/renderer/panels/KanbanPanel.tsx', 'utf8')
  expect(source).toContain('onKeyDown={event => panelKeyHandler(event')
  expect(source).not.toMatch(/window.addEventListener\(['"]keydown/)
})
test.each(['ArrowUp', 'Enter', '1', '2', '3', '0'])('T-U-5B.1.68 text surfaces retain %s', key => {
  const h = handlers(); const preventDefault = vi.fn()
  panelKeyHandler({ key, target: document.createElement('textarea'), preventDefault } as unknown as KeyboardEvent, h)
  expect(preventDefault).not.toHaveBeenCalled(); for (const callback of Object.values(h)) expect(callback).not.toHaveBeenCalled()
})
test('T-U-5B.1.70 phase keys remain absent from the global registry', () => {
  // §7.3 includes the map/release bindings even before those phases ship.
  const bindings = [
    ...['Escape', 'Esc', '↑', '↓', '←', '→', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', '0', '1', '2', '3'].map(key => storedShortcut(key)),
    ...(['command', 'control'] as const).flatMap(modifier => [
      ...['f', 'Enter', '['].map(key => storedShortcut(key, { [modifier]: true })),
      storedShortcut('Enter', { [modifier]: true, shift: true }),
    ]),
  ]
  for (const [action, { shortcut }] of Object.entries(SHORTCUT_DEFINITIONS)) {
    expect(bindings, action).not.toContainEqual({ ...shortcut, key: shortcut.key === 'F' ? 'f' : shortcut.key })
  }
})
