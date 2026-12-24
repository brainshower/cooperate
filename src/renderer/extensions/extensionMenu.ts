// The ⋯ menu of an extension panel (Build Spec C-4, REQ-015.2 – .4). Native, no
// icons, no shortcuts. Built from what the item's kind declares: Reload, then
// Rename… and Keep in workspace… (Move… once kept), then Archive and Delete….
// A single kind has only Reload; an archived item has Reload and Restore.
// Where no folder can be chosen there is no Keep in workspace… or Move…: a
// remote workspace not joined to a server (ruling, Matt, 2026-11-12), or a
// screen that only watches (REQ-036 AC5). A joined workspace chooses in
// CoOperate's folder browser (REQ-036).
import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { ItemAction } from '../../shared/extensionDeclaration'
import { t } from '../../shared/i18n'

export const EXTENSION_MENU_ACTIONS = ['reload', 'rename', 'data-sources', 'relocate', 'archive', 'restore', 'delete'] as const
export type ExtensionMenuAction = typeof EXTENSION_MENU_ACTIONS[number]

export interface ExtensionMenuContext {
  /** The open item, or null for a panel with no item (an extension from before items). */
  item: { archived: boolean; savedIn: 'workspace' | 'folder' } | null
  /** The item's kind as the extension declares it; null when it declares none. */
  kind: { actions: ItemAction[]; single: boolean } | null
  /** No folder can be chosen for Keep / Move here (WorkspaceFolderPicker's `keepOffered`). */
  remote?: boolean
}

/** Groups joined by one separator each; an empty group leaves none behind. */
function groups(list: NativeContextMenuItem[][]): NativeContextMenuItem[] {
  return list.filter(group => group.length).flatMap((group, index) => index ? [{ type: 'separator' as const }, ...group] : group)
}

export function extensionMenuItems({ item, kind, remote }: ExtensionMenuContext): NativeContextMenuItem[] {
  const reload: NativeContextMenuItem = { id: 'reload', label: t('extensions:menu.reload') }
  if (!item || !kind) return [reload]
  const sources = { id: 'data-sources', label: t('extensions:sources.menu') }
  if (kind.single) return groups([[reload], [sources]])
  if (item.archived) return groups([[reload], [sources], [{ id: 'restore', label: t('extensions:menu.restore') }]])
  const allows = (action: ItemAction) => kind.actions.includes(action)
  return groups([
    [reload],
    [
      ...(allows('rename') ? [{ id: 'rename', label: t('extensions:menu.rename') }] : []),
      sources,
      ...(remote ? [] : [{ id: 'relocate', label: item.savedIn === 'folder' ? t('extensions:menu.move') : t('extensions:menu.keep') }]),
    ],
    [
      ...(allows('archive') ? [{ id: 'archive', label: t('extensions:menu.archive') }] : []),
      ...(allows('delete') ? [{ id: 'delete', label: t('extensions:menu.delete') }] : []),
    ],
  ])
}
