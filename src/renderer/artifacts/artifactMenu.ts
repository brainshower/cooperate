// The ⋯ menu (Build Spec C-7, REQ-022). Native, no icons: Open its chat,
// Reload, Rename…, then Open source, Keep in workspace… (Move… once kept),
// Export HTML… (and Download… for an artifact on another computer, REQ-041),
// then Delete…. A deleted artifact keeps only Open its chat.
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { t } from '../../shared/i18n'

export type ArtifactMenuState = 'ready' | 'broken' | 'writing' | 'not-found'
export const ARTIFACT_MENU_ACTIONS = ['open-chat', 'reload', 'rename', 'open-source', 'relocate', 'export-html', 'download', 'delete'] as const
export type ArtifactMenuAction = typeof ARTIFACT_MENU_ACTIONS[number]

export interface ArtifactMenuContext {
  state: ArtifactMenuState
  /** Kept in the workspace: the move item reads Move…. */
  kept: boolean
  /** Keep / Move can be offered: false while this screen only watches (REQ-036 AC5). */
  relocate?: boolean
  /** The creator chat still exists. */
  hasCreatorChat: boolean
  /** Its file is on another computer: Download… saves it to this one (REQ-041 AC1). */
  download?: boolean
}

/** Groups joined by one separator each; an empty group leaves none behind, so
 *  a separator never leads, trails or doubles. */
export function menuGroups(groups: NativeContextMenuItem[][]): NativeContextMenuItem[] {
  return groups.filter(group => group.length).flatMap((group, index) => index ? [{ type: 'separator' as const }, ...group] : group)
}

/** Items for a viewer, or [] when the ⋯ button should not show. */
export function artifactMenuItems({ state, kept, hasCreatorChat, relocate = true, download = false }: ArtifactMenuContext): NativeContextMenuItem[] {
  const openChat = hasCreatorChat ? [{ id: 'open-chat', label: t('panels:artifact.menu.openChat') }] : []
  if (state === 'not-found') return openChat
  return menuGroups([
    [...openChat, { id: 'reload', label: t('panels:artifact.menu.reload') }, { id: 'rename', label: t('panels:artifact.menu.rename') }],
    [
      { id: 'open-source', label: t('panels:artifact.menu.openSource') },
      ...(relocate ? [{ id: 'relocate', label: kept ? t('panels:artifact.menu.move') : t('panels:artifact.menu.keep') }] : []),
      { id: 'export-html', label: t('panels:artifact.menu.exportHtml') },
      ...(download ? [{ id: 'download', label: t('panels:artifact.menu.download') }] : []),
    ],
    [{ id: 'delete', label: t('panels:artifact.menu.delete') }],
  ])
}
