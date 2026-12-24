import type { editor } from 'monaco-editor'

export const EDITOR_WHEEL_SURFACE = '[data-editor-wheel-surface]'

const monacoSurfaces = new WeakMap<Element, editor.ICodeEditor[]>()

export function registerEditorWheelSurface(surface: HTMLElement, ...editors: editor.ICodeEditor[]): () => void {
  monacoSurfaces.set(surface, editors)
  return () => { monacoSurfaces.delete(surface) }
}

export function editorSurfaceOverflows(surface: HTMLElement): boolean {
  if (surface.hasAttribute('data-markdown-preview')) {
    return surface.scrollHeight > surface.clientHeight || surface.scrollWidth > surface.clientWidth
  }

  // Monaco scrolls a virtual viewport. Its DOM scroll dimensions do not
  // represent the document, even when the visible scrollbar can move.
  return monacoSurfaces.get(surface)?.some((editor) => {
    const { height, contentWidth } = editor.getLayoutInfo()
    return editor.getScrollHeight() > height || editor.getScrollWidth() > contentWidth
  }) ?? false
}
