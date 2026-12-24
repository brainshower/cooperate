// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { TerminalSettings } from './TerminalSettings'
import { SettingsSearchContext } from './SettingsSearchContext'
import { globalTerminal } from './registry/global-terminal'
import { useSettingsStore } from '../stores/settingsStore'
const platform=vi.hoisted(()=>({mac:true}))
vi.mock(import('../lib/platform'),()=>({get IS_MAC(){return platform.mac}}))
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root
const initial=useSettingsStore.getState()
beforeEach(()=>{
 platform.mac=true
 useSettingsStore.setState({defaultShellPath:'',terminalContrast:1})
 Object.assign(window,{electronAPI:{settingsSet:vi.fn(async()=>{})}})
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
})
afterEach(()=>{act(()=>root.unmount());host.remove();useSettingsStore.setState(initial)})
const render=()=>act(()=>root.render(<SettingsSearchContext.Provider value={{query:'',entries:globalTerminal}}><TerminalSettings/></SettingsSearchContext.Provider>))
const change=(input:HTMLInputElement|HTMLSelectElement,value:string)=>act(()=>{
 const prototype=input instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype
 Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(input,value)
 input.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
})
test('phase17 T-I-046 renders the six Terminal rows, writes the default shell and contains no font controls',()=>{
 render()
 expect([...host.querySelectorAll('.settings-row')].map(row=>row.firstElementChild?.firstElementChild?.textContent)).toStrictEqual(['Default shell','Scroll speed','Text contrast','Blink cursor','Use ⌥ Option as Meta','Suspend idle background terminals'])
 expect(host.textContent).not.toMatch(/font family|font size/i)
 const shell=host.querySelector<HTMLSelectElement>('[data-anchor="default-shell"] select')!
 change(shell,'/bin/zsh')
 expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith('defaultShellPath','/bin/zsh')
 change(shell,'__other__')
 const custom=host.querySelector<HTMLInputElement>('[data-anchor="default-shell"] input')!
 change(custom,'/my/shell')
 act(()=>custom.dispatchEvent(new FocusEvent('focusout',{bubbles:true})))
 expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith('defaultShellPath','/my/shell')
 change(shell,'')
 expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith('defaultShellPath','')
 expect(host.querySelector('[data-anchor="default-shell"] input')).toBeNull()
})
test('phase17 T-I-046 omits only Option as Meta on other platforms',()=>{
 platform.mac=false;render()
 expect(host.querySelectorAll('.settings-row')).toHaveLength(5)
 expect(host.querySelector('[data-anchor="use-option-as-meta"]')).toBeNull()
})
test.each([1,4.5])('phase17 T-I-020 explains terminal scrolling and contrast independently of the %s contrast value',contrast=>{
 useSettingsStore.setState({terminalContrast:contrast});render()
 const scroll=host.querySelector('[data-anchor="scroll-speed"]')!
 expect(scroll.textContent).toContain('Higher values scroll farther.')
 const row=host.querySelector('[data-anchor="text-contrast"]')!
 expect(row.firstElementChild?.children[1]?.textContent).toBe('Raise the contrast of dim terminal text against its background. Off keeps the theme colors unchanged.')
 expect(row.firstElementChild?.textContent).toContain(contrast===1?'Off. Theme colors shown exactly.':'4.5:1. Lifts dim text')
})
test('phase17 T-I-013 the custom shell path saves on blur and on close, not per keystroke',()=>{
 render()
 const shellSaves=()=>vi.mocked(window.electronAPI.settingsSet).mock.calls
  .filter(([key])=>key==='defaultShellPath')
 change(host.querySelector<HTMLSelectElement>('[data-anchor="default-shell"] select')!,'__other__')
 const custom=()=>host.querySelector<HTMLInputElement>('[data-anchor="default-shell"] input')!
 for(const typed of ['/o','/opt/f','/opt/fish'])change(custom(),typed)
 expect(shellSaves()).toStrictEqual([])
 expect(useSettingsStore.getState().defaultShellPath).toBe('')
 act(()=>custom().dispatchEvent(new FocusEvent('focusout',{bubbles:true})))
 expect(shellSaves()).toStrictEqual([['defaultShellPath','/opt/fish']])
 // Enter commits the path the same way a blur does.
 act(()=>custom().focus())
 change(custom(),'/opt/zsh')
 expect(shellSaves()).toHaveLength(1)
 act(()=>custom().dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})))
 expect(shellSaves().at(-1)).toStrictEqual(['defaultShellPath','/opt/zsh'])
 change(custom(),'/opt/closing')
 expect(shellSaves()).toHaveLength(2)
 // Closing Settings unmounts the screen; the typed path that was never blurred is saved then.
 act(()=>root.unmount())
 expect(shellSaves().at(-1)).toStrictEqual(['defaultShellPath','/opt/closing'])
 expect(useSettingsStore.getState().defaultShellPath).toBe('/opt/closing')
 root=createRoot(host)
})
