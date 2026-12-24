// =============================================================================
// readers — per-panelId reader registries (Requirements §5.1, "Registries to
// follow": the `registerEditorSave` idiom).
//
// A panel component registers a synchronous reader on mount and unregisters
// on unmount; its contributor reads through the registry at the key press. The
// readers hand back plain facts about the live instance (Monaco, PdfViewer,
// the kanban's selected card, the pinned search's chosen row) so nothing in a
// contributor reaches into a React tree or scrapes panel DOM for state.
// =============================================================================

import type { CardComment } from '../../shared/boards'
import type { WorkspaceSearchHit } from '../../shared/workspaceSearch'
import type { ResolvedTranscript } from '../../shared/media/transcript'

export interface ReaderRegistry<T> {
  register(panelId: string, read: () => T): void
  unregister(panelId: string): void
  read(panelId: string): T | undefined
  has(panelId: string): boolean
}

export function createReaderRegistry<T>(): ReaderRegistry<T> {
  const readers = new Map<string, () => T>()
  return {
    register(panelId, read) { readers.set(panelId, read) },
    unregister(panelId) { readers.delete(panelId) },
    read(panelId) { return readers.get(panelId)?.() },
    has(panelId) { return readers.has(panelId) },
  }
}

// -----------------------------------------------------------------------------
// Editor (REQ-012, REQ-013)
// -----------------------------------------------------------------------------

export interface EditorRange { startLine: number; startColumn: number; endLine: number; endColumn: number }

export interface EditorSelectionRead {
  /** Absolute file path, or null for an untitled buffer. */
  filePath: string | null
  /** Monaco language id of the model (`markdown`, `typescript`, …). */
  languageId: string
  mode: 'source' | 'preview'
  /** Primary cursor position, 1-based. Null when no model is mounted. */
  cursor: { line: number; column: number } | null
  /** Primary selection when non-empty (1-based range plus its text), else null. */
  selection: { range: EditorRange; text: string } | null
  /** The model's lines (for the markdown heading scan). */
  lines: () => string[]
  /** The rendered markdown container while in preview mode. */
  previewContainer: HTMLElement | null
  /** Enclosing symbols, outermost first, from the language's Monaco worker;
   *  null when the language has no symbol provider. */
  enclosingSymbols: ((line: number, column: number) => Promise<string[]>) | null
}

export const editorSelectionReaders = createReaderRegistry<EditorSelectionRead>()

// -----------------------------------------------------------------------------
// Kanban (REQ-010)
// -----------------------------------------------------------------------------

export interface KanbanSelectionRead {
  /** The selected card id (clicked, keyboard-selected or opened), or null. */
  selected: string | null
  /** The card whose detail pane is open, or null. Arrow keys move `selected`
   *  without touching this, so the two can differ (GAP-001). */
  opened: string | null
  /** The opened card's comments when its detail pane is showing, else null. */
  comments: CardComment[] | null
}

export const kanbanSelectionReaders = createReaderRegistry<KanbanSelectionRead>()

// -----------------------------------------------------------------------------
// Document (REQ-016)
// -----------------------------------------------------------------------------

export interface DocumentPageRead {
  page: number
  /** The type the panel detected from the bytes and is rendering (GAP-015).
   *  DocumentPanel registers this reader for every rendered type, so a stale
   *  record never decides the capture. */
  documentType?: 'pdf' | 'docx' | 'image' | 'video' | 'audio'
}

export const documentPageReaders = createReaderRegistry<DocumentPageRead>()

// -----------------------------------------------------------------------------
// Pinned search (REQ-020)
// -----------------------------------------------------------------------------

export interface SearchChoiceRead {
  /** The highlighted result, or null when there are no results. */
  hit: WorkspaceSearchHit | null
  /** True only after the user clicked a row or moved to one with the arrow
   *  keys; false on the default first-row highlight and after a new search. */
  userChosen: boolean
  /** The mode of the result set the surface is showing (GAP-029); the panel
   *  record's `search.mode` is the fallback. */
  mode?: 'ranked' | 'text'
  /** Text mode: the 1-based column of the line's first match (GAP-008). */
  column?: number
}

export const searchChoiceReaders = createReaderRegistry<SearchChoiceRead>()

// -----------------------------------------------------------------------------
// Video Support (REQ-029): the moment a media panel is at
// -----------------------------------------------------------------------------

export interface MediaMomentRead {
  media: 'video' | 'audio'
  time: number
  playing: boolean
  duration: number | null
  /** The transcript in use, its path relative to the workspace; null when none or unusable. */
  transcript: (ResolvedTranscript & { relativePath: string }) | null
  transcriptStatus?: 'none' | 'unusable'
}

export const mediaMomentReaders = createReaderRegistry<MediaMomentRead>()
