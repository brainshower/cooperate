import { getEditorSnapshotForPanel } from '../../lib/editor/activeEditorRegistry'
import { contentEditable, editableField, type DictationTarget } from './target'

/** Where the dictation ring goes: the box a person sees as the field. A field drawn inside a larger
 *  rounded box (the agent chat box) marks that box `data-dictation-ring-host`; otherwise the field
 *  itself (Voice Models Build Spec C-09, DGAP-017). */
export function dictationRingHost(element:HTMLElement):HTMLElement {
  return element.closest<HTMLElement>('[data-dictation-ring-host]') ?? element
}
const fieldTimers=new WeakMap<HTMLElement,ReturnType<typeof setTimeout>>()
function tintField(field:HTMLElement) {
  const element=dictationRingHost(field)
  clearTimeout(fieldTimers.get(element)); element.classList.add('cate-dictation-field')
  fieldTimers.set(element,setTimeout(()=>{element.classList.remove('cate-dictation-field');fieldTimers.delete(element)},1500))
}
function tintEditable(element:HTMLElement,start:number,length:number) {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') return
  const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT)
  const range=document.createRange();let offset=0, began=false
  for(let node=walker.nextNode();node;node=walker.nextNode()) {
    const size=node.textContent?.length ?? 0
    if(!began && start<=offset+size) {range.setStart(node,Math.max(0,start-offset));began=true}
    if(began && start+length<=offset+size) {
      range.setEnd(node,Math.max(0,start+length-offset))
      const highlight=new Highlight(range);CSS.highlights.set('cate-dictation',highlight)
      setTimeout(()=>{if(CSS.highlights.get('cate-dictation')===highlight) CSS.highlights.delete('cate-dictation')},1500)
      return
    }
    offset+=size
  }
}
/** One native/Monaco edit. Styling never mutates editor content or its undo stack. */
export function insertDictation(target:DictationTarget | null | undefined,text:string):boolean {
  if(!target || !text.trim()) return false
  if(target.kind==='monaco') {
    const {editor,model,selection}=target
    const current=getEditorSnapshotForPanel(target.workspaceId,target.panelId)
    if(current.editor!==editor || current.model!==model || editor.getModel()!==model || model.isDisposed?.()
      || editor.getRawOptions?.().readOnly || editor.getRawOptions?.().domReadOnly || !editor.executeEdits || !editor.pushUndoStop) return false
    editor.pushUndoStop()
    const inserted=editor.executeEdits('cate-dictation',[{range:selection,text,forceMoveMarkers:true}])
    editor.pushUndoStop()
    if(!inserted) return false
    const lines=text.split(/\r\n|\r|\n/)
    const range={startLineNumber:selection.startLineNumber,startColumn:selection.startColumn,
      endLineNumber:selection.startLineNumber+lines.length-1,endColumn:lines.length===1 ? selection.startColumn+text.length : lines.at(-1)!.length+1}
    const decoration=editor.createDecorationsCollection?.([{range,options:{inlineClassName:'cate-dictation-inserted'}}])
    if(decoration) setTimeout(()=>decoration.clear(),1500)
    return true
  }
  const element=target.element
  if(!element.isConnected || element.closest('[inert]')) return false
  if(target.kind==='field' ? !editableField(element) : !contentEditable(element)) return false
  if(target.kind==='editable' && (!element.contains(target.range.startContainer) || !element.contains(target.range.endContainer))) return false
  const previouslyFocused=document.activeElement
  let start=0
  element.focus({preventScroll:true})
  try {
    if(target.kind==='field') target.element.setSelectionRange(target.start,target.end)
    else {
      const before=document.createRange();before.selectNodeContents(element);before.setEnd(target.range.startContainer,target.range.startOffset);start=before.toString().length
      const selection=document.getSelection();if(!selection) return false
      selection.removeAllRanges();selection.addRange(target.range.cloneRange())
    }
    if(!document.execCommand('insertText',false,text)) return false
    if(target.kind==='field') tintField(element)
    else tintEditable(element,start,text.length)
    return true
  } finally {
    if(previouslyFocused instanceof HTMLElement && previouslyFocused!==element && previouslyFocused.isConnected) previouslyFocused.focus({preventScroll:true})
  }
}
