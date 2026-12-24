// How a board or map search result is shown: the same icons the rest of the
// app uses for boards and maps (cards and map items have no icon of their
// own), where the item is, and which part of it matched.
import React from 'react'
import { PANEL_ICONS } from '../panels/panelIcons'
import type { WorkspaceSearchItem } from '../../shared/workspaceSearch'
import type { AppTFunction } from '../../shared/i18n'

export function ItemIcon({ item, size = 14 }: { item: WorkspaceSearchItem; size?: number }): React.JSX.Element {
  const board = item.container.kind === 'board'
  const Icon = board ? PANEL_ICONS.kanban : PANEL_ICONS.map
  return <Icon size={size} aria-hidden="true" data-item-icon={board ? 'board' : 'map'} style={{ color: board ? 'var(--panel-kanban)' : 'var(--panel-map)' }} />
}

/** `Board › Column`, `Map › Parent`, or a board's or map's own count. */
export function itemLocation(item: WorkspaceSearchItem, t: AppTFunction): string {
  if (item.kind === 'board') return t('workspace:search.item.cards', { count: item.count ?? 0 })
  if (item.kind === 'map') return t('workspace:search.item.items', { count: item.count ?? 0 })
  return item.location ? `${item.container.name} › ${item.location}` : item.container.name
}

/** A short local date, e.g. `2 Nov`. */
export function commentDate(at: string): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? at.slice(0, 10) : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** The part that matched: `Title`, `Description`, `Link note`, or `Comment · Pi · 2 Nov`. */
export function partLabel(item: WorkspaceSearchItem, t: AppTFunction): string {
  if (item.part === 'comment' && item.comment) {
    return t('workspace:search.item.comment', { author: item.comment.author ?? item.comment.authorId, date: commentDate(item.comment.at) })
  }
  return t(`workspace:search.item.part.${item.part}`)
}

/** Whether the item's folder shows in the file tree (it is not in `.cooperate/`). */
export function itemInFileTree(item: { folder: string }): boolean {
  return !item.folder.split(/[\\/]/).some(segment => segment.startsWith('.'))
}
