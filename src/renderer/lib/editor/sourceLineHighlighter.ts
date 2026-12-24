import type * as Monaco from 'monaco-editor'

type SourceEditor = Pick<Monaco.editor.IStandaloneCodeEditor, 'getModel' | 'createDecorationsCollection'>

export function createSourceLineHighlighter() {
  let decorations: Monaco.editor.IEditorDecorationsCollection | null = null
  let applyTimer: ReturnType<typeof setTimeout> | null = null
  let clearTimer: ReturnType<typeof setTimeout> | null = null

  const cancelTimers = () => {
    if (applyTimer) clearTimeout(applyTimer)
    if (clearTimer) clearTimeout(clearTimer)
    applyTimer = null
    clearTimer = null
  }

  return {
    highlight(editor: SourceEditor, lineNumber: number): void {
      const model = editor.getModel()
      if (!model || model.isDisposed() || lineNumber < 1 || lineNumber > model.getLineCount()) return
      cancelTimers()
      decorations?.clear()
      applyTimer = setTimeout(() => {
        decorations ??= editor.createDecorationsCollection()
        decorations.set([{
          range: {
            startLineNumber: lineNumber,
            startColumn: 1,
            endLineNumber: lineNumber,
            endColumn: model.getLineMaxColumn(lineNumber),
          },
          options: { isWholeLine: true, className: 'cate-outline-target-line' },
        }])
        applyTimer = null
        clearTimer = setTimeout(() => {
          decorations?.clear()
          clearTimer = null
        }, 2200)
      }, 0)
    },
    dispose(): void {
      cancelTimers()
      decorations?.clear()
      decorations = null
    },
  }
}
