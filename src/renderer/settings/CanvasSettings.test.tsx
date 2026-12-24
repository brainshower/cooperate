// @vitest-environment jsdom
// REQ-033 T-U-096: the auto-disabled terrace shows the toggle off with one reason line; a user-disabled one shows no reason.
// Test Plan: ui-performance §4.7.5
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ policy: { enabled: false, autoDisabled: true }, choose: vi.fn(), mac: true, setting: vi.fn(),
  customShortcuts: undefined as unknown }))
vi.mock(import('../canvas/worktree/territoryPolicy'), () => ({ useTerritoryPolicy: () => h.policy, chooseTerritory: h.choose }))
vi.mock('../stores/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({
    zoomSpeed: 1, autoFocusLargestVisibleNode: false, snapToGrid: false, placementPicker: true, showWorktreeTerritory: true,
    setSetting: h.setting,
    customShortcuts: h.customShortcuts,
  }), { getState: () => ({}) }),
}))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock(import('../lib/fs/fileRouting'), () => ({ openFileAsPanel: vi.fn() }))
vi.mock(import('../lib/platform'),()=>({get IS_MAC(){return h.mac}}))
vi.mock(import('../../shared/shortcutPlatform'), async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/shortcutPlatform')>()),
  detectShortcutPlatform: () => (h.mac ? 'darwin' : 'win32'),
}))
import { CanvasSettings } from './CanvasSettings'
import { globalCanvas } from './registry/global-canvas'
import { AdvancedSettings } from './AdvancedSettings'

let container: HTMLDivElement, root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })
const row = () => [...container.querySelectorAll('[data-srow]')].find((el) => el.textContent?.includes('Worktree territories'))!
const toggle = () => row().querySelector('button')!

test('T-U-096 auto-disabled → toggle off with the reason line; toggling writes an explicit choice', () => {
  h.policy = { enabled: false, autoDisabled: true }
  act(() => root.render(<AdvancedSettings />))
  expect(toggle().className).not.toContain('bg-focus-blue')
  const reason = row().querySelector('[data-territory-auto-disabled]')!
  expect(reason).not.toBeNull()
  expect(reason.textContent).toMatch(/hardware acceleration|WebGL2/)
  expect(reason.className).toBe('text-xs text-muted') // the row's existing secondary-text style
  act(() => { toggle().click() })
  expect(h.choose).toHaveBeenCalledWith(true)
})

test('T-U-096 user-disabled → toggle off and no reason line; enabled → on and no reason line', () => {
  h.policy = { enabled: false, autoDisabled: false }
  act(() => root.render(<AdvancedSettings />))
  expect(toggle().className).not.toContain('bg-focus-blue')
  expect(row().querySelector('[data-territory-auto-disabled]')).toBeNull()
  h.policy = { enabled: true, autoDisabled: false }
  act(() => root.render(<AdvancedSettings key="again" />))
  expect(toggle().className).toContain('bg-focus-blue')
  expect(row().querySelector('[data-territory-auto-disabled]')).toBeNull()
})

test.each([true,false])('phase17 T-I-040 uses the Canvas outline order and platform bypass key, mac=%s',mac=>{
 h.mac=mac;h.setting.mockClear()
 act(()=>root.render(<CanvasSettings/>))
 const rows=[...container.querySelectorAll<HTMLElement>('[data-srow]')]
 const anchors=rows.map(row=>row.dataset.anchor)
 expect(anchors).toEqual(['zoom-speed','snap-to-grid','auto-focus-largest-visible-panel','recommend-where-new-panels-go'])
 expect(globalCanvas.map(entry=>entry.anchor)).toEqual(anchors)
 expect(rows[3].textContent).toContain('Suggest where new panels go')
 expect(rows[0].textContent).toContain('How quickly scrolling zooms the canvas.')
 expect(rows[1].textContent).toContain(
  `Hold ${mac ? '⌥ Option' : 'Alt'} to bypass.`
 )
 expect(rows[1].textContent).not.toContain(mac ? 'Alt' : 'Option')
 expect(rows[3].textContent).toContain(
  `On ${mac ? '⌘T' : 'Ctrl+T'} or a toolbar click, show numbered spots to pick from.`
 )
 expect(rows[3].textContent).not.toContain('Cmd+T')
 expect(container.textContent).not.toContain('Canvas background')
 expect(container.textContent).not.toContain('Worktree territories')
 act(()=>rows[1].querySelector<HTMLButtonElement>('[role="switch"]')!.click())
 expect(h.setting).toHaveBeenCalledWith('snapToGrid',true)
})

test('phase17 T-I-040 names a rebound new-panel shortcut and drops it when unbound', () => {
 h.mac = false
 h.customShortcuts = { newTerminal: { key: 'n', command: true, shift: true, option: false, control: false } }
 act(()=>root.render(<CanvasSettings/>))
 const placement = () => container.querySelector<HTMLElement>('[data-anchor="recommend-where-new-panels-go"]')!
 expect(placement().textContent).toContain('On Ctrl+Shift+N or a toolbar click')
 h.customShortcuts = { newTerminal: { key: '', command: false, shift: false, option: false, control: false } }
 act(()=>root.render(<CanvasSettings key="unbound"/>))
 expect(placement().textContent).toContain('On a toolbar click, show numbered spots to pick from.')
 expect(placement().textContent).not.toContain('On  or')
 h.customShortcuts = undefined
})
