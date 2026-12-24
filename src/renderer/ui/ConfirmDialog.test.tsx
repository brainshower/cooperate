// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { ConfirmDialog } from './ConfirmDialog'
import { CustomEndpointSettings } from '../settings/CustomEndpointSettings'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root
beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host)})
afterEach(()=>{act(()=>root.unmount());host.remove()})
test.each(['Enter','Escape','Cancel'])('phase17 T-I-017 focuses Cancel and %s cancels without running the action',key=>{
  const cancel=vi.fn(),confirm=vi.fn()
  act(()=>root.render(<ConfirmDialog title="Remove example?" confirmLabel="Remove example" onCancel={cancel} onConfirm={confirm}><p>The previous connection stays until you confirm.</p></ConfirmDialog>))
  expect(document.activeElement?.textContent).toBe('Cancel')
  expect(document.body.textContent).toContain('Remove example?')
  expect(document.body.textContent).toContain('The previous connection stays')
  expect([...document.querySelectorAll('button')].some(button => button.textContent === 'Remove example')).toBe(true)
  if(key==='Cancel')act(()=>(document.activeElement as HTMLButtonElement).click())
  else act(()=>{ const event = new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}); document.activeElement!.dispatchEvent(event); if (key === 'Enter') { expect(event.defaultPrevented).toBe(false); (document.activeElement as HTMLButtonElement).click() } })
  expect(cancel).toHaveBeenCalledOnce();expect(confirm).not.toHaveBeenCalled()
})

test('phase17 T-I-017 Enter leaves the focused confirm button free to activate', () => {
  const cancel=vi.fn(),confirm=vi.fn()
  act(()=>root.render(<ConfirmDialog title="Remove example?" confirmLabel="Remove example" onCancel={cancel} onConfirm={confirm}>Remove it.</ConfirmDialog>))
  const action=[...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='Remove example')!
  act(()=>action.focus())
  const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})
  act(()=>action.dispatchEvent(event))
  expect(event.defaultPrevented).toBe(false)
  expect(cancel).not.toHaveBeenCalled()
  act(()=>action.click())
  expect(confirm).toHaveBeenCalledOnce()
})

test('phase17 T-I-019 a rejected confirm keeps the previous state and shows the caller failure text', async () => {
  // A shipped caller: removing a custom endpoint asks with ConfirmDialog, then deletes.
  const endpoint = {
    id: 'custom-openai-lab',
    name: 'Lab',
    baseUrl: 'http://localhost:8080/v1',
    apiKey: '',
    models: ['model-a'],
  }
  const remove = vi.fn(async () => { throw new Error('disk unavailable') })
  const list = vi.fn(async () => [endpoint])
  Object.assign(window, {
    electronAPI: {
      agentCustomModelsGet: list,
      agentCustomModelsDelete: remove,
      onAuthChanged: () => () => {},
    },
  })
  const onRefresh = vi.fn(async () => {})
  await act(async () => root.render(<CustomEndpointSettings onRefresh={onRefresh} />))
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button')]
  await act(async () => buttons().find((button) => button.textContent === 'Remove')!.click())
  const dialog = document.querySelector('[data-confirm-dialog]')!
  expect(dialog.textContent).toContain('Lab')
  await act(async () => {
    [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Remove')!
      .click()
    await Promise.resolve()
  })
  expect(remove).toHaveBeenCalledExactlyOnceWith('custom-openai-lab')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't remove this endpoint. Try again.",
  )
  // The endpoint stays listed and nothing was refreshed as if it had gone.
  expect(host.querySelector('[data-endpoint-id="custom-openai-lab"]')?.textContent).toContain('Lab')
  expect(list).toHaveBeenCalledTimes(1)
  expect(onRefresh).not.toHaveBeenCalled()
})

test('phase17 the confirmation frame has one strong edge and no outer ring', () => {
  act(()=>root.render(<ConfirmDialog title="Remove example?" confirmLabel="Remove example" onCancel={()=>{}} onConfirm={()=>{}}>Remove it.</ConfirmDialog>))
  const frame=document.querySelector('[role="dialog"]')!.firstElementChild!
  expect(frame.className).toContain('border-strong')
  expect(frame.className).not.toContain('border-subtle')
  expect(frame.className).not.toContain('ring-1')
})
