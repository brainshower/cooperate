import React,{act,useState} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {createPortal} from 'react-dom'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {SettingsDialog} from './SettingsDialog'
import {ModelPickerDropdown} from '../../agent/renderer/ModelPicker'
import {useUIStore} from '../stores/uiStore'
import {useAppStore} from '../stores/appStore'
import {useSettingsStore} from '../stores/settingsStore'
import {defaultShortcutFor,detectShortcutPlatform} from '../../shared/types'
vi.mock('../nav/useHasRepo',()=>({useHasRepo:()=>false}))
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root,setMenu:(open:boolean)=>void
const closed=vi.fn(),target={screen:'global' as const,section:'keyboard-shortcuts' as const}
function Harness(){
 const [open,setOpen]=useState(true),[menu,updateMenu]=useState(false);setMenu=updateMenu
 return <><SettingsDialog isOpen={open} target={target} onClose={()=>{closed();setOpen(false)}}/>{menu&&createPortal(<ModelPickerDropdown models={[]} selected={null} onClose={()=>updateMenu(false)} onPick={()=>{}}/>,document.body)}</>
}
beforeEach(()=>{
 useSettingsStore.setState({customShortcuts:{}});useUIStore.setState({shortcutRecording:false,shortcutMoves:{}})
 useAppStore.setState({workspaces:[],selectedWorkspaceId:''})
 const api={settingsSet:vi.fn(async()=>{})}
 Object.assign(window,{electronAPI:new Proxy(api,{get:(object,key)=>key in object?object[key as keyof typeof api]:String(key).startsWith('on')?()=>()=>{}:vi.fn(async()=>[])})})
 HTMLElement.prototype.scrollIntoView=vi.fn();closed.mockClear()
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
})
afterEach(()=>{act(()=>root.unmount());host.remove();vi.restoreAllMocks()})
const escape=()=>act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
it('phase17 T-I-016 real menu, suspended recorder conflict, recorder and search each consume one Escape before Settings closes; another document does nothing',()=>{
 act(()=>root.render(<Harness/>))
 const search=document.querySelector<HTMLInputElement>('.settings-search input')!
 act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'new browser');search.dispatchEvent(new Event('input',{bubbles:true}))})
 const foreign=document.implementation.createHTMLDocument('another window')
 foreign.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))
 expect(search.value).toBe('new browser');expect(closed).not.toHaveBeenCalled()
 act(()=>document.querySelector<HTMLButtonElement>('[data-shortcut-action="newBrowser"] [data-shortcut-recorder]')!.click())
 const chord=defaultShortcutFor('newTerminal',detectShortcutPlatform())
 act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:chord.key,metaKey:chord.command,ctrlKey:chord.control,shiftKey:chord.shift,altKey:chord.option,bubbles:true,cancelable:true})))
 expect(document.querySelector('.settings-shortcut-conflict')).not.toBeNull()
 act(()=>setMenu(true));expect(document.querySelector('[data-model-picker]')).not.toBeNull()
 escape();expect(document.querySelector('[data-model-picker]')).toBeNull();expect(document.querySelector('.settings-shortcut-conflict')).not.toBeNull();expect(search.value).toBe('new browser')
 escape();expect(document.querySelector('.settings-shortcut-conflict')).toBeNull();expect(useUIStore.getState().shortcutRecording).toBe(true);expect(search.value).toBe('new browser')
 escape();expect(useUIStore.getState().shortcutRecording).toBe(false);expect(search.value).toBe('new browser')
 escape();expect(search.value).toBe('');expect(closed).not.toHaveBeenCalled()
 escape();expect(closed).toHaveBeenCalledOnce();expect(document.querySelector('[data-settings-dialog]')).toBeNull()
 expect(window.electronAPI.settingsSet).not.toHaveBeenCalled()
})
it('phase17 T-I-016 an in-place two-step confirm takes Escape before search, then Settings closes', () => {
 act(() => root.render(
  <SettingsDialog isOpen target={{ screen: 'global', section: 'browser' }} onClose={closed} />))
 const search = document.querySelector<HTMLInputElement>('.settings-search input')!
 act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'cookies')
  search.dispatchEvent(new Event('input', { bubbles: true }))
 })
 const row = () => document.querySelector('[data-anchor="clear-agent-jar"]')!
 act(() => row().querySelector<HTMLButtonElement>('button')!.click())
 expect(row().querySelector('[data-settings-confirm]')).not.toBeNull()
 expect(document.activeElement?.textContent).toBe('Cancel')
 escape()
 expect(row().querySelector('[data-settings-confirm]')).toBeNull()
 // Cancelling ran nothing: neither the done nor the failed result is shown.
 expect(row().textContent).not.toContain("The AI's browser was cleared.")
 expect(row().textContent).not.toContain("Couldn't clear the AI's browser.")
 expect(search.value).toBe('cookies')
 expect(closed).not.toHaveBeenCalled()
 escape()
 expect(search.value).toBe('')
 expect(closed).not.toHaveBeenCalled()
 escape()
 expect(closed).toHaveBeenCalledOnce()
})
