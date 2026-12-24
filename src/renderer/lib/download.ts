// =============================================================================
// Download… from a window (Remote Works Like Local REQ-041; Build Spec C-52).
//
// Main runs the transfer and says only what the window shows: "Downloading {file}…"
// with Cancel once it has taken ~2 s, "Downloaded {file}." when it then finishes,
// "Couldn't download {file}. {server} stopped answering." when it fails.
// =============================================================================

import { t } from '../../shared/i18n'
import type { FileDownloadState } from '../../shared/types'
import { LINKED_NOTICE_HOLD_MS } from '../ui/TransientNotice'
import { showTransientNotice, useTransientNoticeStore } from '../ui/transientNoticeStore'

let listening = false
/** The notice each download under way shows, so its end replaces only its own. */
const shownFor = new Map<string, number>()

function failedText(state: FileDownloadState): string {
  if (state.cause === 'here') return t('workspace:download.failedHere', { file: state.file })
  return state.server
    ? t('workspace:download.failed', { file: state.file, server: state.server })
    : t('workspace:download.failedPlain', { file: state.file })
}

/** What one state from main shows (exported for its tests). */
export function showDownloadState(state: FileDownloadState): void {
  const notices = useTransientNoticeStore.getState()
  const remember = () => { const current = useTransientNoticeStore.getState().notice; if (current) shownFor.set(state.id, current.id) }
  if (state.phase === 'progress') {
    const lead = t('workspace:download.progress', { file: state.file })
    showTransientNotice({
      state: 'progress', lead, leadName: state.file, text: lead, holdUntilCleared: true,
      action: { label: t('workspace:download.cancel'), run: () => { void window.electronAPI.fileDownloadCancel(state.id) } },
    })
    remember()
    return
  }
  const own = shownFor.get(state.id)
  shownFor.delete(state.id)
  if (state.phase === 'done') {
    // Shown only in place of its own "Downloading" notice (gone once cancelled or replaced).
    if (own === undefined || notices.notice?.id !== own) return
    const lead = t('workspace:download.done', { file: state.file })
    showTransientNotice({ state: 'success', icon: 'check', lead, leadName: state.file, text: lead })
    return
  }
  const lead = failedText(state)
  showTransientNotice({ state: 'error', lead, leadName: state.file, text: lead, holdMs: LINKED_NOTICE_HOLD_MS })
}

/** Download… of a file of a workspace on another computer, to a place this computer's save dialog picks. */
export async function downloadToThisComputer(locator: string, workspaceId: string | undefined): Promise<void> {
  if (!listening) {
    listening = true
    window.electronAPI.onFileDownloadState(showDownloadState)
  }
  await window.electronAPI.fileDownload(locator, workspaceId)
}
