// How a search result in an extension's item is shown (Extensions Build Spec
// C-25, REQ-053): the extension's own icon in the extension colour, the
// record's summary, and "<record kind> · <item name>" where a board result says
// its board and column. An item found by its own name is the same row: its
// name where the summary is, and its kind ("board") where the location is. An
// extension that was removed has the generic icon, muted; its name is its last
// one.
import React from 'react'
import { ExtensionIcon } from '../extensions/extensionIcon'
import type { WorkspaceSearchExtensionItem } from '../../shared/workspaceSearch'
import type { AppTFunction } from '../../shared/i18n'

/** The `data-item-kind` a record row carries, beside board, map, chat and artifact kinds. */
export const RECORD_ROW_KIND = 'record'

export function ExtensionHitIcon({ item, size = 14 }: { item: WorkspaceSearchExtensionItem; size?: number }): React.JSX.Element {
  const removed = item.removed === true
  return (
    <span className="flex items-center" title={item.extensionName ?? item.extension} data-item-icon="extension" data-extension-icon={removed ? '' : item.icon ?? ''} data-removed={removed}>
      <ExtensionIcon name={removed ? null : item.icon} size={size} muted={removed} />
    </span>
  )
}

/** True when the hit is the item itself, found by its name, not one of its records. */
export function isItemNameHit(item: WorkspaceSearchExtensionItem): boolean {
  return item.recordKind === undefined
}

/** The row's title: the record's summary, or the item's name when the item itself was found. */
export function recordTitle(item: WorkspaceSearchExtensionItem): string {
  return item.summary ?? item.name
}

/** `note · Vendor renewal`: the record's kind in the extension's words, and the item it is in.
 *  For the item itself: its kind in the extension's words (`board`). */
export function recordLocation(item: WorkspaceSearchExtensionItem): string {
  return isItemNameHit(item) ? item.kindLabel ?? item.kind : `${item.recordLabel ?? item.recordKind} · ${item.name}`
}

/** What matched: `Text` for the record's text, else the field's name; `Name` for an item found by its own name. */
export function recordPartLabel(item: WorkspaceSearchExtensionItem, t: AppTFunction): string {
  if (isItemNameHit(item)) return t('workspace:search.item.part.name')
  return item.part === 'body' ? t('workspace:search.record.text') : item.part
}

/** Whether a match's snippet only repeats the title the row already shows. */
export function snippetRepeatsSummary(item: WorkspaceSearchExtensionItem, snippet: string): boolean {
  const shown = snippet.replace(/\s*…\s*/g, ' ').trim()
  return shown !== '' && recordTitle(item).replace(/…$/, '').includes(shown.slice(0, 159))
}
