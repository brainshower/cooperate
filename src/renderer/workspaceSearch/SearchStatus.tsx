import React, { useEffect, useState } from 'react'
import { CaretRight } from '@phosphor-icons/react'
import { WORKSPACE_SEARCH_KINDS, type WorkspaceSearchExtensionCount, type WorkspaceSearchKind, type WorkspaceSearchKindCounts, type WorkspaceSearchStatus as WorkspaceSearchStatusValue } from '../../shared/workspaceSearch'
import { getFileIcon } from '../sidebar/FileTreeNode'
import { useT } from '../i18n'
import type { AppKey } from '../../shared/i18n'

interface SearchStatusProps {
  status?: WorkspaceSearchStatusValue
  error?: string
  loading?: boolean
  coldIndex?: boolean
  matches?: number
  documents?: number
  partial?: boolean
  /** Result groups per kind, before the kind filter. */
  kindCounts?: WorkspaceSearchKindCounts
  /** The extensions with results, most first, before the kind filter. */
  extensions?: WorkspaceSearchExtensionCount[]
  /** The kind shown; absent = all. */
  kind?: WorkspaceSearchKind
  /** With `kind` "extension": the extensions shown. */
  chosenExtensions?: string[]
  /** `extensions` names the extensions an extension chip stands for. */
  onKindChange?: (kind: WorkspaceSearchKind | undefined, extensions?: string[]) => void
}

/** The kinds that are not extensions: each has one chip of its own. */
const BUILT_IN_KINDS = WORKSPACE_SEARCH_KINDS.filter((kind): kind is Exclude<WorkspaceSearchKind, 'extension'> => kind !== 'extension')
/** The `data-kind` of the All chip, and the kind an extension chip stands for. */
const ALL_KEY = 'all'
const EXTENSION_KIND: WorkspaceSearchKind = 'extension'
/** This many extensions have a chip each; the rest share one. */
export const EXTENSION_CHIPS = 3

interface ExtensionChip { key: string; label: string; count: number; ids: string[] }

/** One chip per extension with results, named after it; past three, the rest share "Extensions". */
export function extensionChips(extensions: WorkspaceSearchExtensionCount[] | undefined, othersLabel: string): ExtensionChip[] {
  const found = (extensions ?? []).filter(entry => entry.count > 0)
  const chips = found.slice(0, EXTENSION_CHIPS).map(entry => ({ key: `extension:${entry.id}`, label: entry.name ?? entry.id, count: entry.count, ids: [entry.id] }))
  const rest = found.slice(EXTENSION_CHIPS)
  if (rest.length) chips.push({ key: 'extensions', label: othersLabel, count: rest.reduce((sum, entry) => sum + entry.count, 0), ids: rest.map(entry => entry.id) })
  return chips
}
const sameIds = (a: string[], b: string[]): boolean => a.length === b.length && a.every(id => b.includes(id))

/** All · Files · Boards · Maps · Chats · Artifacts, then a chip per extension,
 *  each with its count. Only kinds that matched are offered, and only when
 *  more than one did (or one is chosen). */
function KindFilter({ counts, extensions, kind, chosenExtensions = [], onChange }: { counts: WorkspaceSearchKindCounts; extensions?: WorkspaceSearchExtensionCount[]; kind?: WorkspaceSearchKind; chosenExtensions?: string[]; onChange: NonNullable<SearchStatusProps['onKindChange']> }): React.JSX.Element {
  const t = useT()
  const kinds = BUILT_IN_KINDS.filter(candidate => counts[candidate] > 0 || candidate === kind)
  const chips = extensionChips(extensions, t('workspace:search.status.kind.extensions'))
  const total = BUILT_IN_KINDS.reduce((sum, candidate) => sum + counts[candidate], 0) + (counts.extension ?? 0)
  const option = (key: string, checked: boolean, label: string, count: number, choose: () => void) => (
    <button key={key} type="button" role="radio" aria-checked={checked} data-kind={key} className="ws-kind" onClick={choose}>
      {label}<span className="ws-kind-count">{count}</span>
    </button>
  )
  return (
    <div role="radiogroup" aria-label={t('workspace:search.status.kindsLabel')} className="ws-kinds" data-testid="search-kinds">
      {option(ALL_KEY, kind === undefined, t('workspace:search.status.kind.all'), total, () => onChange(undefined))}
      {kinds.map(candidate => option(candidate, kind === candidate, t(`workspace:search.status.kind.${candidate}`), counts[candidate], () => onChange(candidate)))}
      {chips.map(chip => option(chip.key, kind === EXTENSION_KIND && sameIds(chip.ids, chosenExtensions), chip.label, chip.count, () => onChange(EXTENSION_KIND, chip.ids)))}
    </div>
  )
}

export function showsKindFilter(counts: WorkspaceSearchKindCounts | undefined, kind: WorkspaceSearchKind | undefined, extensions?: WorkspaceSearchExtensionCount[]): counts is WorkspaceSearchKindCounts {
  if (!counts) return false
  const offered = BUILT_IN_KINDS.filter(candidate => counts[candidate] > 0).length + Math.min(EXTENSION_CHIPS + 1, (extensions ?? []).filter(entry => entry.count > 0).length)
  return kind !== undefined || offered > 1
}

/** Why a document could not be read. The codes come from the indexer; one it
 *  sends that is not listed here is shown as it arrived. */
const FAILURE_REASONS: Record<string, AppKey> = {
  'password-protected': 'panels:search.failureReason.passwordProtected',
  'no-text-layer': 'panels:search.failureReason.noTextLayer',
  'unsupported-format': 'panels:search.failureReason.unsupportedFormat',
  corrupt: 'panels:search.failureReason.corrupt',
  'file-too-large': 'panels:search.failureReason.fileTooLarge',
}

function displayName(path: string): string {
  const encodedName = path.split('/').pop() ?? path
  try { return decodeURIComponent(encodedName) } catch { return encodedName }
}

export function SearchStatus({ status, error, loading = false, coldIndex = false, matches, documents, partial, kindCounts, extensions, kind, chosenExtensions, onKindChange }: SearchStatusProps): React.JSX.Element {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  useEffect(() => setExpanded(false), [status])
  const hasFailures = Boolean(status && status.failed > 0)
  return (
    <div className="ws-status" data-testid="search-status" data-has-failures={hasFailures}>
      <div className="ws-counts">
        {!(loading && coldIndex) && onKindChange && showsKindFilter(kindCounts, kind, extensions) ? <>
          <KindFilter counts={kindCounts} extensions={extensions} kind={kind} chosenExtensions={chosenExtensions} onChange={onKindChange} /><span className="ws-separator">·</span>
        </> : !(loading && coldIndex) && matches !== undefined && <>
          <span>{partial ? t('workspace:search.status.matchesShown', { count: matches }) : t('workspace:search.status.matches', { count: matches })}</span><span className="ws-separator">·</span>
          <span>{partial ? t('workspace:search.status.documentsShown', { count: documents ?? 0 }) : t('workspace:search.status.documents', { count: documents ?? 0 })}</span><span className="ws-separator">·</span>
        </>}
        <div className="ws-indexed">
        {loading && coldIndex ? <>
          <span>{t('workspace:search.status.reconciling')}</span>
          {status && <><span className="ws-separator">·</span><span>{t('workspace:search.status.progress', { indexed: status.indexed, total: status.total })}</span></>}
        </> : <>
          {status?.indexing
            ? <span data-testid="search-indexing">{t('workspace:search.status.indexingFiles', { done: status.indexing.done.toLocaleString(), total: status.indexing.total.toLocaleString() })}</span>
            : status && <span>{t('workspace:search.status.indexed', { indexed: status.indexed, total: status.total })}</span>}
          {status?.onlineOnly ? <><span className="ws-separator">·</span><span data-testid="search-online-only">{t('workspace:search.status.onlineOnly', { count: status.onlineOnly })}</span></> : null}
          {loading && <span>{t('workspace:search.status.searching')}</span>}
        </>}
        </div>
      </div>
      {hasFailures && status && (
        // Only the expanded list takes space, capped within the search surface.
        <details className="ws-failure-details" open={expanded}>
          <summary
            role="button"
            className="ws-failure-summary"
            aria-label={t('workspace:search.status.unreadable', { count: status.failed })}
            aria-expanded={expanded}
            onClick={(event) => { event.preventDefault(); setExpanded(value => !value) }}
          >
            <span className="ws-separator" aria-hidden="true">·</span>
            <span aria-hidden="true">⚠</span> {t('workspace:search.status.unreadable', { count: status.failed })}
            <CaretRight size={12} className="ws-failure-caret" aria-hidden="true" />
          </summary>
          {expanded && <div className="ws-failures" data-testid="search-failures" data-scroll-region="true" style={{ maxHeight: '132px', scrollbarGutter: 'stable' }}>
            {status.failures.map(failure => {
              const name = displayName(failure.path)
              const icon = getFileIcon(name.includes('.') ? name.split('.').pop()! : '', false, false)
              return <div key={`${failure.path}:${failure.reason}`} className="ws-failure-row">
                <span className="ws-file-icon flex shrink-0" style={{ color: icon.color }}>{icon.icon}</span>
                <span className="min-w-0 truncate text-primary">{name}</span>
                <span className="ws-failure-reason text-muted">{Object.hasOwn(FAILURE_REASONS, failure.reason) ? t(FAILURE_REASONS[failure.reason]) : failure.reason}</span>
              </div>
            })}
          </div>}
        </details>
      )}
      {loading && coldIndex && <div role="progressbar" aria-label={t('workspace:search.status.indexing')} className="ws-cold-bar" data-testid="search-cold-index"><span /></div>}
      {!(loading && coldIndex) && status?.indexing && (
        <div role="progressbar" aria-label={t('workspace:search.status.indexing')} aria-valuemin={0} aria-valuemax={status.indexing.total} aria-valuenow={status.indexing.done} className="ws-index-bar" data-testid="search-index-progress">
          <span style={{ width: `${status.indexing.total ? Math.round(status.indexing.done / status.indexing.total * 100) : 0}%` }} />
        </div>
      )}
      {error && <div className="col-span-2 px-4 text-activity-orange" role="alert">{t('workspace:search.status.unavailable', { error })}</div>}
    </div>
  )
}
