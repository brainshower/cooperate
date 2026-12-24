// =============================================================================
// Ask for an immediate session save, without importing the autosave (which
// imports the app store, so the store's slices can't import it back).
//
// A remote workspace reaches the saved session only through it: the autosave's
// idle debounce keeps waiting while connect statuses arrive, so a window reloaded
// a second after connecting would restore without the workspace. The connect
// asks for a save as soon as the workspace holds its connection.
// =============================================================================

let saveNow: () => void = () => {}

/** Installed by setupAutoSave. */
export function setSessionSaveNow(fn: () => void): () => void {
  saveNow = fn
  return () => { if (saveNow === fn) saveNow = () => {} }
}

/** Save the session now (skipped while a restore is hydrating). */
export function requestSessionSaveNow(): void {
  saveNow()
}
