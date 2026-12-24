import { getActiveEditorPanelId } from './editorSaveRegistry'

export interface DisposableLike { dispose: () => void }
export interface ActiveEditorModelLike {
  getLineCount: () => number
  getLineContent: (lineNumber: number) => string
  isDisposed?: () => boolean
  onDidChangeLanguage?: (listener: () => void) => DisposableLike
}
export interface EditorSelectionLike { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }
export interface ActiveEditorLike {
  hasTextFocus?: () => boolean
  getSelection?: () => EditorSelectionLike | null
  getRawOptions?: () => { readOnly?: boolean; domReadOnly?: boolean }
  pushUndoStop?: () => boolean
  executeEdits?: (source: string, edits: { range: EditorSelectionLike; text: string; forceMoveMarkers: boolean }[]) => boolean
  createDecorationsCollection?: (decorations: { range: EditorSelectionLike; options: { inlineClassName: string } }[]) => { clear(): void }
  getModel: () => ActiveEditorModelLike | null
  getPosition?: () => { lineNumber: number } | null
  isDisposed?: () => boolean
  onDidChangeCursorPosition: (listener: (event: { position: { lineNumber: number } }) => void) => DisposableLike
  onDidChangeModelContent: (listener: () => void) => DisposableLike
  revealLineInCenter: (lineNumber: number) => void
  setPosition: (position: { lineNumber: number; column: number }) => void
  focus: () => void
}
export interface ActiveEditorEntry {
  workspaceId: string
  panelId: string
  editor: ActiveEditorLike
  model: ActiveEditorModelLike | null
  filePath?: string
  toggleMarkdownPreview?: () => void
  markdownPreview: boolean
  scrollPreviewToHeading?: (headingText: string, occurrenceIndex?: number) => void
  highlightSourceLine?: (lineNumber: number) => void
}
export interface ActiveEditorSnapshot {
  panelId: string | null
  editor: ActiveEditorLike | null
  model: ActiveEditorModelLike | null
  filePath?: string
  markdownPreview: boolean
  scrollPreviewToHeading?: (headingText: string, occurrenceIndex?: number) => void
  highlightSourceLine?: (lineNumber: number) => void
}

const entries = new Map<string, Map<string, ActiveEditorEntry>>()
const listeners = new Map<string, Set<() => void>>()

function workspaceEntries(workspaceId: string): Map<string, ActiveEditorEntry> {
  let workspace = entries.get(workspaceId)
  if (!workspace) { workspace = new Map(); entries.set(workspaceId, workspace) }
  return workspace
}
function notify(workspaceId: string): void { for (const listener of listeners.get(workspaceId) ?? []) listener() }
function safeModel(editor: ActiveEditorLike): ActiveEditorModelLike | null {
  if (editor.isDisposed?.()) return null
  const model = editor.getModel()
  return model?.isDisposed?.() ? null : model
}
function emptySnapshot(): ActiveEditorSnapshot { return { panelId: null, editor: null, model: null, markdownPreview: false } }

export function registerActiveEditor(workspaceId: string, panelId: string, editor: ActiveEditorLike): void {
  const previous = entries.get(workspaceId)?.get(panelId)
  workspaceEntries(workspaceId).set(panelId, {
    workspaceId, panelId, editor, model: safeModel(editor), filePath: previous?.filePath,
    markdownPreview: previous?.markdownPreview ?? false,
    scrollPreviewToHeading: previous?.scrollPreviewToHeading,
    highlightSourceLine: previous?.highlightSourceLine,
  })
  notify(workspaceId)
}
export function updateActiveEditorModel(workspaceId: string, panelId: string): void {
  const entry = entries.get(workspaceId)?.get(panelId)
  if (!entry) return
  entry.model = safeModel(entry.editor)
  notify(workspaceId)
}
export function updateActiveEditorPreview(workspaceId: string, panelId: string, preview: {
  toggleMarkdownPreview?: () => void
  markdownPreview: boolean
  filePath?: string
  scrollPreviewToHeading?: (headingText: string, occurrenceIndex?: number) => void
  highlightSourceLine?: (lineNumber: number) => void
}): void {
  const entry = entries.get(workspaceId)?.get(panelId)
  if (!entry) return
  Object.assign(entry, preview)
  notify(workspaceId)
}
/** A mounted editor carries the current heading across the mode change. */
export function getMarkdownPreviewToggle(workspaceId: string, panelId: string): (() => void) | undefined {
  return entries.get(workspaceId)?.get(panelId)?.toggleMarkdownPreview
}

export function unregisterActiveEditor(workspaceId: string, panelId: string): void {
  const workspace = entries.get(workspaceId)
  if (!workspace) return
  workspace.delete(panelId)
  if (workspace.size === 0) entries.delete(workspaceId)
  notify(workspaceId)
}
function snapshotFromEntry(entry: ActiveEditorEntry | null): ActiveEditorSnapshot {
  if (!entry || entry.editor.isDisposed?.()) return emptySnapshot()
  const model = safeModel(entry.editor)
  if (!model) return emptySnapshot()
  entry.model = model
  return {
    panelId: entry.panelId, editor: entry.editor, model, filePath: entry.filePath,
    markdownPreview: entry.markdownPreview, scrollPreviewToHeading: entry.scrollPreviewToHeading,
    highlightSourceLine: entry.highlightSourceLine,
  }
}
export function getActiveEditorSnapshot(workspaceId: string): ActiveEditorSnapshot {
  const panelId = getActiveEditorPanelId()
  return snapshotFromEntry(panelId ? entries.get(workspaceId)?.get(panelId) ?? null : null)
}
export function getEditorSnapshotForPanel(workspaceId: string, panelId: string): ActiveEditorSnapshot {
  return snapshotFromEntry(entries.get(workspaceId)?.get(panelId) ?? null)
}
export function getEditorSnapshotForPath(workspaceId: string, filePath: string): ActiveEditorSnapshot {
  const entry = [...(entries.get(workspaceId)?.values() ?? [])].find((candidate) => candidate.filePath === filePath) ?? null
  return snapshotFromEntry(entry)
}
export function subscribeActiveEditor(workspaceId: string, listener: () => void): () => void {
  let workspaceListeners = listeners.get(workspaceId)
  if (!workspaceListeners) { workspaceListeners = new Set(); listeners.set(workspaceId, workspaceListeners) }
  workspaceListeners.add(listener)
  return () => {
    workspaceListeners?.delete(listener)
    if (workspaceListeners?.size === 0) listeners.delete(workspaceId)
  }
}
export function clearActiveEditorRegistryForTests(): void { entries.clear(); listeners.clear() }
