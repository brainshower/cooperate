// @vitest-environment jsdom
// Test Plan: voice-interface §4.2.3
import { afterEach, expect, vi, test } from 'vitest'
const active=vi.hoisted(() => ({snapshot:null as unknown}))
vi.mock('../../lib/editor/activeEditorRegistry',()=>({getActiveEditorSnapshot:()=>active.snapshot}))
import { captureDictationTarget } from './target'
afterEach(()=>{document.body.replaceChildren();active.snapshot=null})
test('T-U-053 resolves input, textarea, Pi composer, contenteditable and Monaco selections',()=>{
  for(const tag of ['input','textarea']) {
    const el=document.createElement(tag) as HTMLInputElement
    el.value='hello world';document.body.append(el);el.focus();el.setSelectionRange(2,5)
    expect(captureDictationTarget({workspaceId:'w'})).toMatchObject({kind:'field',element:el,start:2,end:5})
    el.remove()
  }
  const editable=document.createElement('div');editable.contentEditable='true';editable.setAttribute('contenteditable','true');editable.tabIndex=0;editable.textContent='draft';document.body.append(editable);editable.focus()
  const range=document.createRange();range.setStart(editable.firstChild!,1);range.setEnd(editable.firstChild!,3)
  getSelection()!.removeAllRanges();getSelection()!.addRange(range)
  expect(captureDictationTarget({workspaceId:'w'})).toMatchObject({kind:'editable',element:editable})
  const selection={startLineNumber:2,startColumn:3,endLineNumber:2,endColumn:8}
  const editor={hasTextFocus:()=>true,getSelection:()=>selection,getRawOptions:()=>({readOnly:false})}
  active.snapshot={editor,model:{},panelId:'p',markdownPreview:false}
  expect(captureDictationTarget({workspaceId:'w'})).toMatchObject({kind:'monaco',editor,selection})
})
test('T-U-054 excludes terminal helpers, guests, readonly controls and non-text inputs',()=>{
  const input=document.createElement('textarea');document.body.append(input);input.focus()
  expect(captureDictationTarget({workspaceId:'w',terminalFocused:true})).toBeNull()
  expect(captureDictationTarget({workspaceId:'w',guestFocused:true})).toBeNull()
  input.className='xterm-helper-textarea'
  expect(captureDictationTarget({workspaceId:'w'})).toBeNull()
  input.className='';input.readOnly=true
  expect(captureDictationTarget({workspaceId:'w'})).toBeNull()
  input.remove()
  const checkbox=document.createElement('input');checkbox.type='checkbox';document.body.append(checkbox);checkbox.focus()
  expect(captureDictationTarget({workspaceId:'w'})).toBeNull()
  checkbox.remove();expect(captureDictationTarget({workspaceId:'w'})).toBeNull()
})
test('T-U-055 the saved target and selection survive focus moving',()=>{
  const first=document.createElement('textarea'), second=document.createElement('input')
  document.body.append(first,second);first.value='original';first.focus();first.setSelectionRange(1,4)
  const target=captureDictationTarget({workspaceId:'w'})
  second.focus();first.setSelectionRange(0,0)
  expect(target).toMatchObject({kind:'field',element:first,start:1,end:4})
})
