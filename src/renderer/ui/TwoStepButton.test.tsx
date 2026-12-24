import React,{act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import {TwoStepButton} from './TwoStepButton'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root
beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host)})
afterEach(()=>{act(()=>root.unmount());host.remove();vi.restoreAllMocks()})
function render(){const confirm=vi.fn();act(()=>root.render(<><TwoStepButton confirmLabel="Confirm clear" message="Clear this test data?" onConfirm={confirm}>Clear...</TwoStepButton><button data-outside>Outside</button></>));return confirm}
function open(){act(()=>host.querySelector('button')!.click());expect(document.activeElement?.textContent).toBe('Cancel');expect(host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Clear this test data?')}
test.each(['Escape','Cancel','outside-pointer','outside-focus'])('phase17 T-I-018 two-step %s cancels without running its action',choice=>{
 const confirm=render();open()
 act(()=>{
  if(choice==='Escape'){(document.activeElement as HTMLElement).blur();window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))}
  if(choice==='Cancel')(document.activeElement as HTMLButtonElement).click()
  if(choice==='outside-pointer')host.querySelector('[data-outside]')!.dispatchEvent(new Event('pointerdown',{bubbles:true}))
  if(choice==='outside-focus')(host.querySelector('[data-outside]') as HTMLButtonElement).focus()
 })
 expect(host.querySelector('[data-settings-confirm]')).toBeNull();expect(confirm).not.toHaveBeenCalled()
})
test('phase17 T-I-018 the explicit confirm button runs once and leaves the idle action',()=>{
 const confirm=render();open();act(()=>[...host.querySelectorAll('button')].find(n=>n.textContent==='Confirm clear')!.click())
 expect(confirm).toHaveBeenCalledExactlyOnceWith();expect(host.querySelector('[data-settings-confirm]')).toBeNull()
})
test('phase17 T-I-018 an open menu owns Escape before the in-place confirmation',()=>{
 const confirm=render();open();const menu=document.createElement('div');menu.setAttribute('role','menu');document.body.append(menu)
 act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(host.querySelector('[data-settings-confirm]')).not.toBeNull();expect(confirm).not.toHaveBeenCalled();menu.remove()
 act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(host.querySelector('[data-settings-confirm]')).toBeNull()
})
