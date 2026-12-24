import React, { useEffect, useMemo, useRef, useState } from 'react'
import { MagnifyingGlass } from '@phosphor-icons/react'
import { boardMapItem, extensionItem, type WorkspaceSearchHit, type WorkspaceSearchStatus } from '../../shared/workspaceSearch'
import { getFileIcon } from '../sidebar/FileTreeNode'
import type { SearchMode } from './model'
import type { SearchOpenModifiers } from './SearchSurface'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { ItemIcon, itemLocation, partLabel } from './itemDisplay'
import { ExtensionHitIcon, RECORD_ROW_KIND, recordLocation, recordPartLabel, recordTitle, snippetRepeatsSummary } from './extensionDisplay'
import { ARTIFACT_ROW_KIND, ArtifactIcon, hitGroupKey } from './artifactDisplay'
import { CHAT_ROW_KIND, ChatIcon, chatLocation, chatPartLabel, chatSnippet, PrivateLock, splitWebResult } from './chatDisplay'

interface ResultGroup {
  /** The best-scoring hit when it is not the first shown. */
  best?: WorkspaceSearchHit
  path: string
  hits: WorkspaceSearchHit[]
}

interface RankedResultsProps {
  resultsRef?: React.RefObject<HTMLDivElement>
  hits: WorkspaceSearchHit[]
  mode: SearchMode
  query: string
  state: 'first-run' | 'searching' | 'no-results' | 'results'
  status?: WorkspaceSearchStatus
  coldIndex?: boolean
  workspaceRoot?: string
  maxDocuments: number
  canLoadMore: boolean
  hasMoreCursor: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onOpenHit: (hit: WorkspaceSearchHit, modifiers: SearchOpenModifiers) => void
  /** REQ-024 AC4: right-click on a result row. */
  onHitContextMenu?: (hit: WorkspaceSearchHit, event: React.MouseEvent) => void
  /** Context Service REQ-020 AC1: the highlighted hit and whether the user chose
   *  it (a click or an arrow key) rather than the default first-row highlight.
   *  Reset to `false` on each new result set. */
  onHighlightChange?: (hit: WorkspaceSearchHit | null, userChosen: boolean) => void
  /** Changes on each new search; Load more and re-renders keep the choice (GAP-007). */
  searchKey?: unknown
}

interface LoadMoreControlProps {
  loading: boolean
  /** The whole message; its counts sit inside `LOAD_MORE_COUNT`. */
  children: React.ReactNode
  onLoadMore: () => void
}

/** `<Trans components>` entry for the counts part of a load-more message. */
export const LOAD_MORE_COUNT = { counts: <span className="ws-load-count" /> }

export function LoadMoreControl({ loading, children, onLoadMore }: LoadMoreControlProps): React.JSX.Element {
  const t = useT()
  return (
    <div className="sticky bottom-0 flex justify-center bg-surface-1 p-2">
      <button
        type="button"
        aria-label={t('workspace:search.loadMore.label')}
        className="ws-load-more"
        disabled={loading}
        onClick={onLoadMore}
      >
        {loading && (
          <span
            className="mr-1 inline-block h-[14px] w-[14px] animate-spin rounded-full border-2 border-[var(--focus-blue)] border-t-transparent align-[-2px]"
            data-testid="load-more-spinner"
          />
        )}
        {children}
      </button>
    </div>
  )
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A hit's snippet. A web result shows its page title, then its address muted;
 *  a chat title match shows the chat's first message. */
function HitSnippet({ hit, query }: { hit: WorkspaceSearchHit; query: string }): React.JSX.Element {
  if (hit.chat?.part === 'webResult' || hit.chat?.part === 'pageRead') {
    const tokens = (query.match(/[\p{L}\p{N}_]+/gu) ?? []).map(token => token.toLocaleLowerCase())
    const lines = hit.snippet.split('\n').map(line => line.trim()).filter(Boolean)
    const line = lines.find(candidate => tokens.some(token => candidate.toLocaleLowerCase().includes(token))) ?? lines[0] ?? ''
    const { title, url } = splitWebResult(line)
    return <><HighlightedSnippet snippet={title} query={query} />{url && <span className="ws-web-url text-muted" data-web-url><HighlightedSnippet snippet={url} query={query} /></span>}</>
  }
  return <HighlightedSnippet snippet={hit.chat ? chatSnippet(hit.chat, hit.snippet) : hit.snippet} query={query} />
}

function HighlightedSnippet({ snippet, query }: { snippet: string; query: string }): React.JSX.Element {
  const tokens = [...new Set(query.match(/[\p{L}\p{N}_]+/gu) ?? [])]
  if (tokens.length === 0) return <>{snippet}</>
  const tokenSet = new Set(tokens.map((token) => token.toLocaleLowerCase()))
  const matcher = new RegExp(`(${tokens.sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})`, 'giu')
  return (
    <>
      {snippet.split(matcher).map((part, index) => (
        tokenSet.has(part.toLocaleLowerCase())
          ? <mark key={`${part}:${index}`} className="rounded-[3px] px-0.5 bg-surface-6 text-primary">{part}</mark>
          : <React.Fragment key={`${part}:${index}`}>{part}</React.Fragment>
      ))}
    </>
  )
}

/** A hit's identity across result-set changes: Load more merges a new section
 *  into a document group already on screen, which shifts every later row's
 *  index, so the user's choice is remembered by identity, not index (GAP-031). */
function hitKey(hit: WorkspaceSearchHit): string {
  return `${hitGroupKey(hit)}\u0000${hit.section}\u0000${hit.line ?? ''}`
}

function groupHits(hits: WorkspaceSearchHit[]): ResultGroup[] {
  const groups = new Map<string, WorkspaceSearchHit[]>()
  for (const hit of hits) {
    const key = hitGroupKey(hit)
    const group = groups.get(key)
    if (group) group.push(hit)
    else groups.set(key, [hit])
  }
  return [...groups].map(([path, groupedHits]) => {
    // A chat that matched by its title and by messages leads with its best
    // message: the title is already the row's name.
    if (groupedHits[0].chat?.part === 'title' && groupedHits.length > 1) return { path, hits: [...groupedHits.slice(1), groupedHits[0]], best: groupedHits[0] }
    return { path, hits: groupedHits }
  })
}

function fileParts(path: string, workspaceRoot?: string): { name: string; directory: string; extension: string } {
  const normalized = path.replaceAll('\\', '/')
  const root = workspaceRoot?.replaceAll('\\', '/').replace(/\/+$/, '')
  const relative = root !== undefined && normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized
  const parts = relative.split('/')
  const encodedName = parts.pop() ?? path
  let name = encodedName
  try {
    name = decodeURIComponent(encodedName)
  } catch {
    // Keep a malformed locator component displayable instead of failing render.
  }
  const dot = name.lastIndexOf('.')
  return {
    name,
    directory: parts.length > 0 ? `${parts.join('/')}/` : '',
    extension: dot === -1 ? '' : name.slice(dot + 1),
  }
}

export function RankedResults({
  resultsRef,
  hits,
  mode,
  query,
  state,
  status,
  coldIndex = false,
  workspaceRoot,
  maxDocuments,
  canLoadMore,
  hasMoreCursor,
  loadingMore,
  onLoadMore,
  onOpenHit,
  onHitContextMenu,
  onHighlightChange,
  searchKey,
}: RankedResultsProps): React.JSX.Element {
  const t = useT()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [selected, setSelected] = useState(0)
  const selectedRef = useRef(0)
  // The user's choice, by hit identity (GAP-031): null when the highlight is
  // only the default first row or a focus/menu highlight (GAP-007).
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const highlightChangeRef = useRef(onHighlightChange)
  highlightChangeRef.current = onHighlightChange
  const allGroups = useMemo(() => groupHits(hits), [hits])
  const groups = useMemo(() => allGroups.slice(0, maxDocuments), [allGroups, maxDocuments])
  const visibleHits = useMemo(() => groups.flatMap((group) => (
    expanded.has(group.path) ? group.hits : group.hits.slice(0, 3)
  )), [expanded, groups])

  // The chosen hit's row right now — its index moves when Load more merges a
  // section into an earlier group, and the highlight follows it. A chosen hit
  // no longer on screen leaves the highlight where it was, unchosen.
  const chosenIndex = chosenKey === null ? -1 : visibleHits.findIndex((hit) => hitKey(hit) === chosenKey)
  const userChosen = chosenIndex !== -1
  const highlighted = userChosen ? chosenIndex : Math.min(selected, Math.max(0, visibleHits.length - 1))

  useEffect(() => {
    selectedRef.current = highlighted
    if (highlighted !== selected) setSelected(highlighted)
  }, [highlighted, selected])

  /** Highlight a row without counting it as the user's choice: focus restore
   *  after the menu closes, a Tab into the list, the context menu (GAP-007).
   *  Moving the highlight to ANOTHER row this way ends any earlier choice —
   *  the flag describes the row that is highlighted now. */
  const select = (index: number): void => {
    if (index !== selectedRef.current) setChosenKey(null)
    selectedRef.current = index
    setSelected(index)
  }
  /** Highlight as the user's deliberate choice — a click or an arrow key (REQ-020 AC1). */
  const choose = (index: number): void => {
    select(index)
    const hit = visibleHits[index]
    setChosenKey(hit ? hitKey(hit) : null)
  }

  // A new search returns to the default highlight, which is not a choice. Load
  // more appends to `hits` and is not a new search (GAP-007).
  const resetToken = searchKey !== undefined ? searchKey : hits
  useEffect(() => { setChosenKey(null) }, [resetToken])
  useEffect(() => {
    highlightChangeRef.current?.(visibleHits[highlighted] ?? null, userChosen)
  }, [highlighted, userChosen, visibleHits])

  const activate = (hit: WorkspaceSearchHit, preserveSurface: boolean): void => {
    onOpenHit(hit, { preserveSurface })
  }

  const move = (index: number, event: React.KeyboardEvent<HTMLDivElement>): void => {
    choose(index)
    const row = event.currentTarget.querySelectorAll<HTMLElement>('[data-selected]')[index]
    row?.scrollIntoView?.({ block: 'nearest' })
    if (event.target !== event.currentTarget) row?.focus({ preventScroll: true })
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // REQ-024 AC1: a click only selects, so Enter on a focused row opens it here.
    const onRow = event.key === 'Enter' && (event.target as HTMLElement).hasAttribute('data-selected')
    if (event.target !== event.currentTarget && event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'ArrowRight' && !onRow) return
    if (visibleHits.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      move(Math.min(visibleHits.length - 1, selectedRef.current + 1), event)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      move(Math.max(0, selectedRef.current - 1), event)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      const path = visibleHits[selectedRef.current].path
      setExpanded((current) => new Set(current).add(path))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      activate(visibleHits[selectedRef.current], event.shiftKey)
    }
  }

  const shownCount = groups.length
  const loadLabel = hasMoreCursor
    ? loadingMore
      ? <Trans ns="workspace" i18nKey="search.loadMore.loadingShown" values={{ shown: shownCount }} components={LOAD_MORE_COUNT} />
      : <Trans ns="workspace" i18nKey="search.loadMore.moreShown" values={{ shown: shownCount }} components={LOAD_MORE_COUNT} />
    : loadingMore
      ? <Trans ns="workspace" i18nKey="search.loadMore.loadingOf" values={{ shown: shownCount, total: allGroups.length }} components={LOAD_MORE_COUNT} />
      : <Trans ns="workspace" i18nKey="search.loadMore.moreOf" values={{ shown: shownCount, total: allGroups.length, next: Math.min(20, allGroups.length - shownCount) }} components={LOAD_MORE_COUNT} />

  let hitIndex = 0
  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none"
      ref={resultsRef}
      data-testid="search-results"
      data-scroll-region="true"
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      {state === 'first-run' && (
        <div className="ws-empty flex min-h-40 flex-col items-center justify-center text-center" data-search-state="first-run">
          <span className="ws-state-icon" aria-hidden="true"><MagnifyingGlass size={34} /></span>
          <span className="ws-state-headline">{t('workspace:search.firstRun.headline')}</span>
          <span className="ws-state-copy">{t('workspace:search.firstRun.copy')}</span>
          <div className="ws-scope-pills"><span>{t('workspace:search.firstRun.scopeWhole')}</span><span>{t('workspace:search.firstRun.scopeBoardsMaps')}</span><span>{t('workspace:search.firstRun.scopeChats')}</span><span>{t('workspace:search.firstRun.scopeDotFolders')}</span></div>
        </div>
      )}
      {state === 'searching' && (
        <div className="ws-empty flex min-h-40 flex-col items-center justify-center text-center" data-search-state="searching">
          <span
            className="ws-spinner"
            data-testid="search-state-spinner"
          />
          <span className="ws-state-copy">{coldIndex ? t('workspace:search.searching.cold') : t('workspace:search.searching.warm')}</span>
        </div>
      )}
      {state === 'no-results' && (
        <div className="ws-empty flex min-h-40 flex-col items-center justify-center text-center" data-search-state="no-results">
          <span className="ws-state-icon" data-slashed aria-hidden="true"><MagnifyingGlass size={34} /></span>
          <span className="ws-state-headline">{t('workspace:search.noResults.headline', { query })}</span>
          <span className="ws-state-copy">
            {status?.indexing
              ? t('workspace:search.noResults.indexing', { done: status.indexing.done.toLocaleString(), total: status.indexing.total.toLocaleString() })
              : status && status.indexed === status.total && status.failed === 0
              ? t('workspace:search.noResults.indexComplete', { indexed: status.indexed.toLocaleString(), total: status.total.toLocaleString() })
              : status
                ? t('workspace:search.noResults.indexPartial', { indexed: status.indexed.toLocaleString(), total: status.total.toLocaleString() })
                : t('workspace:search.noResults.indexUnknown')}
          </span>
        </div>
      )}
      <div className="ws-results-list">
        {groups.map((group) => {
          const { name, directory, extension } = fileParts(group.path, workspaceRoot)
          const icon = getFileIcon(extension, false, false)
          // A board, card, map or map item: same slots as a file row.
          const item = boardMapItem(group.hits[0])
          // A record of an extension's item: its summary, and where it is.
          const record = extensionItem(group.hits[0])
          // A chat: the same slots again, with who said it and when.
          const chat = group.hits[0].chat ?? group.best?.chat
          // An artifact: its glyph and label, and nothing else (found by label only).
          const artifact = group.hits[0].artifact
          const shownHits = expanded.has(group.path) ? group.hits : group.hits.slice(0, 3)
          const hiddenCount = group.hits.length - shownHits.length
          const first = shownHits[0]
          // The bar shows the group's best score, which a chat's title may hold.
          const best = group.best ?? first
          const firstIndex = hitIndex
          hitIndex += shownHits.length
          return (
            <article
              key={group.path}
              className="ws-row bg-surface-2 text-xs"
              data-row-selected={highlighted === firstIndex}
              data-testid="search-document"
              {...(item ? { 'data-item-kind': item.kind, 'data-archived': item.archived } : {})}
              {...(record ? { 'data-item-kind': RECORD_ROW_KIND, 'data-extension': record.extension, 'data-archived': record.archived } : {})}
              {...(chat ? { 'data-item-kind': CHAT_ROW_KIND, 'data-archived': chat.archived, 'data-chat-part': first.chat?.part } : {})}
              {...(artifact ? { 'data-item-kind': ARTIFACT_ROW_KIND, 'data-artifact-id': artifact.id } : {})}
              // DGAP-024: the whole card is the right-click target, not just the
              // headline line — the snippet and the row padding are ~68% of it.
              onContextMenu={(event) => {
                if (!onHitContextMenu) return
                event.preventDefault()
                select(firstIndex)
                // DGAP-025: leave DOM focus on the row so closing the menu can
                // return to it instead of dropping to <body>.
                event.currentTarget.querySelector<HTMLElement>('.ws-headline')?.focus({ preventScroll: true })
                onHitContextMenu(first, event)
              }}
            >
              <button
                type="button"
                data-testid="search-headline" className="ws-headline flex w-full min-w-0 items-center text-left"
                onFocus={() => select(firstIndex)}
                data-selected={highlighted === firstIndex}
                onClick={() => choose(firstIndex)}
                onDoubleClick={(event) => activate(first, event.shiftKey)}
              >
                <span className="ws-file-icon flex shrink-0 items-center" style={item || record || chat || artifact ? undefined : { color: icon.color }}>{artifact ? <ArtifactIcon /> : chat ? <ChatIcon /> : record ? <ExtensionHitIcon item={record} /> : item ? <ItemIcon item={item} /> : icon.icon}</span>
                <span className="ws-filename truncate text-primary">{artifact ? artifact.label : chat ? chat.title : record ? <HighlightedSnippet snippet={recordTitle(record)} query={query} /> : item ? item.title : name}</span>
                {chat?.private && <PrivateLock label={t('workspace:search.chat.private')} />}
                {chat
                  ? <span title={chatLocation(chat)} className="ws-location min-w-0 truncate text-muted">{chatLocation(chat)}</span>
                  : record
                  ? <span title={recordLocation(record)} className="ws-location min-w-0 truncate text-muted" data-record-location>{recordLocation(record)}</span>
                  : item
                  ? <span title={itemLocation(item, t)} className="ws-location min-w-0 truncate text-muted">{itemLocation(item, t)}</span>
                  : !artifact && directory && <span title={group.path} className="ws-directory min-w-0 truncate text-muted"><bdi dir="ltr">{directory}</bdi></span>}
                {(item ?? record ?? chat)?.archived && <span className="ws-chip shrink-0 bg-surface-4 text-secondary">{t('workspace:search.item.archived')}</span>}
                {/* A record whose text matched needs no label: its summary is that text. Nor does an item found by its name. */}
                {!artifact && !(record && group.hits.length === 1 && ['body', 'name'].includes((extensionItem(first) ?? record).part)) && <span className="ws-chip shrink-0 bg-surface-4 text-secondary" data-match-part>
                  {group.hits.length > 1 ? t('workspace:search.results.matchCount', { count: group.hits.length }) : first.chat ? chatPartLabel(first.chat, t) : record ? recordPartLabel(extensionItem(first) ?? record, t) : item ? partLabel(boardMapItem(first) ?? item, t) : first.sectionLabel}
                </span>}
                {mode === 'ranked' && best.score !== undefined && (
                  <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-muted">
                    <span className="h-[5px] w-11 overflow-hidden rounded-[3px] bg-surface-5">
                      <span
                        className="block h-full bg-activity-green"
                        data-testid="score-bar"
                        style={{ width: `${best.score * 100}%` }}
                      />
                    </span>
                    <span data-testid="score-value" title={String(best.score)}>{best.score.toFixed(2)}</span>
                  </span>
                )}
              </button>
              {!artifact && !(record && group.hits.length === 1 && snippetRepeatsSummary(record, first.snippet)) && <div className="ws-snippet text-secondary"><HitSnippet hit={first} query={query} /></div>}
              {shownHits.length > 1 && <div className="ws-subhits">
              {shownHits.slice(1).map((sectionHit, sectionIndex) => {
                const index = firstIndex + sectionIndex + 1
                return (
                  <button
                    type="button"
                    key={`${sectionHit.section}:${sectionIndex}`}
                    className="ws-subhit flex min-w-0 items-center text-left"
                    data-testid="search-section-hit"
                    onFocus={() => select(index)}
                    data-selected={highlighted === index}
                    onClick={() => choose(index)}
                    onDoubleClick={(event) => activate(sectionHit, event.shiftKey)}
                    onContextMenu={(event) => {
                      if (!onHitContextMenu) return
                      event.preventDefault()
                      // DGAP-024: the row handler above would retarget this to the
                      // document's first hit, so a subhit keeps its own section.
                      event.stopPropagation()
                      select(index)
                      event.currentTarget.focus({ preventScroll: true })
                      onHitContextMenu(sectionHit, event)
                    }}
                  >
                    <span className="ws-chip shrink-0 bg-surface-3 text-secondary">
                      {sectionHit.chat ? chatPartLabel(sectionHit.chat, t) : extensionItem(sectionHit) ? recordPartLabel(extensionItem(sectionHit)!, t) : boardMapItem(sectionHit) ? partLabel(boardMapItem(sectionHit)!, t) : sectionHit.sectionLabel}
                    </span>
                    <span className="min-w-0 truncate text-secondary">
                      <HitSnippet hit={sectionHit} query={query} />
                    </span>
                  </button>
                )
              })}
              </div>}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className="ws-more-sections"
                  onClick={() => setExpanded((current) => new Set(current).add(group.path))}
                >
                  {t('workspace:search.results.moreSections', { count: hiddenCount })}
                </button>
              )}
            </article>
          )
        })}
      </div>
      {canLoadMore && (
        <LoadMoreControl loading={loadingMore} onLoadMore={onLoadMore}>{loadLabel}</LoadMoreControl>
      )}
    </div>
  )
}
