// The Files menu uses each named resource's own operations. Native boards and
// maps can be managed from Unfiled. Filed resources discovered by their folder
// descriptor can be opened and browsed before they are registered.
import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { ItemAction } from '../../shared/extensionDeclaration'
import { t } from '../../shared/i18n'
import { fileManagerLabel } from '../lib/fileManagerLabel'
import { isFolderTool, type Thing } from './workspaceThings'

export const THING_MENU_ACTIONS = [
  'open-on-canvas', 'open-as-tab', 'rename', 'show-contents', 'hide-contents', 'relocate',
  'copy-name', 'copy-path', 'copy-rel-path', 'reveal', 'archive', 'delete',
] as const
export type ThingMenuAction = typeof THING_MENU_ACTIONS[number]

export interface ThingMenuContext {
  thing: Pick<Thing, 'kind' | 'filed' | 'missing' | 'folder'>
  /** An item's kind as its extension declares it; undefined when not known (yet). */
  kind?: { actions: ItemAction[] }
  /** Its contents are shown in the tree. */
  contentsShown: boolean
  /** The workspace has a canvas to open on. */
  canvas: boolean
  /** The workspace isn't on this computer. */
  remote: boolean
  /** It is a server's workspace this screen joined (REQ-036 AC1). */
  joined?: boolean
  /** Another screen is in control: this one only watches (REQ-036 AC5). */
  watching?: boolean
}

function groups(list: NativeContextMenuItem[][]): NativeContextMenuItem[] {
  return list.filter(group => group.length).flatMap((group, index) => index ? [{ type: 'separator' as const }, ...group] : group)
}

export function thingMenuItems({ thing, kind, contentsShown, canvas, remote, joined = false, watching = false }: ThingMenuContext): NativeContextMenuItem[] {
  const open = [
    { id: 'open-on-canvas', label: t('workspace:fileExplorer.menu.openOnCanvas'), enabled: canvas },
    { id: 'open-as-tab', label: t('workspace:fileExplorer.menu.openAsTab') },
  ]
  const item = thing.kind === 'item'
  const native = isFolderTool(thing)
  const allows = (action: ItemAction) => native ? !watching : !item || !!kind?.actions.includes(action)
  const remove = allows('delete') ? [{ id: 'delete', label: thing.kind === 'artifact' ? t('panels:artifact.menu.delete') : t('extensions:menu.delete') }] : []
  const contents = contentsShown
    ? { id: 'hide-contents', label: t('workspace:fileExplorer.menu.hideContents') }
    : { id: 'show-contents', label: t('workspace:fileExplorer.menu.showContents') }
  if (native && thing.filed) return groups([open, [contents]])
  const copy: NativeContextMenuItem[] = []
  if (!thing.filed) {
    copy.push({ id: 'copy-name', label: t('workspace:fileExplorer.menu.copyName') })
    if (!thing.missing && thing.folder) {
      copy.push(
        { id: 'copy-path', label: t('workspace:fileExplorer.menu.copyPath') },
        { id: 'copy-rel-path', label: t('workspace:fileExplorer.menu.copyRelativePath') },
      )
      if (!remote) copy.push({ id: 'reveal', label: fileManagerLabel(t) })
    }
  }
  if (thing.missing) return groups([open, copy, remove])
  const artifact = thing.kind === 'artifact'
  const relocateLabel = artifact
    ? thing.filed ? t('panels:artifact.menu.move') : t('panels:artifact.menu.keep')
    : thing.filed ? t('extensions:menu.move') : t('extensions:menu.keep')
  return groups([
    open,
    [
      ...(allows('rename') ? [{ id: 'rename', label: artifact ? t('panels:artifact.menu.rename') : t('extensions:menu.rename') }] : []),
      contents,
      ...(!watching && (!remote || joined) ? [{ id: 'relocate', label: relocateLabel }] : []),
    ],
    copy,
    [
      ...(!artifact && allows('archive') ? [{ id: 'archive', label: t('extensions:menu.archive') }] : []),
      ...remove,
    ],
  ])
}

export function asThingMenuAction(chosen: string | null | undefined): ThingMenuAction | null {
  return (THING_MENU_ACTIONS as readonly string[]).includes(chosen ?? '') ? chosen as ThingMenuAction : null
}
