import { create } from 'zustand'
import type { editor } from 'monaco-editor'

export const useSiblingViews = create(() => ({ shared: false, panels: [] as string[] }))

/** Sibling windows share a buffer within this app only. Never publish drafts
 * to another computer or echo incoming edits back into the originating model. */
export function shareEditor(instance: editor.IStandaloneCodeEditor, panel: string, refresh: () => unknown) {
  let applying = false
  const send = () => {
    const model = instance.getModel()
    if (model && !applying && useSiblingViews.getState().shared) {
      void window.electronAPI.workspaceView({ kind: 'editor', panel, content: model.getValue() })
    }
  }
  const stop = window.electronAPI.onViewEvent?.(event => {
    if (event.kind !== 'editor' || event.panel !== panel) return
    if (event.saved) { void refresh(); return }
    if (event.content === undefined) { send(); return }
    const model = instance.getModel()
    if (!model || model.getValue() === event.content) return
    const view = instance.saveViewState()
    applying = true
    try {
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: event.content }], () => null)
      if (view) instance.restoreViewState(view)
    } finally { applying = false }
  })
  const request = () => {
    if (instance.getModel()) void window.electronAPI.workspaceView?.({ kind: 'editor', panel })
  }
  request()
  const modelChange = instance.onDidChangeModel?.(request)
  return { changed: send, dispose() { stop?.(); modelChange?.dispose() } }
}
