import { useSettingsStore } from '../stores/settingsStore'

const EDITOR_DEFAULT_FONT_FAMILY = 'Menlo, Monaco, "Courier New", monospace'
const EDITOR_DEFAULT_FONT_SIZE = 12

/** Keep the default stack after a saved family, including an absent family.
 * Chromium/Monaco can then render the default without rewriting the setting. */
export function resolveEditorFontFamily(setting: string): string {
  return setting.trim() ? `${setting.trim()}, ${EDITOR_DEFAULT_FONT_FAMILY}` : EDITOR_DEFAULT_FONT_FAMILY
}

interface EditorFontSettings { editorFontFamily: string; editorFontSize: number }
interface EditorFontTarget { updateOptions(options: { fontFamily?: string; fontSize?: number }): void }

/** The Monaco font options for the chosen editor typeface and size. */
export function editorFontOptions(settings: EditorFontSettings): { fontFamily: string; fontSize: number } {
  return {
    fontFamily: resolveEditorFontFamily(settings.editorFontFamily),
    fontSize: settings.editorFontSize || EDITOR_DEFAULT_FONT_SIZE,
  }
}

/** Sends later editor font changes to the given editors, wherever the panel sits
 *  (a tab, a split or the canvas). `remeasure` runs after a typeface change,
 *  because cached glyph metrics belong to the old face. Returns the unsubscribe. */
export function followEditorFont(
  editors: () => Array<EditorFontTarget | null>,
  remeasure: () => void,
): () => void {
  return useSettingsStore.subscribe((state, prev) => {
    if (state.editorFontSize !== prev.editorFontSize) {
      const { fontSize } = editorFontOptions(state)
      for (const editor of editors()) editor?.updateOptions({ fontSize })
    }
    if (state.editorFontFamily !== prev.editorFontFamily) {
      const fontFamily = resolveEditorFontFamily(state.editorFontFamily)
      for (const editor of editors()) editor?.updateOptions({ fontFamily })
      remeasure()
    }
  })
}
