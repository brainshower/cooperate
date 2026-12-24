// Keyboard preferences — recording, overrides and platform notes
// Test Plan: hotkey-review §4.1
// NO-TRACE: Includes existing Settings keyboard ownership and recorder coverage.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn(), entries: () => [], panelIdForPty: () => null } }))
vi.mock('../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
vi.mock('../lib/fs/fileRouting', () => ({ openFileAsPanel: vi.fn() }))
vi.mock('./GeneralSettings', () => ({ GeneralSettings: () => null }))
vi.mock('./AppearanceSettings', () => ({ AppearanceSettings: () => null }))
vi.mock('./CanvasSettings', () => ({ CanvasSettings: () => null }))
vi.mock('./TerminalSettings', () => ({ TerminalSettings: () => null }))
vi.mock('./BrowserSettings', () => ({ BrowserSettings: () => null }))
vi.mock('./NotificationSettings', () => ({ NotificationSettings: () => null }))
vi.mock('./UpdatesSettings', () => ({ UpdatesSettings: () => null }))
vi.mock('./VoiceSettings', () => ({ VoiceSettings: () => null }))
vi.mock('./SkillsSettings', () => ({ SkillsSettings: () => null }))
vi.mock('./ExtensionsSettings', () => ({ ExtensionsSettings: () => null }))
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { platformKeyLabel } from '../../shared/shortcutPlatform'
import { ShortcutSettings } from './ShortcutSettings'
import { useFlagStore } from '../context/flag/flagStore'
import { SettingsDialog } from './SettingsDialog'
import { useShortcuts } from '../hooks/useShortcuts'
import * as actions from '../lib/runAction'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { assignShortcut, getResolvedShortcuts } from '../stores/shortcutStore'
import { defaultShortcutFor, detectShortcutPlatform, displayString, storedShortcut } from '../../shared/types'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
describe('Settings keyboard ownership', () => {
let host: HTMLDivElement
let root: Root
const close = vi.fn()
function Harness() {
  useShortcuts()
  return <SettingsDialog isOpen onClose={close} target={{ screen: "global", section: "keyboard-shortcuts" }} />
}
beforeEach(() => {
  window.electronAPI = { onMenuTriggerAction: () => () => {}, onMenuLoadLayout: () => () => {}, settingsSet: vi.fn().mockResolvedValue(undefined) } as never
  HTMLElement.prototype.scrollIntoView = vi.fn()
  close.mockClear()
  useSettingsStore.setState({ customShortcuts: { releaseToCanvas: storedShortcut('j', { command: true, option: true }) } })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(<Harness />))
})
afterEach(() => { act(() => root.unmount()); host.remove() })
function record(key: string, metaKey = false) {
  const row = [...document.querySelectorAll('[data-srow]')].find(el => el.textContent?.includes('Back to the Canvas'))!
  act(() => (row.querySelector('button') as HTMLButtonElement).click())
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey, bubbles: true, cancelable: true })))
  return row
}
it('T-U-010 Settings records Cmd+Escape after a rebind and while already bound without closing', () => {
  record('Escape', true)
  expect(getResolvedShortcuts().releaseToCanvas).toStrictEqual(storedShortcut('Escape', { command: true }))
  expect(close).not.toHaveBeenCalled()
  const runAction = vi.spyOn(actions, 'runAction')
  try {
    record('Escape', true)
    expect(getResolvedShortcuts().releaseToCanvas).toStrictEqual(storedShortcut('Escape', { command: true }))
    expect(close).not.toHaveBeenCalled()
    expect(runAction).not.toHaveBeenCalled()
  } finally { runAction.mockRestore() }
})
it('T-U-009 bare Escape cancels only recording, then a second Escape closes Settings', () => {
  expect(record('Escape').textContent).not.toContain('Press keys\u2026')
  expect(close).not.toHaveBeenCalled()
  expect(getResolvedShortcuts().releaseToCanvas).toStrictEqual(storedShortcut('j', { command: true, option: true }))
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(close).toHaveBeenCalledTimes(1)
})

})

describe('Existing shortcut settings coverage', () => {
let host: HTMLDivElement
let root: Root
const settingsSet = vi.fn()

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { settingsSet: (...args: unknown[]) => { settingsSet(...args); return Promise.resolve() }, settingsReset: () => Promise.resolve() },
  })
  useSettingsStore.setState({ customShortcuts: {} })
  settingsSet.mockClear()
  useUIStore.setState({shortcutMoves:{}})
})
afterEach(() => { act(() => root.unmount()); host.remove() })

function rowFor(label: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>('[data-srow]')].find((candidate) => candidate.textContent?.includes(label))
  if (!row) throw new Error(`no row for ${label}`)
  return row
}

describe('ShortcutSettings context rows', () => {
  it('T-I-24.1.17 puts Flag This Moment third only while capture is enabled, preserving a saved shortcut', () => {
    const platform = detectShortcutPlatform()
    const override = { ...storedShortcut('j', { control: true, shift: true, option: true, command: true }), platform }
    const order = () => {
      let sibling = host.querySelector('[data-anchor="shortcuts-context"]')?.nextElementSibling
      const labels: string[] = []
      while (sibling?.matches('.settings-shortcut-row')) {
        labels.push(sibling.querySelector('.text-primary')?.textContent ?? '')
        sibling = sibling.nextElementSibling
      }
      return labels
    }
    try {
      act(() => useSettingsStore.setState({ customShortcuts: { contextFlag: override }, optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE }))
      act(() => root.render(<ShortcutSettings />))
      expect(order()).toStrictEqual(['Show Context Capture', 'Copy Context Reference'])
      act(() => useSettingsStore.setState({ optimizationCapture: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '/synthetic/journal' } }))
      expect(order()).toStrictEqual(['Show Context Capture', 'Copy Context Reference', 'Flag This Moment'])
      const row = rowFor('Flag This Moment')
      expect(row.textContent).toContain(platformKeyLabel(override, platform))
      expect(row.querySelector('[aria-label="Disable shortcut"]')).not.toBeNull()
      expect(row.querySelector('[aria-label="Reset to default"]')).not.toBeNull()
      // Paused is still on: the row stays listed.
      act(() => useFlagStore.setState({ localStatus: 'paused' }))
      expect(order()).toStrictEqual(['Show Context Capture', 'Copy Context Reference', 'Flag This Moment'])
      // Only the joined server's capture on: listed too (REQ-037 AC10).
      act(() => useSettingsStore.setState({ optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE }))
      act(() => useFlagStore.setState({ server: { settings: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '~/journal' }, status: 'paused', notes: [], collected: null, lastCleanup: null } }))
      expect(order()).toStrictEqual(['Show Context Capture', 'Copy Context Reference', 'Flag This Moment'])
      act(() => useFlagStore.setState({ server: { settings: DEFAULT_OPTIMIZATION_CAPTURE, status: 'off', notes: [], collected: null, lastCleanup: null } }))
      expect(order()).toStrictEqual(['Show Context Capture', 'Copy Context Reference'])
    } finally {
      act(() => useSettingsStore.setState({ optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE }))
      act(() => useFlagStore.setState({ server: null, localStatus: 'off' }))
    }
  })

  it('T-I-006 lists Show Context Capture and Copy Context Reference with the platform binding; set, clear and reset work', () => {
    act(() => { root.render(<ShortcutSettings />) })
    const platform = detectShortcutPlatform()
    const expectedReadout = platform === 'darwin' ? '⌃⌘E' : platform === 'linux' ? 'Ctrl+Alt+E' : 'None'
    const expectedCopy = platform === 'darwin' ? '⌃⌘C' : platform === 'linux' ? 'Ctrl+Alt+C' : 'None'
    expect(rowFor('Show Context Capture').textContent).toContain(expectedReadout)
    expect(rowFor('Copy Context Reference').textContent).toContain(expectedCopy)

    // Clear: the override is stored tagged with this platform and the row shows None.
    act(() => { rowFor('Show Context Capture').querySelector<HTMLButtonElement>('[aria-label="Disable shortcut"]')!.click() })
    expect(settingsSet).toHaveBeenLastCalledWith('customShortcuts', { contextReadout: { ...storedShortcut(''), platform } })
    expect(rowFor('Show Context Capture').textContent).toContain('None')

    // Set: record a new chord through the recorder.
    const recorder = rowFor('Show Context Capture').querySelector<HTMLButtonElement>('button')!
    act(() => { recorder.click() })
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, altKey: true, bubbles: true })) })
    const rebound = storedShortcut('j', { control: true, option: true })
    expect(settingsSet).toHaveBeenLastCalledWith('customShortcuts', { contextReadout: { ...rebound, platform } })
    expect(rowFor('Show Context Capture').textContent).toContain(platformKeyLabel(rebound, platform))

    // Reset: back to the platform default, override removed.
    act(() => { rowFor('Show Context Capture').querySelector<HTMLButtonElement>('[aria-label="Reset to default"]')!.click() })
    expect(settingsSet).toHaveBeenLastCalledWith('customShortcuts', {})
    expect(rowFor('Show Context Capture').textContent).toContain(expectedReadout)

    // A pre-existing action still persists untagged.
    act(() => { rowFor('New Terminal').querySelector<HTMLButtonElement>('[aria-label="Disable shortcut"]')!.click() })
    expect(settingsSet).toHaveBeenLastCalledWith('customShortcuts', { newTerminal: storedShortcut('') })
  })
})


it('T-I-001 / A-U-27 the Show Agent Activity row records a platform-tagged override', () => {
  act(() => root.render(<ShortcutSettings />))
  const row = rowFor('Show Agent Activity')
  expect(row.textContent).toContain(detectShortcutPlatform() === 'darwin' ? '⌃⌘R' : detectShortcutPlatform() === 'linux' ? 'Ctrl+Alt+R' : 'None')
  act(() => row.querySelector<HTMLButtonElement>('button')!.click())
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, altKey: true, bubbles: true })))
  expect(useSettingsStore.getState().customShortcuts.showRelated).toMatchObject({ ...storedShortcut('j', { control: true, option: true }), platform: detectShortcutPlatform() })
})
it('T-U-046 voice actions can be rebound, disabled and reset', () => {
  act(() => root.render(<ShortcutSettings />))
  const platform = detectShortcutPlatform()
  for (const [id,label,key] of [['voiceNew','New Voice Conversation','v'],['voiceContinue','Continue Voice Conversation','v'],['dictate','Dictate','a']] as const) {
    const row = rowFor(label)
    expect(row.textContent).toContain(platform === 'win32' ? 'None' : key.toUpperCase())
    act(() => row.querySelector<HTMLButtonElement>('[aria-label="Disable shortcut"]')!.click())
    expect(row.textContent).toContain('None')
    act(() => row.querySelector<HTMLButtonElement>('button')!.click())
    act(() => document.dispatchEvent(new KeyboardEvent('keydown',{key:'j',ctrlKey:true,altKey:true,bubbles:true})))
    expect(useSettingsStore.getState().customShortcuts[id]).toMatchObject({key:'j',platform})
    act(() => row.querySelector<HTMLButtonElement>('[aria-label="Reset to default"]')!.click())
    expect(useSettingsStore.getState().customShortcuts[id]).toBeUndefined()
    expect(row.textContent).toContain(platform === 'win32' ? 'None' : key.toUpperCase())
  }
})

it('T-I-001 Settings → Shortcuts renders rebindable rows for the three new actions and the five renamed labels (Phase 13)', () => {
  act(() => root.render(<ShortcutSettings />))
  const platform = detectShortcutPlatform()
  const mac = platform === 'darwin'
  expect(rowFor('Back to the Canvas').textContent).toContain(mac ? '⌘Esc' : 'Ctrl+Esc')
  expect(rowFor('Next Tab').textContent).toContain(mac ? '⇧⌘]' : 'Ctrl+PageDown')
  expect(rowFor('Previous Tab').textContent).toContain(mac ? '⇧⌘[' : 'Ctrl+PageUp')
  for (const label of ['Zoom to 100%', 'Zoom to Fit All Windows', 'Zoom to Focused Window', 'Next Window', 'Previous Window']) {
    expect(rowFor(label)).toBeTruthy()
  }
  for (const old of ['Reset Zoom', 'Focus Next Panel', 'Focus Previous Panel']) {
    expect([...host.querySelectorAll<HTMLElement>('[data-srow]')].some((row) => row.textContent?.includes(old))).toBe(false)
  }
  // The new rows are ordinary rebindable rows: record Cmd+Escape back onto Release to Canvas.
  const row = rowFor('Back to the Canvas')
  act(() => row.querySelector<HTMLButtonElement>('[aria-label="Disable shortcut"]')!.click())
  expect(row.textContent).toContain('None')
  act(() => row.querySelector<HTMLButtonElement>('button')!.click())
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true, bubbles: true })))
  // Recording the default again drops the override (persist stores only deltas).
  expect(useSettingsStore.getState().customShortcuts.releaseToCanvas).toBeUndefined()
  expect(row.textContent).toContain(mac ? displayString(storedShortcut('Escape', { command: true })) : 'Ctrl+Esc')
})


const shortcutRow=(action:string)=>host.querySelector<HTMLElement>(`[data-shortcut-action="${action}"]`)!
const recorder=(action:string)=>shortcutRow(action).querySelector<HTMLButtonElement>('[data-shortcut-recorder]')!
const conflict=()=>host.querySelector<HTMLElement>('.settings-shortcut-conflict')
function pressTerminalBinding(){
 const binding=defaultShortcutFor('newTerminal',detectShortcutPlatform())
 act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:binding.key,code:'KeyT',metaKey:binding.command,ctrlKey:binding.control,altKey:binding.option,shiftKey:binding.shift,bubbles:true,cancelable:true})))
 return binding
}
function openConflict(){act(()=>root.render(<ShortcutSettings/>));act(()=>recorder('newBrowser').click());return pressTerminalBinding()}
it('phase17 T-I-169 a used recording saves nothing, shows its pressed keys and focuses Cancel; Cancel keeps both bindings and recording',async()=>{
 const before=getResolvedShortcuts();const binding=openConflict()
 expect(recorder('newBrowser').textContent).toBe(platformKeyLabel(binding, detectShortcutPlatform()))
 expect(document.activeElement?.textContent).toBe('Cancel')
 expect(conflict()?.getAttribute('role')).toBe('group');expect(conflict()?.getAttribute('aria-label')).toContain('already used')
 const keys=platformKeyLabel(binding, detectShortcutPlatform())
 expect(conflict()!.querySelector('p')!.textContent).toBe(
  `${keys} is already used by New Terminal. Use it for New Browser instead? New Terminal will have no shortcut.`,
 )
 expect([...conflict()!.querySelectorAll('button')].map(button=>button.textContent)).toStrictEqual(['Cancel','Use for New Browser'])
 expect(settingsSet).not.toHaveBeenCalled()
 act(()=>(document.activeElement as HTMLButtonElement).click())
 await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())))
 expect(conflict()).toBeNull();expect(getResolvedShortcuts()).toStrictEqual(before)
 expect(recorder('newBrowser').textContent).toBe('Press keys\u2026');expect(document.activeElement).toBe(recorder('newBrowser'))
})
it('phase17 T-I-169 Escape outside the conflict cancels it and the next Escape ends its recorder',()=>{
 openConflict();act(()=>(document.activeElement as HTMLElement).blur())
 act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(conflict()).toBeNull();expect(recorder('newBrowser').textContent).toBe('Press keys\u2026')
 expect(settingsSet).not.toHaveBeenCalled()
 act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(recorder('newBrowser').textContent).not.toBe('Press keys\u2026');expect(useUIStore.getState().shortcutRecording).toBe(false)
})
it.each(['pointer','focus'])('phase17 T-I-169 leaving the conflict by %s cancels and ends recording',mode=>{
 const before=getResolvedShortcuts();openConflict()
 if(mode==='pointer')act(()=>host.dispatchEvent(new Event('pointerdown',{bubbles:true})))
 else {const outside=document.createElement('button');host.append(outside);act(()=>outside.focus());outside.remove()}
 expect(conflict()).toBeNull();expect(recorder('newBrowser').textContent).not.toBe('Press keys\u2026')
 expect(getResolvedShortcuts()).toStrictEqual(before);expect(settingsSet).not.toHaveBeenCalled()
})
it('phase17 T-I-169 Use for assigns only after the action, restores focus and keeps the moved note across section remounts until close',async()=>{
 const binding=openConflict()
 act(()=>conflict()!.querySelectorAll<HTMLButtonElement>('button')[1].click())
 await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())))
 expect(getResolvedShortcuts().newBrowser).toStrictEqual(binding);expect(getResolvedShortcuts().newTerminal.key).toBe('')
 expect(recorder('newTerminal').textContent).toBe('None')
 expect(shortcutRow('newTerminal').textContent).toContain(`No shortcut. ${platformKeyLabel(binding, detectShortcutPlatform())} moved to New Browser.`)
 expect(document.activeElement).toBe(recorder('newBrowser'))
 act(()=>root.render(<div>Another section</div>));act(()=>root.render(<ShortcutSettings/>))
 expect(shortcutRow('newTerminal').textContent).toContain('moved to')
 act(()=>useUIStore.getState().closeSettings())
 expect(shortcutRow('newTerminal').textContent).not.toContain('moved to')
})
it('T-I-24.1.17 Flag This Moment reports a conflict as other actions do, whichever of the two is being recorded',async()=>{
 const platform=detectShortcutPlatform()
 const flagBinding={...storedShortcut('j',{control:true,shift:true,option:true,command:true}),platform}
 try{
  act(()=>useSettingsStore.setState({customShortcuts:{contextFlag:flagBinding},optimizationCapture:{...DEFAULT_OPTIMIZATION_CAPTURE,enabled:true,folder:'/synthetic/journal'}}))
  act(()=>root.render(<ShortcutSettings/>))
  // Recording Flag This Moment onto New Terminal's keys: the same question, naming both.
  act(()=>recorder('contextFlag').click())
  const binding=pressTerminalBinding(),keys=platformKeyLabel(binding,platform)
  expect(conflict()!.querySelector('p')!.textContent).toBe(`${keys} is already used by New Terminal. Use it for Flag This Moment instead? New Terminal will have no shortcut.`)
  expect([...conflict()!.querySelectorAll('button')].map(button=>button.textContent)).toStrictEqual(['Cancel','Use for Flag This Moment'])
  expect(settingsSet).not.toHaveBeenCalled()
  act(()=>conflict()!.querySelectorAll<HTMLButtonElement>('button')[1].click())
  await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())))
  expect(getResolvedShortcuts().contextFlag).toStrictEqual(binding);expect(getResolvedShortcuts().newTerminal.key).toBe('')
  expect(shortcutRow('newTerminal').textContent).toContain(`No shortcut. ${keys} moved to Flag This Moment.`)
  // Recording another action onto Flag This Moment's keys names Flag This Moment as the holder.
  act(()=>useSettingsStore.setState({customShortcuts:{contextFlag:flagBinding}}));settingsSet.mockClear()
  act(()=>root.render(<div/>));act(()=>root.render(<ShortcutSettings/>))
  const before=getResolvedShortcuts()
  act(()=>recorder('newBrowser').click())
  act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',code:'KeyJ',metaKey:true,ctrlKey:true,altKey:true,shiftKey:true,bubbles:true,cancelable:true})))
  const flagKeys=platformKeyLabel(flagBinding,platform)
  expect(conflict()!.querySelector('p')!.textContent).toBe(`${flagKeys} is already used by Flag This Moment. Use it for New Browser instead? Flag This Moment will have no shortcut.`)
  act(()=>(document.activeElement as HTMLButtonElement).click())
  expect(getResolvedShortcuts()).toStrictEqual(before);expect(settingsSet).not.toHaveBeenCalled()
 }finally{
  act(()=>useSettingsStore.setState({optimizationCapture:DEFAULT_OPTIMIZATION_CAPTURE}))
 }
})
it('phase17 T-I-170 reset whose default is taken runs the same conflict check and Cancel starts listening without saving',()=>{
 const platform=detectShortcutPlatform(),binding=defaultShortcutFor('newBrowser',platform)
 act(()=>assignShortcut('newTerminal',binding));act(()=>root.render(<ShortcutSettings/>));settingsSet.mockClear()
 const before=getResolvedShortcuts()
 act(()=>shortcutRow('newBrowser').querySelector<HTMLButtonElement>('[aria-label="Reset to default"]')!.click())
 expect(conflict()).not.toBeNull();expect(document.activeElement?.textContent).toBe('Cancel')
 expect(getResolvedShortcuts()).toStrictEqual(before);expect(settingsSet).not.toHaveBeenCalled()
 act(()=>(document.activeElement as HTMLButtonElement).click())
 expect(conflict()).toBeNull();expect(recorder('newBrowser').textContent).toBe('Press keys\u2026');expect(getResolvedShortcuts()).toStrictEqual(before)
})

})
