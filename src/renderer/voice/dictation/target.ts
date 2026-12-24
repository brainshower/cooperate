import { getActiveEditorSnapshot, type ActiveEditorLike, type ActiveEditorModelLike, type EditorSelectionLike } from '../../lib/editor/activeEditorRegistry'

export type DictationTarget =
  | { kind:'field'; element:HTMLInputElement | HTMLTextAreaElement; start:number; end:number }
  | { kind:'editable'; element:HTMLElement; range:Range }
  | { kind:'monaco'; workspaceId:string; panelId:string; editor:ActiveEditorLike; model:ActiveEditorModelLike; selection:EditorSelectionLike }
export function editableField(element: Element | null): element is HTMLInputElement | HTMLTextAreaElement {
  return (element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && ['text','search','email','url','tel','password'].includes(element.type)))
    && !element.readOnly && !element.disabled && !element.matches(':disabled') && element.selectionStart !== null
}
export function contentEditable(element: HTMLElement): boolean {
  const owner=element.closest('[contenteditable]')
  return element.isContentEditable || !!owner && owner.getAttribute('contenteditable') !== 'false'
}
/** Called in the key's own task, before opening UI or awaiting microphone access. */
export function captureDictationTarget(options: { workspaceId:string; terminalFocused?:boolean; guestFocused?:boolean }): DictationTarget | null {
  if (options.terminalFocused || options.guestFocused) return null
  const active=document.activeElement
  if (active?.closest('.xterm, .xterm-helper-textarea, webview')) return null
  const snapshot=getActiveEditorSnapshot(options.workspaceId)
  if (snapshot?.editor?.hasTextFocus?.() && snapshot.model && snapshot.panelId && !snapshot.markdownPreview) {
    const editor=snapshot.editor, selection=editor.getSelection?.()
    if (!selection || editor.getRawOptions?.().readOnly || editor.getRawOptions?.().domReadOnly) return null
    return {kind:'monaco',workspaceId:options.workspaceId,panelId:snapshot.panelId,editor,model:snapshot.model,selection:{...selection}}
  }
  // Monaco's hidden textarea is never a native field fallback.
  if (active?.closest('.monaco-editor')) return null
  if (editableField(active)) return {kind:'field',element:active,start:active.selectionStart!,end:active.selectionEnd!}
  if (active instanceof HTMLElement && contentEditable(active)) {
    const element=(active.closest('[contenteditable]') as HTMLElement | null) ?? active
    const selection=document.getSelection()
    if (!selection?.rangeCount) return null
    const range=selection.getRangeAt(0)
    if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return null
    return {kind:'editable',element,range:range.cloneRange()}
  }
  return null
}
