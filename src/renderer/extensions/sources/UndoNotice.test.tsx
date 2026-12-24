// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { UndoNotice } from './UndoNotice'
import type { SourceUndoNotice } from '../../../shared/extensionData'

test('Undo offers the latest panel write, invokes its change, reports refusals, and yields to external changes', async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
  vi.useFakeTimers()
  let emit: ((event: SourceUndoNotice) => void) | undefined
  const api = window.electronAPI
  const run = vi.fn().mockResolvedValueOnce({ok:false,message:'A later write changed Contacts.'}).mockResolvedValueOnce({ok:true}).mockResolvedValueOnce({ok:true,message:"Local changes were undone. Changes made on the server remain."})
  Object.defineProperty(window,'electronAPI',{configurable:true,value:{onSourceUndoNotice: (fn: typeof emit) => {emit=fn;return () => {emit=undefined}},extensionItemAction:run}})
  const div = document.createElement('section')
  div.dataset.extensionFrame='panel'
  document.body.append(div)
  const root=createRoot(div)
  const render = (outsideChange=false) => act(()=>root.render(<UndoNotice workspaceId="ws" itemId="item" panelId="panel" outsideChange={outsideChange}/>))
  const notice = (panelId='panel') => act(()=>emit?.({workspaceId:'ws',itemId:'item',panelId,change:'ch_abc',summary:'Added Jane Doe.'}))
  try {
    render(); notice('another'); expect(div.textContent).toBe('')
    notice(); expect(div.textContent).toBe('Added Jane Doe.Undo')
    await act(async()=>div.querySelector('button')?.click())
    expect(run).toHaveBeenCalledWith({action:'undoSourceChange',itemId:'item',workspaceId:'ws',change:'ch_abc'})
    expect(div.textContent).toBe('A later write changed Contacts.')
    act(()=>vi.advanceTimersByTime(8000)); expect(div.textContent).toBe('')
    notice(); render(true); expect(div.textContent).toBe('')
    render(); notice(); act(()=>div.dispatchEvent(new Event('source-panel-interaction',{bubbles:true}))); expect(div.textContent).toBe('')
    notice(); await act(async()=>div.querySelector('button')?.click()); expect(div.textContent).toBe('')
    notice()
    await act(async()=>div.querySelector('button')?.click())
    expect(div.textContent).toBe('Local changes were undone. Changes made on the server remain.')
    expect(div.querySelector('button')).toBeNull()
  } finally {
    act(()=>root.unmount()); div.remove()
    Object.defineProperty(window,'electronAPI',{configurable:true,value:api})
    vi.useRealTimers()
  }
})
