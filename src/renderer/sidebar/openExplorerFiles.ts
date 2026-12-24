// Open files from Files (click, Return, the menu): a file that's already open
// is brought into view; the rest open where placementForOpen says. On a canvas
// only the anchor file goes through the numbered placement spots; the others
// follow it as a group.
import { refuseWhileWatching } from '../lib/workspace/workspaceControl'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { findFilePanel } from '../lib/fs/filePanelLookup'
import { revealPanel } from '../lib/workspace/panelReveal'
import { placementForOpen, type OpenWhere } from '../lib/workspace/openPlacement'
import { isPresentationFile, openPresentationFile } from '../lib/fs/presentationFiles'
import { normalizeUrl } from '../panels/browserUrl'
import { useAppStore } from '../stores/appStore'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'

const EXTERNAL_DOCUMENTS = new Set(['xlsx', 'xls', 'ods', 'odt', 'doc', 'odp', 'epub'])

export function opensInDefaultApp(extension: string): boolean {
  return EXTERNAL_DOCUMENTS.has(extension.toLowerCase())
}

export async function openExplorerFileInDefaultApp(workspaceId: string, filePath: string): Promise<void> {
  try {
    await window.electronAPI.shellOpenPath(filePath, workspaceId, true)
  } catch (error) {
    const lead = t('workspace:fileExplorer.openInDefaultAppFailed')
    const what = shownText(String(error instanceof Error ? error.message : error))
    showTransientNotice({ state: 'error', lead, what, text: noticeText(lead, what) })
  }
}

export async function openExplorerFileInBrowser(workspaceId: string, filePath: string, where: 'canvas' | 'tab'): Promise<void> {
  // Always-On Server REQ-020 AC2: nothing new opens while another screen is in control (the strip nudges).
  if (refuseWhileWatching(workspaceId)) return
  const placement = placementForOpen(workspaceId, where)
  if (where === 'canvas') {
    if (placement.target !== 'canvas' || !placement.canvasPanelId) return
    if (!await revealPanel(workspaceId, placement.canvasPanelId)) return
  }
  useAppStore.getState().createBrowser(workspaceId, normalizeUrl(filePath), undefined, placement)
}

export async function openExplorerFiles(
  workspaceId: string,
  filePaths: string[],
  where: OpenWhere | 'dock' = 'auto',
): Promise<void> {
  // PPTX Presentations REQ-013: decks open in the default app, never in a panel.
  const all = [...new Set(filePaths)]
  for (const deck of all.filter(isPresentationFile)) void openPresentationFile(deck, workspaceId)
  const unique = all.filter(file => !isPresentationFile(file))
  if (unique.length === 0) return
  const files = unique.filter(file => !findFilePanel(workspaceId, file))
  if (files.length === 0) {
    const open = findFilePanel(workspaceId, unique[0])
    if (open) await revealPanel(workspaceId, open, { retry: true })
    return
  }
  if (refuseWhileWatching(workspaceId)) return
  const placement = placementForOpen(workspaceId, where === 'dock' ? 'tab' : where)
  if (placement.target !== 'canvas') {
    for (const filePath of files) openFileAsPanel(workspaceId, filePath, undefined, placement)
    return
  }
  const canvasPanelId = placement.canvasPanelId
  if (!canvasPanelId || !await revealPanel(workspaceId, canvasPanelId)) return
  openFileAsPanel(workspaceId, files[0], undefined, {
    target: 'canvas',
    canvasPanelId,
    ...(files.length > 1 ? { onPlaced: (anchorPanelId: string) => {
      for (const filePath of files.slice(1)) {
        openFileAsPanel(workspaceId, filePath, undefined, {
          target: 'canvas', canvasPanelId, focus: false, placementGroupId: anchorPanelId,
        })
      }
    } } : {}),
  })
}
