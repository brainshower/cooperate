// =============================================================================
// The sentence on an extension panel's pending strip (REQ-055.1, Build Spec
// C-26): what the user changed since the agent last looked, in the kind names
// the extension declares. "You added two notes and a group." · "You moved
// Northwind renewal to Closed won, through Team Dashboard."
// =============================================================================

import type { ExtensionView, ItemPendingChanges, KindCount } from '../../shared/extensionData'
import type { AppKey } from '../../shared/i18n'
import { t } from '../../shared/i18n'
import { joinWords } from './ExtensionFrame'

/** Counts up to ten are spelled out. */
const NUMBER_KEYS: Record<number, AppKey> = {
  2: 'extensions:strip.number.two', 3: 'extensions:strip.number.three', 4: 'extensions:strip.number.four', 5: 'extensions:strip.number.five', 6: 'extensions:strip.number.six',
  7: 'extensions:strip.number.seven', 8: 'extensions:strip.number.eight', 9: 'extensions:strip.number.nine', 10: 'extensions:strip.number.ten',
}

const and = (words: string[]): string => joinWords(words, (list, last) => t('extensions:frame.and', { list, last }))

export interface PendingSummaryNames {
  /** The extension the item belongs to: its record kinds and item kinds. */
  view: Pick<ExtensionView, 'itemKinds' | 'recordKinds'> | undefined
  /** The item's kind id. */
  itemKind: string
  /** The name of another extension by its id (the installed list); undefined when it isn't known. */
  extensionName(id: string): string | undefined
}

export function pendingSummary(pending: ItemPendingChanges, names: PendingSummaryNames): string {
  const counted = ({ kind, count }: KindCount): string => {
    const declared = names.view?.recordKinds.find(record => record.kind === kind)
    const label = declared?.label ?? kind
    if (count === 1) return t(/^[aeiou]/i.test(label) ? 'extensions:strip.oneVowel' : 'extensions:strip.one', { label })
    return t('extensions:strip.many', { number: NUMBER_KEYS[count] ? t(NUMBER_KEYS[count]) : String(count), plural: declared?.plural ?? `${kind}s` })
  }
  const clauses: string[] = []
  if (pending.moved) clauses.push(t('extensions:strip.moved', { record: pending.moved.record, value: pending.moved.to }))
  else {
    if (pending.added.length) clauses.push(t('extensions:strip.added', { what: and(pending.added.map(counted)) }))
    if (pending.changed.length) clauses.push(t('extensions:strip.changed', { what: and(pending.changed.map(counted)) }))
    if (pending.removed.length) clauses.push(t('extensions:strip.removed', { what: and(pending.removed.map(counted)) }))
    if (pending.item) clauses.push(t('extensions:strip.changedItem', { kind: names.view?.itemKinds.find(kind => kind.kind === names.itemKind)?.label ?? names.itemKind }))
  }
  const changes = and(clauses)
  const through = pending.through ? names.extensionName(pending.through) ?? pending.through : undefined
  return through ? t('extensions:strip.summaryThrough', { changes, extension: through }) : t('extensions:strip.summary', { changes })
}
