// =============================================================================
// uiStateStore — transient, cosmetic UI placement (minimap position/size),
// persisted to `<userData>/ui-state.json` via ./jsonStateFile. Kept separate
// from settings.json so the user-facing settings file stays focused on
// preferences. Renderer reads it once on launch and writes single keys back.
// =============================================================================

import { ipcMain } from 'electron'
import { createJsonStateFile } from './jsonStateFile'
import { isPlainObject } from './jsonUtils'
import { DEFAULT_UI_STATE } from '../shared/types'
import type { UIState } from '../shared/types'
import { UI_STATE_CHANGED, UI_STATE_GET_ALL, UI_STATE_SET } from '../shared/ipc-channels'
import { broadcastToAllExcept, windowFromEvent } from './windowRegistry'

const CORNERS = new Set(['bottom-right', 'bottom-left', 'top-right', 'top-left'])

/** PDF Thumbnails REQ-008 AC1: a boolean and a finite width in [96, 2000], else the default. */
function normalizePdfThumbnailsLast(value: unknown, fallback: UIState['pdfThumbnailsLast']): UIState['pdfThumbnailsLast'] {
  if (!isPlainObject(value)) return fallback
  const { shown, width } = value as { shown?: unknown; width?: unknown }
  if (typeof shown !== 'boolean' || typeof width !== 'number' || !Number.isFinite(width) || width < 96 || width > 2000) return fallback
  return { shown, width }
}

export function normalizeUIState(parsed: unknown, defaults: UIState): UIState {
  const o = isPlainObject(parsed) ? parsed : {}
  const size = o.minimapSize as { w?: unknown; h?: unknown } | undefined
  return {
    pdfThumbnailsLast: normalizePdfThumbnailsLast(o.pdfThumbnailsLast, defaults.pdfThumbnailsLast),
    minimapCorner: CORNERS.has(o.minimapCorner as string) ? (o.minimapCorner as UIState['minimapCorner']) : defaults.minimapCorner,
    minimapButtonCorner: CORNERS.has(o.minimapButtonCorner as string) ? (o.minimapButtonCorner as UIState['minimapButtonCorner']) : defaults.minimapButtonCorner,
    minimapSize: size && typeof size.w === 'number' && typeof size.h === 'number'
      ? { w: size.w, h: size.h }
      : defaults.minimapSize,
  }
}

const store = createJsonStateFile<UIState>({
  filename: 'ui-state.json',
  defaults: DEFAULT_UI_STATE,
  normalize: normalizeUIState,
})

export function registerUIStateHandlers(): void {
  ipcMain.handle(UI_STATE_GET_ALL, async () => store.get())
  ipcMain.handle(UI_STATE_SET, async (event, key: keyof UIState, value: unknown) => {
    if (!(key in DEFAULT_UI_STATE)) return
    store.update((cur) => normalizeUIState({ ...cur, [key]: value }, DEFAULT_UI_STATE))
    // PDF Thumbnails REQ-008: the state is app-wide, so the other open windows take the new value
    // (each window reads the file once at launch).
    broadcastToAllExcept(windowFromEvent(event)?.id ?? -1, UI_STATE_CHANGED, key, store.get()[key])
  })
  // Keep the in-memory copy fresh if the file is hand-edited (no broadcast — the
  // values are read per-window on launch; a live reload isn't worth the wiring).
  store.startWatching(() => { /* read on demand */ })
}

/** Flush a pending debounced write synchronously (call on app quit). */
export function flushUIStateSync(): void {
  store.flushPendingWritesSync()
}
