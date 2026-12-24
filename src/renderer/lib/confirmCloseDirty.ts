// =============================================================================
// confirmCloseDirty — shared helper that prompts the user via the native
// unsaved-changes dialog when closing editor panels with pending changes.
// Returns true if the close should proceed.
//
// confirmCloseUnsavedElsewhere (Always-On Server Fixes REQ-017, GAP-039): the
// same question when another screen of a joined (or served) workspace still has
// unsaved edits in an editor closing here. Closing it here closes it on every
// screen, so the edits there would be lost: Close Anyway, or Cancel (the panel
// stays open everywhere). Nothing known (an older server or screen): no question.
// =============================================================================

import type { PanelState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import log from './logger'
import { saveEditor } from './editor/editorSaveRegistry'
import { withoutDirtyMark } from './editor/dirtyMark'

export async function confirmCloseDirtyPanels(
  panels: Array<PanelState | undefined>,
): Promise<boolean> {
  const dirty = panels.filter(
    (p): p is PanelState => !!p && p.type === 'editor' && !!p.isDirty,
  )
  if (dirty.length === 0) return true
  if (!window.electronAPI?.confirmUnsavedChanges) return true

  // One file is named; several are counted, and main words the sentence.
  const fileName = dirty.length === 1 ? withoutDirtyMark(dirty[0].title).trim() : undefined

  const filePath = dirty.length === 1 ? dirty[0].filePath : undefined

  const choice = await window.electronAPI.confirmUnsavedChanges({
    ...(fileName !== undefined ? { fileName } : { fileCount: dirty.length }),
    multiple: dirty.length > 1,
    filePath,
  })
  if (choice === 'cancel') return false
  if (choice === 'save') {
    for (const p of dirty) {
      let result: Awaited<ReturnType<typeof saveEditor>> = 'no-handler'
      try { result = await saveEditor(p.id) } catch { /* treat as no-handler */ }
      // Only an explicit Save-As cancellation aborts the close. `no-handler`
      // means the panel isn't currently mounted (e.g. an inactive tab in a
      // dock stack) — we can't save it from here, but aborting would leave
      // the user with no way to proceed. Pre-existing limitation: that
      // tab's content is lost if the user picks "Save".
      if (result === 'cancelled') return false
    }
  }
  return true
}

/** The editors among `panels` another screen of `workspaceId` has unsaved edits in:
 *  asks whether to close them anyway. Returns true if the close should proceed. */
export async function confirmCloseUnsavedElsewhere(
  workspaceId: string,
  panels: Array<PanelState | undefined>,
): Promise<boolean> {
  const editors = panels.filter((p): p is PanelState => !!p && p.type === 'editor')
  if (editors.length === 0) return true
  const rootPath = useAppStore.getState().getWorkspace(workspaceId)?.rootPath
  const ask = window.electronAPI?.controlUnsavedElsewhere
  if (!rootPath || !ask || !window.electronAPI?.confirmUnsavedChanges) return true
  let found: Array<{ name: string; panelIds: string[] }> = []
  try {
    found = await ask(rootPath, editors.map(p => p.id))
  } catch (error) {
    // Not known: as before, no question.
    log.warn('[unsaved] asking which screens have unsaved edits failed: %s', error)
    return true
  }
  const held = new Set(found.flatMap(screen => screen.panelIds))
  const closing = editors.filter(p => held.has(p.id))
  if (closing.length === 0) return true
  const screens = [...new Set(found.filter(screen => screen.panelIds.length > 0).map(screen => screen.name))]
  const choice = await window.electronAPI.confirmUnsavedChanges({
    ...(closing.length === 1 ? { fileName: withoutDirtyMark(closing[0].title).trim() } : { fileCount: closing.length }),
    multiple: closing.length > 1,
    elsewhere: { screens },
  })
  return choice === 'discard'
}
