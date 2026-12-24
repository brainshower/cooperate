// @vitest-environment jsdom
// The command palette's selected row: its small secondary text (shortcut keys,
// a command's note, a workspace's folder, "Configuration" and "Current", a
// panel's kind, a file's folder) reads at least 4.5 : 1 on the row's selection
// tint in cooperate-light and cooperate-dark; unselected rows keep the muted
// colour tuned for the card (Always-On Server Design Gaps DGAP-040).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false },
}))

import { CommandPalette, PALETTE_SELECTED_ROW_CLASS } from './CommandPalette'
import { CARD_SURFACE } from './Modal'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { recordRecentFile } from '../lib/fs/recentFiles'
import { COOPERATE_THEMES, textToken, tokenContrast, type Backdrop } from '../../test/themeContrast'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  useAppStore.setState({
    workspaces: [
      { id: 'ws-A', name: 'Proj', color: '', rootPath: '/tmp/p', panels: { canvas: { id: 'canvas', type: 'canvas', title: 'Canvas' } } },
      { id: 'ws-B', name: 'Other', color: '', rootPath: '/tmp/other', panels: {} },
    ] as never,
    selectedWorkspaceId: 'ws-A',
  })
  useWindowPanelStore.setState({
    panels: [{ panelId: 'term-1', type: 'terminal', title: 'Build Term', workspaceId: 'ws-A', ownerWindowId: 7, ownerWindowType: 'dock' }],
  })
  recordRecentFile('ws-A', '/tmp/p/docs/notes.md')
  useUIStore.getState().setShowCommandPalette(true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => {
    root.render(<WindowTypeContext.Provider value="main"><CommandPalette /></WindowTypeContext.Provider>)
  })
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  useUIStore.getState().setShowCommandPalette(false)
  useWindowPanelStore.setState({ panels: [] })
  localStorage.clear()
})

/** The selection tint as drawn: `--agent-rgb` at the class's alpha over the palette card. */
function selectionBackdrop(): Backdrop {
  const alpha = /bg-\[rgb\(var\(--agent-rgb\)\)\]\/(\d+)/.exec(PALETTE_SELECTED_ROW_CLASS)
  expect(alpha, PALETTE_SELECTED_ROW_CLASS).not.toBeNull()
  expect(CARD_SURFACE.split(/\s+/)).toContain('bg-surface-1')
  return { tint: 'agent-rgb', alpha: Number(alpha![1]) / 100, over: 'surface-1' }
}

/** Every palette row (the selectable lines), in order. */
const rows = (): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>('div.cursor-pointer.rounded-md'))
const isSelected = (row: HTMLElement) => PALETTE_SELECTED_ROW_CLASS.split(' ').every((c) => row.classList.contains(c))
/** A row's small secondary text: every 11 px element in it. */
const smallText = (row: HTMLElement) => Array.from(row.querySelectorAll<HTMLElement>('.text-\\[11px\\]'))

function select(row: HTMLElement): void {
  act(() => { row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  expect(isSelected(row), row.textContent ?? '').toBe(true)
}

it('T-I-23.2.52 the selected row\'s small text reads at least 4.5 : 1 on the selection tint in both themes; unselected rows stay muted', () => {
  const backdrop = selectionBackdrop()
  const checked = new Set<string>()
  const all = rows()
  for (const row of all) {
    select(row)
    for (const el of smallText(row)) {
      const tone = textToken(el)
      for (const theme of COOPERATE_THEMES) {
        expect(tokenContrast(theme, tone, backdrop), `${theme}: "${el.textContent}" (${tone}) in "${row.textContent}"`).toBeGreaterThanOrEqual(4.5)
      }
      checked.add(el.hasAttribute('data-palette-keys') ? 'keys' : el.tagName === 'BUTTON' ? 'configuration' : el.textContent ?? '')
    }
    // Every other row is unselected and keeps the card's muted colour.
    const other = all.find((candidate) => candidate !== row && smallText(candidate).length > 0)!
    expect(isSelected(other)).toBe(false)
    for (const el of smallText(other)) expect(textToken(el), el.textContent ?? '').toBe('text-muted')
  }
  // The kinds of small text the palette draws were all reached.
  for (const kind of ['keys', 'configuration', '/tmp/p', 'Current', '/tmp/other', 'Other window', 'docs/notes.md']) {
    expect([...checked].some((seen) => seen === kind || seen.includes(kind)), `${kind} in [${[...checked].join(' | ')}]`).toBe(true)
  }
})

it('T-I-23.2.52 the search row\'s keys read at least 4.5 : 1 when it is selected', () => {
  const input = document.body.querySelector<HTMLInputElement>('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'zzz-no-match')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const searchRow = document.body.querySelector<HTMLElement>('[data-palette-search] div.cursor-pointer')!
  expect(isSelected(searchRow)).toBe(true)
  const keys = searchRow.querySelector<HTMLElement>('[data-palette-keys]')!
  for (const theme of COOPERATE_THEMES) {
    expect(tokenContrast(theme, textToken(keys), selectionBackdrop()), theme).toBeGreaterThanOrEqual(4.5)
  }
})
