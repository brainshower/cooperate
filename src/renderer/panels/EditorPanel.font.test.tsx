// =============================================================================
// EditorPanel — the chosen editor typeface and size reach Monaco when an editor
// is created and live through updateOptions, whether the panel is in a tab or on
// the canvas. Monaco can't load under the unit-test bundler, so the panel's font
// wiring lives in lib/editorFont and the panel source is checked to use it.
// =============================================================================

import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { editorFontOptions, followEditorFont } from '../lib/editorFont'
import { useSettingsStore } from '../stores/settingsStore'

const DEFAULT_STACK = 'Menlo, Monaco, "Courier New", monospace'
let previous: ReturnType<typeof useSettingsStore.getState>

beforeEach(() => { previous = useSettingsStore.getState() })
afterEach(() => {
  useSettingsStore.setState({
    editorFontFamily: previous.editorFontFamily, editorFontSize: previous.editorFontSize,
  })
})

test('phase17 T-I-168 a new editor is created with the chosen family and size, and the defaults without one', () => {
  expect(editorFontOptions({ editorFontFamily: 'Fira Code', editorFontSize: 16 }))
    .toStrictEqual({ fontFamily: `Fira Code, ${DEFAULT_STACK}`, fontSize: 16 })
  expect(editorFontOptions({ editorFontFamily: '', editorFontSize: 0 }))
    .toStrictEqual({ fontFamily: DEFAULT_STACK, fontSize: 12 })
})

test('phase17 T-I-168 Monaco gets the chosen family and size through updateOptions in a tab and on the canvas', () => {
  useSettingsStore.setState({ editorFontFamily: '', editorFontSize: 12 })
  const inTab = { updateOptions: vi.fn() }
  const onCanvas = { updateOptions: vi.fn() }
  const diffOnCanvas = { updateOptions: vi.fn() }
  const remeasure = vi.fn()
  const stops = [
    followEditorFont(() => [inTab, null], remeasure),
    followEditorFont(() => [onCanvas, diffOnCanvas], remeasure),
  ]
  try {
    useSettingsStore.setState({ editorFontSize: 20 })
    for (const editor of [inTab, onCanvas, diffOnCanvas]) {
      expect(editor.updateOptions).toHaveBeenLastCalledWith({ fontSize: 20 })
    }
    expect(remeasure).not.toHaveBeenCalled()
    // An unset size follows the editor's default, the same as when an editor is created.
    useSettingsStore.setState({ editorFontSize: 0 })
    expect(inTab.updateOptions).toHaveBeenLastCalledWith({ fontSize: editorFontOptions({ editorFontFamily: '', editorFontSize: 0 }).fontSize })
    expect(inTab.updateOptions).not.toHaveBeenLastCalledWith({ fontSize: 0 })

    useSettingsStore.setState({ editorFontFamily: 'JetBrains Mono' })
    for (const editor of [inTab, onCanvas, diffOnCanvas]) {
      expect(editor.updateOptions).toHaveBeenLastCalledWith({ fontFamily: `JetBrains Mono, ${DEFAULT_STACK}` })
    }
    expect(remeasure).toHaveBeenCalledTimes(2)

    useSettingsStore.setState({ editorFontFamily: '' })
    expect(inTab.updateOptions).toHaveBeenLastCalledWith({ fontFamily: DEFAULT_STACK })
  } finally {
    for (const stop of stops) stop()
  }
  useSettingsStore.setState({ editorFontSize: 24 })
  expect(inTab.updateOptions).not.toHaveBeenCalledWith({ fontSize: 24 })
})

test('phase17 T-I-168 EditorPanel creates every Monaco editor from the chosen font and follows changes', () => {
  const source = readFileSync('src/renderer/panels/EditorPanel.tsx', 'utf8')
  expect(source.match(/editorFontOptions\(useSettingsStore\.getState\(\)\)/g)).toHaveLength(2)
  expect(source.match(/monaco\.editor\.create(?:DiffEditor)?\(/g)?.length).toBe(3)
  expect(source).toMatch(/followEditorFont\(\s*\(\) => \[editorRef\.current, diffEditorRef\.current\]/)
  // The font never depends on where the panel sits.
  expect(source).not.toMatch(/fontSize:[^,\n]*(zoomLevel|renderScale|onCanvas)/)
})
