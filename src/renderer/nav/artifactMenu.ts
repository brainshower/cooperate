// An artifact row's right-click menu in the Navigator (Build Spec C-14,
// REQ-025.4): Open, Open its chat — <chat title>, then Rename…, Keep in
// workspace… (Move… once kept; not while this screen only watches, REQ-036),
// then Delete…. Native, so the chat's title is part of the one label. The actions are the viewer ⋯ menu's own (REQ-022.6).
import type { ArtifactSummary } from '../../shared/artifacts'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { t } from '../../shared/i18n'
import { menuGroups } from '../artifacts/artifactMenu'
import { runArtifactAction, type ArtifactActionTarget, type ArtifactActionUi } from '../artifacts/artifactActions'
import { openArtifact } from '../artifacts/openArtifact'

export function artifactTarget(workspaceId: string, artifact: ArtifactSummary): ArtifactActionTarget {
  return { workspaceId, id: artifact.id, label: artifact.label, folder: artifact.folder, kept: artifact.kept, creatorChat: artifact.creatorChat }
}

/** `chatTitle` is the creator chat's title, or undefined when that chat is gone
 *  (or there never was one): Open its chat is then absent. A missing artifact
 *  (its folder is gone) can still be opened, to see that, and deleted. */
export function artifactRowMenuItems(artifact: Pick<ArtifactSummary, 'kept' | 'missing'>, chatTitle: string | undefined, relocate = true): NativeContextMenuItem[] {
  return menuGroups([
    [
      { id: 'open', label: t('workspace:sidebar.nav.artifacts.menu.open') },
      ...(chatTitle !== undefined ? [{ id: 'open-chat', label: t('workspace:sidebar.nav.artifacts.menu.openChat', { chat: chatTitle }) }] : []),
    ],
    artifact.missing ? [] : [
      { id: 'rename', label: t('panels:artifact.menu.rename') },
      ...(relocate ? [{ id: 'relocate', label: artifact.kept ? t('panels:artifact.menu.move') : t('panels:artifact.menu.keep') }] : []),
    ],
    [{ id: 'delete', label: t('panels:artifact.menu.delete') }],
  ])
}

export async function runArtifactRowAction(action: string | null, target: ArtifactActionTarget, ui: ArtifactActionUi): Promise<void> {
  if (action === 'open') { await openArtifact(target.workspaceId, target.id); return }
  await runArtifactAction(action, target, ui)
}
