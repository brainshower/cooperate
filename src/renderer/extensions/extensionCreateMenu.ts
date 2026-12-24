// =============================================================================
// What each installed extension offers wherever panels are made (REQ-051): the
// toolbar button's menu, the canvas right-click menu, the tab bar's New tab ▸
// and the command palette. All four are built from the same list, so they
// always agree:
//
//   one kind that can be made    → New <kind>…, Open…
//   several                      → New ▸ <Kind>… per kind, Open…
//   a single kind (one per       → Open
//   workspace, nothing to make)
//
// Only ready extensions that declare item kinds are offered, under the name
// and icon the user gave them: an extension from before items existed has no
// entries anywhere (ruling, Matt, 2026-11-12). In a remote workspace an
// extension that runs its own program is left out (REQ-013.2). In a workspace
// joined to a server that serves its extensions, the list is the server's,
// programs included: the server runs them (Always-On Server REQ-030 AC12,
// Parked 39 A); while it isn't here, nothing is offered.
// =============================================================================

import type { ExtensionView } from '../../shared/extensionData'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { t } from '../../shared/i18n'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { ensureWorkspaceFolder } from '../lib/runAction'
import { extensionsFor, readServedOnce, readyExtensions, useExtensionsStore, type WorkspaceExtensions } from '../stores/extensionsStore'
import { openExtensionItemAt, type ItemPlace } from './openExtensionItem'

export type ExtensionCommand =
  /** New <kind>… */
  | { type: 'new'; kind: string; label: string }
  /** Open… */
  | { type: 'open' }
  /** Open, for a kind with one item per workspace. */
  | { type: 'single'; kind: string; label: string }

export interface MenuExtension {
  id: string
  name: string
  icon: string | null
  commands: ExtensionCommand[]
}

const ID_PREFIX = 'extension'
/** A declared label as a menu entry or heading shows it: its first letter a capital, the rest as written. */
export const upperFirst = (text: string) => (text ? text[0]!.toUpperCase() + text.slice(1) : text)

/** True when the workspace is on another host. */
export function isRemoteWorkspace(workspaceId: string | null | undefined): boolean {
  const rootPath = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.rootPath
  return !!rootPath && !isLocalLocator(rootPath)
}

/** The extensions the menus offer, in installed order, each with its commands. */
export function menuExtensions(installed: ExtensionView[], remote: boolean): MenuExtension[] {
  const offered: MenuExtension[] = []
  for (const view of readyExtensions(installed)) {
    if (remote && view.serverBacked) continue
    const commands: ExtensionCommand[] = []
    for (const kind of view.itemKinds) if (!kind.single && kind.actions.includes('new')) commands.push({ type: 'new', kind: kind.kind, label: kind.label })
    if (view.itemKinds.some(kind => !kind.single)) commands.push({ type: 'open' })
    for (const kind of view.itemKinds) if (kind.single) commands.push({ type: 'single', kind: kind.kind, label: kind.label })
    if (commands.length > 0) offered.push({ id: view.id, name: view.name, icon: view.icon, commands })
  }
  return offered
}

/** The extensions the menus offer in a workspace whose extensions are `where` (extensionsFor). */
export function menuExtensionsIn(where: WorkspaceExtensions, remote: boolean): MenuExtension[] {
  if (where.kind === 'waiting') return []
  return menuExtensions(where.list, where.kind === 'local' && remote)
}

/** The extensions the menus offer in `workspaceId` now, outside React. */
export function workspaceMenuExtensions(workspaceId: string | null | undefined): MenuExtension[] {
  readServedOnce(workspaceId)
  return menuExtensionsIn(extensionsFor(useExtensionsStore.getState(), workspaceId), isRemoteWorkspace(workspaceId))
}

export function commandId(extensionId: string, command: ExtensionCommand): string {
  switch (command.type) {
    case 'new': return `${ID_PREFIX}:${extensionId}:new:${command.kind}`
    case 'open': return `${ID_PREFIX}:${extensionId}:open`
    case 'single': return `${ID_PREFIX}:${extensionId}:single:${command.kind}`
  }
}

/** "Open" when it is all the extension offers; else it says which. */
function plainOpenLabel(extension: MenuExtension, command: Extract<ExtensionCommand, { type: 'single' }>): string {
  return extension.commands.length === 1 ? t('extensions:menus.openSingle') : t('extensions:menus.openKind', { kind: command.label })
}

/** One extension's menu entries (REQ-051.1). */
export function extensionMenuEntries(extension: MenuExtension): NativeContextMenuItem[] {
  const made = extension.commands.filter((command): command is Extract<ExtensionCommand, { type: 'new' }> => command.type === 'new')
  const entries: NativeContextMenuItem[] = []
  if (made.length === 1) entries.push({ id: commandId(extension.id, made[0]!), label: t('extensions:menus.new', { kind: made[0]!.label }) })
  else if (made.length > 1) {
    entries.push({ label: t('extensions:menus.newGroup'), submenu: made.map(command => ({ id: commandId(extension.id, command), label: t('extensions:menus.kind', { kind: upperFirst(command.label) }) })) })
  }
  for (const command of extension.commands) {
    if (command.type === 'open') entries.push({ id: commandId(extension.id, command), label: t('extensions:menus.open') })
    else if (command.type !== 'new') entries.push({ id: commandId(extension.id, command), label: plainOpenLabel(extension, command) })
  }
  return entries
}

/** The toolbar button's menu: the extension's name, then its entries. */
export function extensionToolbarMenu(extension: MenuExtension): NativeContextMenuItem[] {
  return [{ label: extension.name, enabled: false }, ...extensionMenuEntries(extension)]
}

/** One submenu per extension, named after it: the right-click menu and New tab ▸ (REQ-051.2, .3). */
export function extensionSubmenus(extensions: MenuExtension[]): NativeContextMenuItem[] {
  return extensions.map(extension => ({ label: extension.name, submenu: extensionMenuEntries(extension) }))
}

/** The palette's commands: "<Extension>: New <kind>…" per kind, "<Extension>: Open…", "<Extension>: Open" (REQ-051.4). */
export function extensionPaletteCommands(extensions: MenuExtension[]): Array<{ id: string; title: string; extension: MenuExtension }> {
  return extensions.flatMap(extension => extension.commands.map(command => ({
    id: commandId(extension.id, command),
    extension,
    title: t('extensions:menus.palette', {
      extension: extension.name,
      entry: command.type === 'new' ? t('extensions:menus.new', { kind: command.label })
        : command.type === 'open' ? t('extensions:menus.open') : plainOpenLabel(extension, command),
    }),
  })))
}

/** Runs a picked entry. `place` is where the menu was used: what it opens lands
 *  there. False when the id is not an extension entry. */
export async function runExtensionCommand(id: string | null | undefined, workspaceId: string, place: ItemPlace = {}): Promise<boolean> {
  if (!id?.startsWith(`${ID_PREFIX}:`)) return false
  const [, extensionId, action, ...rest] = id.split(':')
  const target = rest.join(':')
  if (!extensionId) return true
  // An item is kept in the workspace's folder: one is asked for when there is none.
  if (!await ensureWorkspaceFolder(workspaceId)) return true
  if (action === 'new' && target) useUIStore.getState().setExtensionItemDialog({ type: 'new', workspaceId, extensionId, kind: target, place })
  else if (action === 'open') useUIStore.getState().setExtensionItemDialog({ type: 'open', workspaceId, extensionId, place })
  else if (action === 'single' && target) {
    const item = await window.electronAPI.extensionItemAction({ action: 'single', workspaceId, extensionId, kind: target }).catch(() => null)
    if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
      const view = item as { id: string; extension: string; name: string }
      await openExtensionItemAt(workspaceId, view, place)
    }
  }
  return true
}
