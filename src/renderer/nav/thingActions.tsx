// =============================================================================
// Open named resources through Files and manage them with their existing
// operations. Each resource keeps its identity when filed or moved.
// =============================================================================

import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { ItemDeleteInfo } from '../../shared/extensionData'
import { formatLocator, isLocalLocator, isLocatorUnderRoot, layoutFilePath, parseLocator } from '../../shared/runtimeLocator'
import { slugifyLabel } from '../../shared/artifacts'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { pathKey, toAbsolutePath } from '../../shared/pathUtils'
import { deleteArtifact, relocateArtifact, relocateArtifactTo, renameArtifact } from '../artifacts/artifactActions'
import { useDeleteConfirmation } from '../artifacts/DeleteArtifactDialog'
import { RenameArtifactDialog } from '../artifacts/RenameArtifactDialog'
import { DeleteItemDialog } from '../extensions/DeleteItemDialog'
import {
  archiveItem, deleteItem, deleteUnavailableNotice, itemDeleteInfo, keepItemAt, relocateItem, renameItem, type ItemActionTarget,
} from '../extensions/itemActions'
import { RenameItemDialog } from '../extensions/RenameItemDialog'
import { dispatchBoardOperation } from '../kanban/boardStore'
import { dispatchMapOperation } from '../map/mapStore'
import { showHostContextMenu, useHostWindow } from '../lib/hostWindow'
import { getPreferredWorkspaceCanvasPanelId } from '../lib/workspace/canvasAccess'
import type { OpenWhere } from '../lib/workspace/openPlacement'
import { pickJoinedFolder } from '../lib/workspace/keepFolder'
import { copyFileText } from '../sidebar/copyFileText'
import { extensionsFor, useExtensionsStore } from '../stores/extensionsStore'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { artifactTarget } from './artifactMenu'
import { openThing } from './openThing'
import { asThingMenuAction, thingMenuItems } from './thingMenu'
import { joinedWorkspace } from './WorkspaceFolderPicker'
import { watchingOnly } from '../lib/workspace/workspaceControl'
import { isFolderTool, type Thing } from './workspaceThings'

const lastPart = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? ''
const parentOf = (path: string) => { const trimmed = path.replace(/\/+$/, ''); return trimmed.includes('/') ? trimmed.slice(0, trimmed.lastIndexOf('/')) : '' }

function workspacePath(rootPath: string, folder: string) {
  const root = parseLocator(rootPath)
  return isLocalLocator(rootPath) ? toAbsolutePath(folder, root.path)
    : formatLocator({ ...root, path: `${root.path.replace(/\/+$/, '')}/${folder}` })
}

function actionFailure(thing: Thing, reason: unknown, archived = false) {
  const lead = archived
    ? t('workspace:fileExplorer.unfiled.archivedDeleteFailed', { name: thing.name })
    : t('workspace:fileExplorer.unfiled.operationFailed', { name: thing.name })
  const what = shownText(reason instanceof Error ? reason.message : String(reason))
  showTransientNotice({ state: 'error', lead, what, text: `${lead} ${what}`, ...(archived ? { holdMs: 8000 } : {}) })
}

/** The folder name a thing gets when it is filed: its own name, made readable
 *  for a folder ("Q4 planning" → q4-planning), as the Keep in workspace… picker
 *  suggests. A filed thing keeps the folder name it has, unless that is still
 *  its id (filed before it had a readable one). */
export function folderNameFor(thing: Pick<Thing, 'kind' | 'name' | 'folder' | 'filed'>): string {
  const current = lastPart(thing.folder)
  if (thing.filed && current && !/^(itm|art)_[0-9a-f]{6}$/.test(current)) return current
  const readable = /[a-z0-9]/i.test(thing.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''))
  return readable ? slugifyLabel(thing.name) : thing.kind
}

/** Where a thing dragged onto `folder` (relative to the workspace, '' for its
 *  root) goes: a folder named for it, numbered past any name already there.
 *  Null when it is already in that folder. */
export function destinationIn(thing: Pick<Thing, 'kind' | 'name' | 'folder' | 'filed'>, folder: string, taken: Iterable<string>): string | null {
  const into = folder.replace(/^\/+|\/+$/g, '')
  if (thing.filed && parentOf(thing.folder) === into) return null
  const names = new Set([...taken].map(name => name.toLowerCase()))
  const base = folderNameFor(thing)
  let name = base
  for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base}-${n}`
  return into ? `${into}/${name}` : name
}

async function keepTool(
  workspaceId: string, rootPath: string, thing: Thing & { kind: 'board' | 'map' }, joined: boolean,
): Promise<boolean> {
  if (thing.filed || !thing.visibility || watchingOnly(rootPath) || (!joined && !isLocalLocator(rootPath))) return false
  const picked = joined ? await pickJoinedFolder(workspaceId, 'root') : await window.electronAPI.openFolderDialog(rootPath)
  if (picked === null || watchingOnly(rootPath)) return false
  if (!joined && !isLocatorUnderRoot(picked, rootPath)) throw new Error(t('extensions:menu.failed.outsideWorkspace'))
  const folder = joined ? picked : pathKey(picked) === pathKey(rootPath) ? '' : layoutFilePath(picked, rootPath)
  if (folder.split('/')[0].toLowerCase() === PROJECT_DIR.toLowerCase()) {
    throw new Error(t('extensions:menu.failed.insideCate', { projectDir: PROJECT_DIR }))
  }
  const entries = await window.electronAPI.fsReadDir(folder ? workspacePath(rootPath, folder) : rootPath, workspaceId)
  const path = destinationIn(thing, folder, entries.map(entry => entry.name))
  if (!path || watchingOnly(rootPath)) return false
  const visibility = thing.visibility
  if (thing.kind === 'board') {
    await dispatchBoardOperation({ workspaceId, operation: 'relocate', args: { board: thing.id, path, visibility } })
  } else {
    await dispatchMapOperation({ workspaceId, operation: 'relocate', args: { map: thing.id, path, visibility } })
  }
  return true
}

/** The kind of an item as its extension declares it, from the installed list. */
function kindOf(thing: Thing): { label: string; actions: import('../../shared/extensionDeclaration').ItemAction[] } | undefined {
  if (thing.kind !== 'item') return undefined
  // A joined workspace's extensions are its server's (REQ-030 AC12).
  const view = extensionsFor(useExtensionsStore.getState()).list.find(extension => extension.id === thing.extensionId)
  return view?.itemKinds.find(kind => kind.kind === thing.itemKind)
}

function itemTarget(workspaceId: string, thing: Thing): ItemActionTarget {
  return { workspaceId, itemId: thing.id, name: thing.name, kindLabel: kindOf(thing)?.label ?? thing.itemKind ?? '' }
}

export interface ThingContentsControl {
  shown: boolean
  show: () => void
  hide: () => void
  refreshFiles?: () => void
}

export interface ThingActions {
  open: (thing: Thing, where: OpenWhere) => void
  menu: (thing: Thing, contents: ThingContentsControl) => Promise<void>
  /** Delete…, with its confirmation. */
  remove: (thing: Thing) => Promise<void>
  /** File or move a thing into `folder` (relative to the workspace); `taken` names what is there. */
  moveInto: (thing: Thing, folder: string, taken: Iterable<string>) => Promise<boolean>
  /** The rename and delete dialogs; render them once. */
  dialogs: ReactNode
}

export function useThingActions(workspaceId: string, rootPath: string): ThingActions {
  const { win: hostWin } = useHostWindow()
  const [renaming, setRenaming] = useState<Thing | null>(null)
  const [deletingItem, setDeletingItem] = useState<{ thing: Thing; info: ItemDeleteInfo } | null>(null)
  const deletingTools = useRef(new Set<string>())
  const artifactDelete = useDeleteConfirmation()
  const remote = !!rootPath && !isLocalLocator(rootPath)

  const open = useCallback((thing: Thing, where: OpenWhere) => { void openThing(workspaceId, thing, where) }, [workspaceId])

  const remove = useCallback(async (thing: Thing) => {
    if (isFolderTool(thing)) {
      const key = `${workspaceId}:${thing.id}`
      if (thing.filed || watchingOnly(rootPath) || deletingTools.current.has(key)) return
      if (!hostWin.confirm(t('workspace:fileExplorer.delete.confirmOne', { name: thing.name }))) return
      deletingTools.current.add(key)
      let archived = false
      try {
        if (thing.kind === 'board') {
          const args = { board: thing.id }
          await dispatchBoardOperation({ workspaceId, operation: 'archiveBoard', args })
          archived = true
          await dispatchBoardOperation({ workspaceId, operation: 'deleteBoard', args })
        } else {
          await dispatchMapOperation({ workspaceId, operation: 'deleteMap', args: { map: thing.id } })
        }
      } catch (reason) {
        actionFailure(thing, reason, archived)
      } finally {
        deletingTools.current.delete(key)
      }
      return
    }
    if (thing.kind === 'artifact') {
      if (thing.artifact) await deleteArtifact(artifactTarget(workspaceId, thing.artifact), artifactDelete.confirmDelete)
      return
    }
    const target = itemTarget(workspaceId, thing)
    const info = await itemDeleteInfo(target)
    if (info) setDeletingItem({ thing, info })
    else deleteUnavailableNotice(target)
  }, [workspaceId, rootPath, hostWin, artifactDelete.confirmDelete])

  const menu = useCallback(async (thing: Thing, contents: ThingContentsControl) => {
    const kind = kindOf(thing)
    const joined = !!joinedWorkspace(workspaceId)
    const chosen = asThingMenuAction(await showHostContextMenu(hostWin, thingMenuItems({
      thing, kind, contentsShown: contents.shown, canvas: !!getPreferredWorkspaceCanvasPanelId(workspaceId), remote,
      joined, watching: watchingOnly(rootPath),
    })))
    switch (chosen) {
      case 'open-on-canvas': await openThing(workspaceId, thing, 'canvas'); return
      case 'open-as-tab': await openThing(workspaceId, thing, 'tab'); return
      case 'show-contents': contents.show(); return
      case 'hide-contents': contents.hide(); return
      case 'copy-name': await copyFileText(thing.name, hostWin); return
      case 'copy-path': await copyFileText(parseLocator(workspacePath(rootPath, thing.folder)).path, hostWin); return
      case 'copy-rel-path': await copyFileText(thing.folder, hostWin); return
      case 'reveal':
        try { await window.electronAPI.shellShowInFolder(workspacePath(rootPath, thing.folder), workspaceId) }
        catch (reason) { actionFailure(thing, reason) }
        return
      case 'rename': setRenaming(thing); return
      case 'relocate':
        if (isFolderTool(thing)) {
          try {
            if (await keepTool(workspaceId, rootPath, thing, joined)) contents.refreshFiles?.()
          } catch (reason) { actionFailure(thing, reason) }
        } else if (thing.kind === 'item') await relocateItem(itemTarget(workspaceId, thing))
        else if (thing.artifact) await relocateArtifact(artifactTarget(workspaceId, thing.artifact))
        return
      case 'archive':
        try {
          if (thing.kind === 'item') await archiveItem(itemTarget(workspaceId, thing))
          else if (!thing.filed && !watchingOnly(rootPath)) {
            if (thing.kind === 'board') await dispatchBoardOperation({ workspaceId, operation: 'archiveBoard', args: { board: thing.id } })
            if (thing.kind === 'map') await dispatchMapOperation({ workspaceId, operation: 'archiveMap', args: { map: thing.id } })
          }
        } catch (reason) { actionFailure(thing, reason) }
        return
      case 'delete': await remove(thing); return
    }
  }, [hostWin, workspaceId, rootPath, remote, remove])

  async function renameTool(thing: Thing, name: string) {
    setRenaming(null)
    if (name === thing.name || watchingOnly(rootPath)) return
    try {
      if (thing.kind === 'board') await dispatchBoardOperation({ workspaceId, operation: 'rename', args: { board: thing.id, name } })
      if (thing.kind === 'map') await dispatchMapOperation({ workspaceId, operation: 'rename', args: { map: thing.id, name } })
    } catch (reason) { actionFailure(thing, reason) }
  }

  const moveInto = useCallback(async (thing: Thing, folder: string, taken: Iterable<string>) => {
    if (thing.missing || isFolderTool(thing)) return false
    const destination = destinationIn(thing, folder, taken)
    if (!destination) return false
    if (thing.kind === 'item') return keepItemAt(itemTarget(workspaceId, thing), destination)
    return thing.artifact ? relocateArtifactTo(artifactTarget(workspaceId, thing.artifact), destination) : false
  }, [workspaceId])

  const dialogs = <>
    {renaming && isFolderTool(renaming) && <RenameItemDialog name={renaming.name} onCancel={() => setRenaming(null)}
      onRename={name => { void renameTool(renaming, name) }} />}
    {renaming?.kind === 'item' && <RenameItemDialog name={renaming.name} onCancel={() => setRenaming(null)}
      onRename={name => { const thing = renaming; setRenaming(null); void renameItem(itemTarget(workspaceId, thing), name) }} />}
    {renaming?.kind === 'artifact' && renaming.artifact && <RenameArtifactDialog label={renaming.name} onCancel={() => setRenaming(null)}
      onRename={label => { const artifact = renaming.artifact!; setRenaming(null); void renameArtifact(artifactTarget(workspaceId, artifact), label) }} />}
    {deletingItem && <DeleteItemDialog info={deletingItem.info} onCancel={() => setDeletingItem(null)}
      onConfirm={() => { const { thing } = deletingItem; setDeletingItem(null); void deleteItem(itemTarget(workspaceId, thing)) }} />}
    {artifactDelete.dialog}
  </>

  return { open, menu, remove, moveInto, dialogs }
}
