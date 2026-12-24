// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { SettingsSearchContext } from './SettingsSearchContext'
import { SizeAndTextSettings } from './SizeAndTextSettings'
import { useSettingsStore } from '../stores/settingsStore'
const platform = vi.hoisted(() => ({ mac: true }))
vi.mock(import('../lib/platform'), () => ({ get IS_MAC() { return platform.mac } }))
const initial = useSettingsStore.getState()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let host: HTMLDivElement, root: Root
beforeEach(async () => {
  platform.mac = true
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ font: '', measureText: () => ({ width: 40 }) } as never)
  Object.assign(window, { electronAPI: { installedFonts: vi.fn(async () => ['Menlo']), settingsSet: vi.fn(async () => {}) } })
  useSettingsStore.setState({ uiScale: 1, editorFontFamily: '', terminalFontFamily: '' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(<SizeAndTextSettings />))
})
afterEach(() => { act(() => root.unmount()); host.remove(); useSettingsStore.setState(initial); vi.restoreAllMocks() })
test('phase17 T-I-159 previews a slider drag without saving, commits on release, and steps immediately', () => {
  const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '1.4')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(host.textContent).toContain('140%')
  expect(useSettingsStore.getState().uiScale).toBe(1)
  expect(window.electronAPI.settingsSet).not.toHaveBeenCalled()
  act(() => slider.dispatchEvent(new Event('pointerup', { bubbles: true })))
  expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('uiScale', 1.4)
  const plus = host.querySelector<HTMLButtonElement>('button[aria-label="Bigger Interface"]')!
  act(() => plus.click())
  expect(useSettingsStore.getState().uiScale).toBe(1.5)
  expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith('uiScale', 1.5)
  const minus = host.querySelector<HTMLButtonElement>('button[aria-label="Smaller Interface"]')!
  act(() => minus.click())
  expect(useSettingsStore.getState().uiScale).toBe(1.4)
  expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith('uiScale', 1.4)
})
test('phase17 T-I-159 renders all six size rows in order with percentage and pixel units', () => {
  expect([...host.querySelectorAll('.settings-row')].map(row => row.getAttribute('data-anchor'))).toStrictEqual(['interface-size', 'text-size-in-tabs', 'text-size-on-the-canvas', 'editor-font', 'markdown-preview-text-size', 'terminal-font'])
  expect(host.textContent).toContain('px'); expect(host.textContent).toContain('%')
})

test('phase17 T-I-166 both font pickers default to Menlo and choosing an installed family saves only its own setting',async()=>{
 await act(async()=>root.render(<SizeAndTextSettings/>))
 for(const [anchor,key] of [['editor-font','editorFontFamily'],['terminal-font','terminalFontFamily']] as const){
  const trigger=host.querySelector<HTMLButtonElement>(`[data-anchor="${anchor}"] .settings-font-trigger`)!
  expect(trigger.textContent).toBe('Default (Menlo)')
  act(()=>trigger.click())
  const item=[...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(n=>n.textContent==='Menlo')!
  act(()=>item.click())
  expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith(key,'Menlo')
 }
 expect(host.textContent).toContain('Typeface and size for code and text editors, in tabs and on the canvas.')
 expect(host.textContent).toContain('Typeface and size for terminals, in tabs and on the canvas.')
})
test.each([true,false])('phase17 T-I-159 macOS Larger Text note is platform-specific (mac=%s) and absent from search results',async mac=>{
 platform.mac=mac
 await act(async()=>root.render(<SizeAndTextSettings/>))
 expect(host.textContent!.includes('Larger Text')).toBe(mac)
 await act(async()=>root.render(<SettingsSearchContext.Provider value={{query:'font',}}><SizeAndTextSettings/></SettingsSearchContext.Provider>))
 expect(host.textContent).not.toContain('Larger Text')
})

test('phase17 T-I-166 Other in a combined font-and-size row focuses the name field rather than its size stepper',async()=>{
 await act(async()=>root.render(<SizeAndTextSettings/>))
 const row=host.querySelector('[data-anchor="terminal-font"]')!
 act(()=>row.querySelector<HTMLButtonElement>('.settings-font-trigger')!.click())
 const other=[...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].at(-1)!
 act(()=>other.click())
 expect(document.activeElement).toBe(row.querySelector('.settings-font-other'))
 expect(document.activeElement).not.toBe(row.querySelector('input[type="number"]'))
})

test('phase17 T-I-159 shows the dragged value above the thumb only while the pointer is down', () => {
  const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!
  expect(host.querySelector('.settings-slider-bubble')).toBeNull()
  act(() => slider.dispatchEvent(new Event('pointerdown', { bubbles: true })))
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '1.4')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const bubble = host.querySelector<HTMLElement>('.settings-slider-bubble')!
  expect(bubble.textContent).toBe('140%')
  expect(parseFloat(bubble.style.left)).toBeCloseTo(6 + 0.6 * 128)
  act(() => slider.dispatchEvent(new Event('pointerup', { bubbles: true })))
  expect(host.querySelector('.settings-slider-bubble')).toBeNull()
  expect(useSettingsStore.getState().uiScale).toBe(1.4)
})
