// @vitest-environment jsdom
// Test Plan: voice-interface §4.2.5
import { afterEach, expect, vi, test } from 'vitest'
const registry=vi.hoisted(()=>({snapshot:null as unknown}))
vi.mock('../../lib/editor/activeEditorRegistry',()=>({getEditorSnapshotForPanel:()=>registry.snapshot}))
import {insertDictation} from './insert'
import type {DictationTarget} from './target'
afterEach(()=>{document.body.replaceChildren();vi.useRealTimers();vi.restoreAllMocks()})
test('T-U-057 inserts one Monaco edit between undo boundaries and removes only its decoration',()=>{
  vi.useFakeTimers();const order:string[]=[];const clear=vi.fn()
  const model={isDisposed:()=>false}
  const selection={startLineNumber:1,startColumn:2,endLineNumber:1,endColumn:5}
  const editor={getModel:()=>model,getRawOptions:()=>({}),pushUndoStop:()=>{order.push('undo');return true},executeEdits:vi.fn(()=>{order.push('edit');return true}),createDecorationsCollection:vi.fn(()=>({clear}))}
  registry.snapshot={editor,model}
  const target={kind:'monaco',workspaceId:'w',panelId:'p',editor,model,selection} as unknown as DictationTarget
  expect(insertDictation(target,'hello')).toBe(true)
  expect(order).toStrictEqual(['undo','edit','undo'])
  expect(editor.executeEdits).toHaveBeenCalledExactlyOnceWith('cate-dictation',[{range:selection,text:'hello',forceMoveMarkers:true}])
  expect(editor.createDecorationsCollection).toHaveBeenCalledWith([{range:{startLineNumber:1,startColumn:2,endLineNumber:1,endColumn:7},options:{inlineClassName:'cate-dictation-inserted'}}])
  vi.advanceTimersByTime(1499);expect(clear).not.toHaveBeenCalled();vi.advanceTimersByTime(1);expect(clear).toHaveBeenCalledTimes(1)
  expect(order).toHaveLength(3)
})
test('T-U-058 native fields replace the saved selection with one insertText and preserve the moved focus',()=>{
  vi.useFakeTimers()
  for(const tag of ['input','textarea']) {
    const el=document.createElement(tag) as HTMLInputElement;el.value='abcdef';document.body.append(el)
    const other=document.createElement('input');document.body.append(other);other.focus()
    const input=vi.fn();el.addEventListener('input',input)
    const exec=vi.fn((_command:string,_ui:boolean,text:string)=>{
      expect(document.activeElement).toBe(el);expect(el.selectionStart).toBe(1);expect(el.selectionEnd).toBe(4)
      el.setRangeText(text,el.selectionStart!,el.selectionEnd!,'end');el.dispatchEvent(new Event('input',{bubbles:true}));return true
    })
    Object.defineProperty(document,'execCommand',{configurable:true,value:exec})
    expect(insertDictation({kind:'field',element:el,start:1,end:4},'words')).toBe(true)
    expect(exec).toHaveBeenCalledExactlyOnceWith('insertText',false,'words');expect(el.value).toBe('awordsef');expect(input).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(other);expect(el.classList.contains('cate-dictation-field')).toBe(true)
    vi.advanceTimersByTime(1500);expect(el.classList.contains('cate-dictation-field')).toBe(false)
    el.remove();other.remove()
  }
})
test('T-U-058 contenteditable restores its captured range and uses native insertion',()=>{
  const el=document.createElement('div');el.setAttribute('contenteditable','true');el.tabIndex=0;el.textContent='draft';document.body.append(el)
  const range=document.createRange();range.setStart(el.firstChild!,1);range.setEnd(el.firstChild!,3)
  const exec=vi.fn(()=>{expect(getSelection()!.toString()).toBe('ra');return true})
  Object.defineProperty(document,'execCommand',{configurable:true,value:exec})
  expect(insertDictation({kind:'editable',element:el,range},'words')).toBe(true)
  expect(exec).toHaveBeenCalledExactlyOnceWith('insertText',false,'words')
})
test('T-U-059 rejects a gone/noneditable target and empty transcripts',()=>{
  const el=document.createElement('textarea');const target={kind:'field',element:el,start:0,end:0} as const
  expect(insertDictation(target,'words')).toBe(false)
  document.body.append(el);el.readOnly=true;expect(insertDictation(target,'words')).toBe(false)
  el.readOnly=false;expect(insertDictation(target,' ')).toBe(false)
})
