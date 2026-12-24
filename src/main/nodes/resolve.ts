import { englishT } from '../../shared/i18n'
import { BoardError } from './errors'
import type { MessageRef } from '../../shared/i18n'

export interface ReferenceRecord { id: string; title: string; path: string; archived_at?: string | null }
/** The "not found" refusals the human can reach from the board and map UI.
 *  Other kinds are caught by their callers or reach only agents and the CLI. */
function notFound(kind: string, reference: string): MessageRef | undefined {
  if (kind === 'node') return { key: 'boards:errors.notFound.node', params: { reference } }
  if (kind === 'board') return { key: 'boards:errors.notFound.board' }
  if (kind === 'card') return { key: 'boards:errors.notFound.card' }
  if (kind === 'map') return { key: 'boards:errors.notFound.map' }
  return undefined
}
/** Id-shaped references never fall through to title matching. Archived titles are invisible. */
export function resolveReference<T extends ReferenceRecord>(reference: string, records: readonly T[], kind = 'node', idPattern = /^nod_[0-9a-f]{6}$/): T {
  const matches = idPattern.test(reference)
    ? records.filter(record => record.id === reference)
    : records.filter(record => !record.archived_at && record.title.toLowerCase() === reference.toLowerCase())
  if (matches.length === 1) return matches[0]
  if (!matches.length) throw new BoardError(`no-such-${kind}`, notFound(kind, reference) ?? englishT('main:workItemLookup.notFound', { kind: String(kind[0].toUpperCase()), label: String(kind.slice(1)) }))
  throw new BoardError(`ambiguous-${kind}`, englishT('main:workItemLookup.ambiguous', { kind: String(kind), label: String(reference), candidates: String(matches.map(record => `${record.id} (${record.path})`).join(', ')) }))
}

/** Resource identities are discoverable even when their contents are private.
 * Prefer readable matches, and expose only names and IDs in discovery ambiguity. */
export function resolveDiscoverableReference<T extends ReferenceRecord>(reference: string, records: readonly T[], readable: (record: T) => boolean, kind: 'board' | 'map', idPattern: RegExp): T {
  try { return resolveReference(reference, records.filter(readable), kind, idPattern) }
  catch (error) { if (!(error instanceof BoardError) || error.code !== `no-such-${kind}`) throw error }
  return resolveReference(reference, records.map(record => ({ ...record, path: record.title })), kind, idPattern)
}
