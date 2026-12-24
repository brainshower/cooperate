// The test copy's answered system dialogs — a driver copy reaches what follows a dialog
// without showing the computer's real folders (INV-08)
// Test Plan: none — the E2E hook that lets the Design Gaps register's dialog-gated states be reached; not a plan row.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const real = vi.hoisted(() => ({
  open: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
  save: vi.fn(async () => ({ canceled: true, filePath: undefined as string | undefined })),
}))
vi.mock('electron', () => ({ dialog: { showOpenDialog: real.open, showSaveDialog: real.save } }))

import { dialog } from 'electron'
import { installDialogAnswers, setDialogAnswer } from './e2eDialogAnswers'

installDialogAnswers()

beforeEach(() => {
  real.open.mockClear()
  real.save.mockClear()
  setDialogAnswer({ open: null, save: null })
})

describe('answered dialogs', () => {
  it('the next open and save dialogs take the set paths once; the real dialog is not shown', async () => {
    setDialogAnswer({ open: ['/copy/home/folder'], save: '/copy/home/Downloads/notes.md' })
    await expect(dialog.showOpenDialog({ properties: ['openDirectory'] })).resolves.toStrictEqual({ canceled: false, filePaths: ['/copy/home/folder'] })
    await expect(dialog.showSaveDialog({})).resolves.toStrictEqual({ canceled: false, filePath: '/copy/home/Downloads/notes.md' })
    expect(real.open).not.toHaveBeenCalled()
    expect(real.save).not.toHaveBeenCalled()
  })

  it('with no answer set, or once one is used, the real dialog shows', async () => {
    setDialogAnswer({ open: ['/copy/home/folder'] })
    await dialog.showOpenDialog({})
    await dialog.showOpenDialog({})
    await dialog.showSaveDialog({})
    expect(real.open).toHaveBeenCalledOnce()
    expect(real.save).toHaveBeenCalledOnce()
  })
})
