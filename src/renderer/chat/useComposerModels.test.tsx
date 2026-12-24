// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { useComposerModels } from './useComposerModels'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root
let changed:()=>void
const list=vi.fn()
function Harness(){const {models}=useComposerModels();return <div>{models.map(model=><span key={model.provider}>{model.label}</span>)}</div>}
afterEach(()=>{act(()=>root.unmount());host.remove()})
test('phase17 T-I-152 initial composers show payment labels and refresh after an Anthropic method change',async()=>{
  Object.assign(window,{electronAPI:{agentListModels:list,onAuthChanged:(callback:()=>void)=>{changed=callback;return ()=>{}}}})
  list.mockResolvedValue([{provider:'anthropic',id:'same-model',label:'Model',method:'oauth'}])
  host=document.createElement('div');document.body.append(host);root=createRoot(host)
  await act(async()=>root.render(<Harness/>))
  expect(host.textContent).toBe('Model · Claude subscription')
  list.mockResolvedValue([{provider:'anthropic',id:'same-model',label:'Model',method:'api_key'}])
  await act(async()=>changed())
  expect(host.textContent).toBe('Model · API key')
})
