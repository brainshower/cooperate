import { englishT } from '../../shared/i18n'
// =============================================================================
// One extension working with another's data (REQ-047, REQ-021.2). A panel acts
// as the user. In its own items it does anything; in another extension's it
// reads only the kinds of record it declared reading, changes only the kinds it
// declared changing, and never archives, restores or deletes.
// =============================================================================

import type { ItemStore } from './itemStore'
import { refuse, type DataCaller } from './types'

/** Whether the caller is a panel reaching into another extension's data. */
export function isForeign(caller: DataCaller, extensionId: string): caller is { kind: 'panel'; extension: string } {
  return caller.kind === 'panel' && caller.extension !== extensionId
}

function declared(store: ItemStore, caller: { extension: string }, extensionId: string, access: 'reads' | 'changes'): string[] | null {
  return store.extensions.get(caller.extension)?.declaration[access].find(entry => entry.extension === extensionId)?.kinds ?? null
}

function requireDeclared(store: ItemStore, caller: DataCaller, extensionId: string, access: 'reads' | 'changes', kind?: string): void {
  if (!isForeign(caller, extensionId)) return
  const verb = access === 'reads' ? 'reading' : 'changing'
  const kinds = declared(store, caller, extensionId, access)
  if (!kinds) refuse('not-declared', englishT('extensions:crossExtension.undeclaredAccess', { extension: String(caller.extension), access: String(verb), target: String(extensionId), declaration: String(access) }))
  if (kind !== undefined && !kinds.includes(kind)) refuse('not-declared', englishT('extensions:crossExtension.undeclaredRecordKind', { extension: String(caller.extension), access: String(verb), target: String(kind), kind: String(extensionId), declared: String(kinds.join(', ')) }))
  const target = store.extensions.get(extensionId)
  if (!target || !target.installed) refuse('no-such-extension', englishT('extensions:crossExtension.extensionMissing', { extension: String(extensionId) }))
}

/** Refuses a panel's read of another extension's data it didn't declare, or of one that isn't installed. */
export function requireReadDeclared(store: ItemStore, caller: DataCaller, extensionId: string, kind?: string): void {
  requireDeclared(store, caller, extensionId, 'reads', kind)
}

/** Refuses a panel's change to another extension's data it didn't declare changing. */
export function requireChangeDeclared(store: ItemStore, caller: DataCaller, extensionId: string, kind?: string): void {
  requireDeclared(store, caller, extensionId, 'changes', kind)
}

/** The kinds of another extension's records a panel may read; null when it may read them all. */
export function readableKinds(store: ItemStore, caller: DataCaller, extensionId: string): string[] | null {
  return isForeign(caller, extensionId) ? declared(store, caller, extensionId, 'reads') ?? [] : null
}

/** Archive, restore, settings and revert are for the item's own extension and the user. */
export function refuseForeignAction(caller: DataCaller, extensionId: string, action: string): void {
  if (isForeign(caller, extensionId)) refuse('action-not-allowed', englishT('extensions:crossExtension.foreignItemAction', { action: String(action) }))
}
