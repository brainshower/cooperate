// Registry matches own visibility; rendered labels do not run a second search.
import React, { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { SettingRow, SearchableBlock, Stepper } from './SettingsComponents'
import { SettingsSearchContext, type SettingsSearchState } from './SettingsSearchContext'
import type { SettingEntry } from './registry/types'
import { SettingsDialog } from './SettingsDialog'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
vi.mock('../nav/useHasRepo', () => ({ useHasRepo: () => false }))
let host:HTMLDivElement,root:Root
beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host)})
afterEach(()=>{act(()=>root.unmount());host.remove()})
const entry={screen:'global',section:'appearance',labelKey:'settings:sections.appearance',descriptionKey:'settings:intros.appearance'} as const
const entries:SettingEntry[]=[{...entry,kind:'group',anchor:'fonts'},{...entry,kind:'row',anchor:'editor-font',group:'fonts'}]
const surfaces=[
 ['row',<SettingRow anchor="editor-font" label="Editor font" description="Monaco font"><button>control</button></SettingRow>],
 ['block',<SearchableBlock anchor="editor-font"><span>Monaco font</span></SearchableBlock>],
] as const
const render=(state:SettingsSearchState,ui:React.ReactNode)=>act(()=>root.render(<SettingsSearchContext.Provider value={state}>{ui}</SettingsSearchContext.Provider>))
for(const [name,ui] of surfaces){
 it(`phase17 ${name} renders without a query and for its registered row or ancestor match`,()=>{
  for(const state of [{query:''},{query:'alias',entries,matches:new Set(['editor-font'])},{query:'group alias',entries,matches:new Set(['fonts'])}]){
   render(state,ui);expect(host.querySelector('[data-srow]')).not.toBeNull()
  }
 })
 it(`phase17 ${name} never self-matches its rendered text without a registry result`,()=>{
  render({query:'Monaco font',entries,matches:new Set()},ui)
  expect(host.textContent).toBe('')
 })
}

function typeInto(input: HTMLInputElement, value: string) {
 const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
 for (let end = 1; end <= value.length; end++) act(() => {
  setter.call(input, value.slice(0, end))
  input.dispatchEvent(new Event('input', { bubbles: true }))
 })
}
it('phase17 T-I-013 controls save on change; text saves on blur and close, not per keystroke', () => {
 Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
 const settingsSet = vi.fn(async (_key: string, _value: unknown) => {})
 const api: Record<string, unknown> = { settingsSet }
 Object.assign(window, { electronAPI: new Proxy(api, { get: (object, key) =>
  key in object ? object[key as string]
   : String(key).startsWith('on') ? () => () => {} : vi.fn(async () => []) }) })
 HTMLElement.prototype.scrollIntoView = vi.fn()
 useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' })
 useSettingsStore.setState({
  browserHomepage: 'https://old.example', browserSearchEngine: 'google',
  terminalScrollSpeed: 1, warnBeforeQuit: false,
 })
 const open = (section: 'browser' | 'terminal' | 'general', isOpen = true) => act(() => root.render(
  <SettingsDialog isOpen={isOpen} onClose={() => {}} target={{ screen: 'global', section }} />))
 const saved = (key: string) => settingsSet.mock.calls.filter(([name]) => name === key)

 open('browser')
 const homepage = () => document.querySelector<HTMLInputElement>('[data-anchor="homepage"] input')!
 typeInto(homepage(), 'https://new.example')
 expect(saved('browserHomepage')).toStrictEqual([])
 act(() => homepage().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
 expect(saved('browserHomepage')).toStrictEqual([['browserHomepage', 'https://new.example']])
 // A pending edit is saved when the dialog closes, without a blur first.
 typeInto(homepage(), 'https://closing.example')
 expect(saved('browserHomepage')).toHaveLength(1)
 open('browser', false)
 expect(saved('browserHomepage').at(-1)).toStrictEqual(['browserHomepage', 'https://closing.example'])
 expect(saved('browserHomepage')).toHaveLength(2)

 open('browser')
 const engine = document.querySelector<HTMLSelectElement>('[data-anchor="search-engine"] select')!
 act(() => {
  engine.value = 'bing'
  engine.dispatchEvent(new Event('change', { bubbles: true }))
 })
 expect(saved('browserSearchEngine')).toStrictEqual([['browserSearchEngine', 'bing']])

 open('terminal')
 const more = document.querySelector<HTMLButtonElement>('[data-anchor="scroll-speed"] button[aria-label$="+"]')!
 act(() => more.click())
 expect(saved('terminalScrollSpeed')).toStrictEqual([['terminalScrollSpeed', 1.25]])

 open('general')
 act(() => document.querySelector<HTMLButtonElement>('[data-anchor="warn-before-quit"] [role="switch"]')!.click())
 expect(saved('warnBeforeQuit')).toStrictEqual([['warnBeforeQuit', true]])
})

it('phase17 a multiplier stepper reads one decimal and finer steps keep their digits', () => {
 const change = vi.fn()
 act(() => root.render(<Stepper label="Zoom speed" unit="×" value={1} onChange={change} min={0.5} max={3} step={0.25} />))
 const value = () => host.querySelector<HTMLInputElement>('input')!.value
 expect(value()).toBe('1.0')
 expect(host.querySelector('span')!.textContent).toContain('×')
 act(() => root.render(<Stepper label="Zoom speed" unit="×" value={1.25} onChange={change} min={0.5} max={3} step={0.25} />))
 expect(value()).toBe('1.25')
 act(() => root.render(<Stepper label="Text size" unit="%" value={100} onChange={change} min={50} max={200} step={10} />))
 expect(value()).toBe('100')
 expect(change).not.toHaveBeenCalled()
})

it('phase17 a row shows its reference box under the description and a failure line in place of it', () => {
 act(() => root.render(<SettingRow anchor="voice-log" label="Keep a voice log" description="Saves each turn." more={<span>Stored in the workspace.</span>}><button>control</button></SettingRow>))
 const box = host.querySelector('.settings-row-more')!
 expect(box.textContent).toBe('Stored in the workspace.')
 expect(box.parentElement!.querySelector('.mt-1')).toBeNull()
 act(() => root.render(<SettingRow anchor="clear" label="Clear browsing data" description="Couldn't clear browsing data." descriptionTone="failed"><button>control</button></SettingRow>))
 const line = host.querySelector('[role="alert"]')!
 expect(line.textContent).toBe("Couldn't clear browsing data.")
 expect(line.className).toContain('text-status-failed')
 expect(host.textContent).not.toContain('Saves each turn.')
})
