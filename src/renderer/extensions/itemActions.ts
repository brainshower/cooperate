// =============================================================================
// What the user does to an extension's item from the panel's ⋯ menu (REQ-016,
// REQ-017): rename, Keep in workspace… / Move…, archive, restore, delete. Each
// goes to the main process as the user's own action. A refusal or a failure
// shows one transient notice saying why; a success shows none.
// =============================================================================

import { isRefusal, type ExtensionItemAction, type ItemDeleteInfo } from '../../shared/extensionData'
import type { AppKey } from '../../shared/i18n'
import { t } from '../../shared/i18n'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'
import { joinedWorkspace, pickJoinedFolder } from '../lib/workspace/keepFolder'

export interface ItemActionTarget {
  workspaceId: string
  itemId: string
  name: string
  /** The item's kind in the extension's words ("board"). */
  kindLabel: string
}

type Lead = 'renameLead' | 'keepLead' | 'archiveLead' | 'restoreLead' | 'deleteLead'

/** Why Keep in workspace… was refused, as the notice says it. */
const KEEP_REASONS: Record<string, AppKey> = {
  'outside-workspace': 'extensions:menu.failed.outsideWorkspace',
  'inside-cate': 'extensions:menu.failed.insideCate',
  'workspace-root': 'extensions:menu.failed.workspaceRoot',
  'not-empty': 'extensions:menu.failed.notEmpty',
  'other-item': 'extensions:menu.failed.otherItem',
  'remote-workspace': 'extensions:menu.failed.remoteWorkspace',
}

function notice(target: ItemActionTarget, lead: Lead, reason: AppKey): void {
  const leadText = t(`extensions:menu.failed.${lead}`, { kind: target.kindLabel })
  const what = t(reason)
  showTransientNotice({ state: 'error', lead: leadText, what, text: noticeText(leadText, what) })
}

const succeeded = (result: unknown): boolean => !!result && typeof result === 'object' && (result as { ok?: unknown }).ok === true

/** Runs one action; anything but `{ ok: true }` becomes one notice. */
async function attempt(target: ItemActionTarget, lead: Lead, fallback: AppKey, request: ExtensionItemAction, reasons: Record<string, AppKey> = {}): Promise<boolean> {
  let reason = fallback
  try {
    const result = await window.electronAPI.extensionItemAction(request)
    if (succeeded(result)) return true
    const given = (result as { reason?: unknown } | null)?.reason
    if (typeof given === 'string' && reasons[given]) reason = reasons[given]
  } catch { /* the fallback says what failed */ }
  notice(target, lead, reason)
  return false
}

/** Rename (REQ-016.1). A blank name is never sent; the same name changes nothing. */
export async function renameItem(target: ItemActionTarget, name: string): Promise<boolean> {
  const next = name.trim()
  if (!next) return false
  if (next === target.name) return true
  return attempt(target, 'renameLead', 'extensions:menu.failed.nothingChanged', { action: 'rename', workspaceId: target.workspaceId, itemId: target.itemId, name: next })
}

/** Keep in workspace… / Move… (REQ-016.2): the main process shows the folder
 *  picker; cancelling it changes nothing and shows nothing. Where no folder can
 *  be picked (a remote workspace) the one notice says so. */
export async function relocateItem(target: ItemActionTarget): Promise<boolean> {
  const { workspaceId, itemId } = target
  // A joined workspace: CoOperate's folder browser chooses the server's folder (REQ-036).
  if (joinedWorkspace(workspaceId)) {
    const folder = await pickJoinedFolder(workspaceId, 'root')
    return folder ? keepItemAt(target, folder) : false
  }
  let destination: unknown
  try { destination = await window.electronAPI.extensionItemAction({ action: 'pickFolder', workspaceId, itemId }) }
  catch { notice(target, 'keepLead', 'extensions:menu.failed.moveFailed'); return false }
  if (isRefusal(destination)) {
    const given = (destination as { reason?: unknown }).reason
    notice(target, 'keepLead', (typeof given === 'string' && KEEP_REASONS[given]) || 'extensions:menu.failed.moveFailed')
    return false
  }
  if (typeof destination !== 'string' || !destination) return false
  return attempt(target, 'keepLead', 'extensions:menu.failed.moveFailed', { action: 'keep', workspaceId, itemId, destination }, KEEP_REASONS)
}

/** Files a dragged item into a folder, or moves a filed one: `destination` is
 *  the item's new folder, relative to the workspace. A refusal shows its notice. */
export function keepItemAt(target: ItemActionTarget, destination: string): Promise<boolean> {
  return attempt(target, 'keepLead', 'extensions:menu.failed.moveFailed', { action: 'keep', workspaceId: target.workspaceId, itemId: target.itemId, destination }, KEEP_REASONS)
}

/** Archive (REQ-016.3): at once, no dialog. */
export function archiveItem(target: ItemActionTarget): Promise<boolean> {
  return attempt(target, 'archiveLead', 'extensions:menu.failed.nothingChanged', { action: 'archive', workspaceId: target.workspaceId, itemId: target.itemId })
}

export function restoreItem(target: ItemActionTarget): Promise<boolean> {
  return attempt(target, 'restoreLead', 'extensions:menu.failed.nothingChanged', { action: 'restore', workspaceId: target.workspaceId, itemId: target.itemId })
}

/** What the Delete… dialog needs to say; null when the item is already gone. */
export async function itemDeleteInfo(target: ItemActionTarget): Promise<ItemDeleteInfo | null> {
  try {
    const info = await window.electronAPI.extensionItemAction({ action: 'deleteInfo', workspaceId: target.workspaceId, itemId: target.itemId })
    return info && typeof info === 'object' && Array.isArray((info as ItemDeleteInfo).counts) ? info as ItemDeleteInfo : null
  } catch { return null }
}

/** Delete (REQ-017.5), after the user confirmed. */
export function deleteItem(target: ItemActionTarget): Promise<boolean> {
  return attempt(target, 'deleteLead', 'extensions:menu.failed.deleteFailed', { action: 'delete', workspaceId: target.workspaceId, itemId: target.itemId })
}

/** Delete… could not even be offered: the item's details could not be read. */
export function deleteUnavailableNotice(target: ItemActionTarget): void {
  notice(target, 'deleteLead', 'extensions:menu.failed.nothingChanged')
}
