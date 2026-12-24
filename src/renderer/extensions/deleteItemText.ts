// What the Delete… dialog says about an extension's item (Build Spec C-9,
// REQ-017.1 – .4), in order: what goes, counted by kind in the extension's own
// words; whether it can be brought back; which other items point at it (three
// at most, then how many more); and that Archive puts it away instead.
import type { ItemDeleteInfo } from '../../shared/extensionData'
import { t } from '../../shared/i18n'

/** How many pointing items are named before "and <k> more". */
export const POINTING_LINES = 3

export interface DeleteItemText {
  title: string
  /** "This deletes the board, its 14 notes and 3 groups." */
  counts: string
  /** The storage or git sentence; null when neither is known to be true. */
  recovery: string | null
  /** One line per pointing item, then "and <k> more". */
  pointing: string[]
  archiveHint: string
  confirmLabel: string
}

export function deleteItemText(info: ItemDeleteInfo): DeleteItemText {
  const kind = info.kindLabel
  const records = info.counts.filter(entry => entry.count > 0)
    .map(entry => t('extensions:dialogs.delete.count', { count: entry.count, label: entry.count === 1 ? entry.label : entry.plural }))
  const counts = records.length === 0 ? t('extensions:dialogs.delete.only', { kind })
    : records.length === 1 ? t('extensions:dialogs.delete.withOne', { kind, records: records[0] })
      : t('extensions:dialogs.delete.withMany', { kind, list: records.slice(0, -1).join(', '), last: records[records.length - 1] })
  const recovery = info.savedIn === 'workspace' ? t('extensions:dialogs.delete.ownStorage')
    : info.gitFolder ? t('extensions:dialogs.delete.inGit', { folder: info.gitFolder })
      // Kept in a folder that git doesn't track: deleting is final, and the dialog says so (Matt's ruling, 2026-11-12).
      : info.folder ? t('extensions:dialogs.delete.inFolder', { folder: info.folder }) : null
  const shown = info.pointing.slice(0, POINTING_LINES)
  const pointing = shown.map(entry => t('extensions:dialogs.delete.pointing', {
    count: entry.count, record: entry.count === 1 ? entry.recordLabel : entry.recordPlural, item: entry.itemName, kind,
  }))
  if (info.pointing.length > shown.length) pointing.push(t('extensions:dialogs.delete.more', { count: info.pointing.length - shown.length }))
  return {
    title: t('extensions:dialogs.delete.title', { name: info.name }),
    counts, recovery, pointing,
    archiveHint: t('extensions:dialogs.delete.archiveHint'),
    confirmLabel: t('extensions:dialogs.delete.confirm'),
  }
}
