// =============================================================================
// What the user does to an artifact from a menu (REQ-019 – REQ-022, REQ-024;
// Build Spec C-17, C-18): rename, Keep in workspace… / Move…, Export HTML…,
// Delete…, Open its chat. The viewer's ⋯ menu and the Navigator's right-click
// menu both run these, so they behave the same. A refusal or failure shows one
// transient notice saying why; a success shows none.
// =============================================================================

import type { ArtifactActionErrorCode } from '../../shared/artifacts'
import type { AppKey } from '../../shared/i18n'
import { t } from '../../shared/i18n'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'
import { openCreatorChat } from './creatorChat'
import { joinedWorkspace, pickJoinedFolder } from '../lib/workspace/keepFolder'

export interface ArtifactActionTarget {
  workspaceId: string
  id: string
  label: string
  /** Workspace-relative folder. */
  folder: string
  kept: boolean
  creatorChat: string | null
}

const REASONS: Record<ArtifactActionErrorCode, AppKey> = {
  'outside-workspace': 'panels:artifact.notice.outsideWorkspace',
  'workspace-root': 'panels:artifact.notice.workspaceRoot',
  'inside-cate': 'panels:artifact.notice.insideCate',
  'not-empty': 'panels:artifact.notice.notEmpty',
  'not-a-folder': 'panels:artifact.notice.notAFolder',
  'same-folder': 'panels:artifact.notice.sameFolder',
  'inside-itself': 'panels:artifact.notice.insideItself',
  'other-artifact': 'panels:artifact.notice.otherArtifact',
  'not-found': 'panels:artifact.notice.notFound',
  'invalid-label': 'panels:artifact.notice.invalidLabel',
  'move-failed': 'panels:artifact.notice.moveFailed',
  'export-failed': 'panels:artifact.notice.exportFailed',
  'delete-failed': 'panels:artifact.notice.deleteFailed',
  'bad-args': 'panels:artifact.notice.badArgs',
}

/** The one notice a refused or failed action shows. */
export function showArtifactNotice(lead: AppKey, reason: AppKey): void {
  const [leadText, reasonText] = [t(lead), t(reason)]
  showTransientNotice({ state: 'error', lead: leadText, what: reasonText, text: noticeText(leadText, reasonText) })
}


/** Runs `request`; anything but success becomes one notice. */
async function attempt<T extends { ok: boolean; code?: ArtifactActionErrorCode }>(lead: AppKey, fallback: ArtifactActionErrorCode, request: () => Promise<T>): Promise<T | null> {
  let code = fallback
  try {
    const result = await request()
    if (result.ok) return result
    if (result.code && REASONS[result.code]) code = result.code
  } catch { /* the fallback reason says what failed */ }
  showArtifactNotice(lead, REASONS[code])
  return null
}

/** Rename (REQ-019). An empty label is refused and the old one stays. */
export async function renameArtifact(target: ArtifactActionTarget, label: string): Promise<boolean> {
  const next = label.trim()
  if (next === target.label) return true
  return !!await attempt('panels:artifact.notice.renameLead', 'invalid-label',
    () => window.electronAPI.artifactRename({ workspaceId: target.workspaceId, artifactId: target.id, label: next }))
}

/** Keep in workspace… / Move… (REQ-020): the main process opens the folder
 *  picker in `<workspace>/artifacts/`; cancelling it changes nothing. In a joined
 *  workspace CoOperate's folder browser chooses the server's folder (REQ-036). */
export async function relocateArtifact(target: ArtifactActionTarget): Promise<boolean> {
  if (joinedWorkspace(target.workspaceId)) {
    const folder = await pickJoinedFolder(target.workspaceId, 'artifacts')
    return folder ? relocateArtifactTo(target, folder) : false
  }
  let destination: string | null
  try { destination = await window.electronAPI.artifactPickFolder({ workspaceId: target.workspaceId, artifactId: target.id }) }
  catch { showArtifactNotice('panels:artifact.notice.keepLead', REASONS['move-failed']); return false }
  if (!destination) return false
  const chosen = destination
  return !!await attempt('panels:artifact.notice.keepLead', 'move-failed',
    () => window.electronAPI.artifactRelocate({ workspaceId: target.workspaceId, artifactId: target.id, destination: chosen }))
}

/** Files a dragged artifact into a folder, or moves a kept one: `destination`
 *  is its new folder, relative to the workspace. A refusal shows its notice. */
export async function relocateArtifactTo(target: ArtifactActionTarget, destination: string): Promise<boolean> {
  return !!await attempt('panels:artifact.notice.keepLead', 'move-failed',
    () => window.electronAPI.artifactRelocate({ workspaceId: target.workspaceId, artifactId: target.id, destination }))
}

/** Export HTML… (REQ-022.5): the main process asks where and writes the file. */
export async function exportArtifactHtml(target: ArtifactActionTarget): Promise<boolean> {
  const result = await attempt('panels:artifact.notice.exportLead', 'export-failed',
    () => window.electronAPI.artifactExportHtml({ workspaceId: target.workspaceId, artifactId: target.id }))
  return !!result && !('canceled' in result)
}

/** What the delete confirmation says (C-18): the title names the artifact; a
 *  kept one adds that its folder is in the workspace and git can bring it back. */
export function deleteConfirmation(target: Pick<ArtifactActionTarget, 'label' | 'folder' | 'kept'>): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('panels:artifact.delete.title', { label: target.label }),
    body: target.kept ? t('panels:artifact.delete.kept', { folder: target.folder }) : t('panels:artifact.delete.scratch'),
    confirmLabel: t('panels:artifact.delete.confirm'),
  }
}

/** Delete… (REQ-021): only after the user confirms. */
export async function deleteArtifact(target: ArtifactActionTarget, confirm: (target: ArtifactActionTarget) => Promise<boolean>): Promise<boolean> {
  if (!await confirm(target)) return false
  const result = await attempt('panels:artifact.notice.deleteLead', 'delete-failed',
    () => window.electronAPI.artifactDelete({ workspaceId: target.workspaceId, artifactId: target.id }))
  // The artifact's file was already gone from its kept folder: the artifact is
  // deleted, and the folder, which holds only other files, is left as it was.
  if (result && 'folderLeft' in result && result.folderLeft) {
    const lead = t('panels:artifact.notice.deletedFolderLeftLead', { label: target.label })
    const what = t('panels:artifact.notice.deletedFolderLeft', { folder: target.folder })
    showTransientNotice({ state: 'warning', lead, what, text: noticeText(lead, what) })
  }
  return !!result
}

/** Open its chat (REQ-024): opens, focuses or reopens the creator chat. */
export async function openArtifactChat(target: ArtifactActionTarget): Promise<boolean> {
  const opened = await openCreatorChat({ workspaceId: target.workspaceId, artifactId: target.id, label: target.label, creatorChat: target.creatorChat })
  if (!opened) showArtifactNotice('panels:artifact.notice.openChatLead', 'panels:artifact.notice.chatGone')
  return opened
}

export interface ArtifactActionUi {
  /** Shows the delete confirmation; resolves true when the user confirms. */
  confirmDelete: (target: ArtifactActionTarget) => Promise<boolean>
  /** Starts renaming where the menu was used: a dialog in the viewer, the row's field in the Navigator. */
  beginRename: (target: ArtifactActionTarget) => void
}

/** The actions both menus share, by menu id. Ids a menu handles itself (Open,
 *  Reload, Open source) and a dismissed menu (null) do nothing here. */
export async function runArtifactAction(action: string | null, target: ArtifactActionTarget, ui: ArtifactActionUi): Promise<void> {
  switch (action) {
    case 'open-chat': await openArtifactChat(target); return
    case 'rename': ui.beginRename(target); return
    case 'relocate': await relocateArtifact(target); return
    case 'export-html': await exportArtifactHtml(target); return
    case 'delete': await deleteArtifact(target, ui.confirmDelete); return
  }
}
