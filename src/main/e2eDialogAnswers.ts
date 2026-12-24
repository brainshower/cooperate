// =============================================================================
// E2E only (CATE_E2E=1): the next system open or save dialog answered with a path
// the test copy was given (RUNTIME_E2E_FAULT `dialogAnswer`), so a driver copy can
// reach what follows a dialog (a chosen folder, a key file, a save place) without
// a system dialog that shows the computer's real folders (INV-08). Each answer is
// used once; with none set, the real dialog shows. A spec that sets its own
// stand-in dialog replaces this one.
// =============================================================================

import { dialog } from 'electron'

let openAnswer: string[] | null = null
let saveAnswer: string | null = null

/** The next open dialog's chosen paths and the next save dialog's path (null: none). */
export function setDialogAnswer(next: { open?: string[] | null; save?: string | null }): void {
  if (next.open !== undefined) openAnswer = next.open && next.open.length ? [...next.open] : null
  if (next.save !== undefined) saveAnswer = next.save || null
}

/** Once, in a test copy only. */
export function installDialogAnswers(): void {
  const realOpen = dialog.showOpenDialog.bind(dialog) as (...args: unknown[]) => Promise<Electron.OpenDialogReturnValue>
  const realSave = dialog.showSaveDialog.bind(dialog) as (...args: unknown[]) => Promise<Electron.SaveDialogReturnValue>
  dialog.showOpenDialog = (async (...args: unknown[]) => {
    if (!openAnswer) return realOpen(...args)
    const filePaths = openAnswer
    openAnswer = null
    return { canceled: false, filePaths }
  }) as typeof dialog.showOpenDialog
  dialog.showSaveDialog = (async (...args: unknown[]) => {
    if (!saveAnswer) return realSave(...args)
    const filePath = saveAnswer
    saveAnswer = null
    return { canceled: false, filePath }
  }) as typeof dialog.showSaveDialog
}
