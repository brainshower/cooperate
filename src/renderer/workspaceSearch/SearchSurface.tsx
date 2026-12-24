import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { DotsThree, MagnifyingGlass, PushPin, Ranking, TextAlignLeft, X } from '@phosphor-icons/react'
import type { SearchFileResult, SearchMatchRange } from '../../shared/types'
import { boardMapItem, extensionItem, type WorkspaceSearchHit, type WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { SearchResultsTree } from '../sidebar/SearchResultsTree'
import { LOAD_MORE_COUNT, LoadMoreControl, RankedResults } from './RankedResults'
import { useAppStore } from '../stores/appStore'
import { SearchStatus } from './SearchStatus'
import { SearchResultMenu } from './SearchResultMenu'
import { copyHitPath, openHitExternally, revealHitInFileTree } from './openHit'
import './workspaceSearch.css'
import { createSearchSession, rememberOverlayMode, searchOptionsFor, type SearchMode, type SearchSession } from './model'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { shownText } from '../../shared/i18n/messageError'
import type { AppTFunction } from '../../shared/i18n'
import { itemInFileTree, itemLocation, partLabel } from './itemDisplay'
import { chatLocation, chatPartLabel } from './chatDisplay'
import { recordLocation, recordPartLabel } from './extensionDisplay'
import { hitGroupKey, withCurrentArtifactLabels } from './artifactDisplay'
import { useArtifactListStore, useArtifacts } from '../artifacts/artifactList'

export interface SearchSurfaceOpenArgs extends Partial<Omit<SearchSession, 'results'>> {
  workspaceId: string
  results?: WorkspaceSearchResult
  /** Search the query as soon as the surface opens. */
  run?: boolean
}

export interface SearchOpenModifiers {
  preserveSurface: boolean
  /** Absent = the default gesture: the current canvas (REQ-024 AC1). */
  target?: 'canvas' | 'tab'
  /** The words of the search that produced the hit (a chat flashes them). */
  query?: string
  /** A notice that arrives after opening (a chat's message not found). */
  onLateNotice?: (notice: string) => void
}

export interface SearchSurfaceProps {
  host: 'overlay' | 'panel'
  initial: SearchSurfaceOpenArgs
  onClose: () => void
  onPin: (initial: SearchSurfaceOpenArgs) => void
  /** May resolve to a notice to show, e.g. a board or map item that is gone. */
  onOpenHit: (hit: WorkspaceSearchHit, modifiers: SearchOpenModifiers) => void | Promise<{ notice?: string } | void>
  /** Pinned panels show their submitted query as static text until focused. */
  readOnlyUntilFocus?: boolean
  /** Persist the panel's submitted snapshot; edits alone never call this. */
  onSessionChange?: (next: SearchSurfaceOpenArgs) => void
  /** Context Service REQ-020: the highlighted result and whether the user chose
   *  it, with the result set's mode and, for a text line, its first match column. */
  onChoiceChange?: (choice: { hit: WorkspaceSearchHit | null; userChosen: boolean; mode: SearchMode; column?: number }) => void
}

function errorMessage(error: unknown): string {
  return shownText(error instanceof Error ? error.message : String(error))
}

function patterns(value: string): string[] {
  return value.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean)
}

function documentCount(results?: WorkspaceSearchResult): number {
  return new Set(results?.hits.map(hitGroupKey) ?? []).size
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function textMatchRanges(text: string, session: SearchSession): SearchMatchRange[] {
  if (!session.query) return []
  let matcher: RegExp
  try {
    let source = session.isRegex ? session.query : escapeRegExp(session.query)
    if (session.wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`
    matcher = new RegExp(source, session.matchCase ? 'gu' : 'giu')
  } catch {
    return []
  }
  const ranges: SearchMatchRange[] = []
  for (const match of text.matchAll(matcher)) {
    const start = match.index
    const value = match[0]
    if (start === undefined || value.length === 0) continue
    ranges.push({ start, end: start + value.length })
  }
  return ranges
}

function textTreeData(hits: WorkspaceSearchHit[], session: SearchSession, t: AppTFunction): {
  files: SearchFileResult[]
  hitsByPath: Map<string, WorkspaceSearchHit[]>
} {
  const hitsByPath = new Map<string, WorkspaceSearchHit[]>()
  for (const hit of hits) {
    const key = hitGroupKey(hit)
    const grouped = hitsByPath.get(key)
    if (grouped) grouped.push(hit)
    else hitsByPath.set(key, [hit])
  }
  return {
    hitsByPath,
    files: [...hitsByPath].map(([path, grouped]) => {
      const item = boardMapItem(grouped[0])
      const record = extensionItem(grouped[0])
      const chat = grouped[0].chat
      const artifact = grouped[0].artifact
      // An artifact is one row, its label: there is no matching line to show.
      if (artifact) return { path, relativePath: artifact.label, lines: [], matchCount: 1, artifact }
      return {
        path,
        relativePath: path,
        lines: grouped.map((hit) => ({
          line: hit.line ?? 1,
          text: hit.snippet,
          ranges: textMatchRanges(hit.snippet, session),
          ...(extensionItem(hit) ? { label: recordPartLabel(extensionItem(hit)!, t) } : boardMapItem(hit) ? { label: partLabel(boardMapItem(hit)!, t) } : hit.chat ? { label: chatPartLabel(hit.chat, t) } : {}),
        })),
        matchCount: grouped.length,
        // A board or map part shows the item, not its file.
        ...(item ? { item, itemLocation: itemLocation(item, t) } : {}),
        // A record shows its summary and where it is, not its file.
        ...(record ? { record, itemLocation: recordLocation(record) } : {}),
        // A chat part shows the chat.
        ...(chat ? { chat, itemLocation: chatLocation(chat) } : {}),
      }
    }),
  }
}

/** How often a search refreshes while the workspace is being indexed. */
export const INDEXING_REFRESH_MS = 1500

const HEADER_ACTION = 'mx-px my-1 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-lg border-0 bg-transparent text-secondary hover:bg-hover hover:text-primary'

export function SearchSurface({ host, initial, onClose, onPin, onOpenHit, readOnlyUntilFocus = false, onSessionChange, onChoiceChange }: SearchSurfaceProps): React.JSX.Element {
  const t = useT()
  const workspaceRoot = useAppStore(state => state.workspaces.find(workspace => workspace.id === initial.workspaceId)?.rootPath)
  const surfaceId = useId()
  const requestSequence = useRef(0)
  const indexingCleanup = useRef<(() => void) | undefined>()
  useEffect(() => () => indexingCleanup.current?.(), [])
  const [coldIndex, setColdIndex] = useState(false)
  const resultsRef = useRef<HTMLDivElement | null>(null)
  const [session, setSession] = useState(() => createSearchSession(initial))
  const [results, setResults] = useState<WorkspaceSearchResult | undefined>(initial.results)
  const [status, setStatus] = useState(initial.results?.stats)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [searchError, setSearchError] = useState<string>()
  const [visibleDocuments, setVisibleDocuments] = useState(20)
  const [editingQuery, setEditingQuery] = useState(!readOnlyUntilFocus)
  // DGAP-025: `invoker` is the row that opened the menu. Closing returns DOM focus
  // there, so a pinned panel keeps its focus and the next right-click still works.
  const [menu, setMenu] = useState<{ hit: WorkspaceSearchHit; x: number; y: number; invoker?: HTMLElement | null }>()
  const submittedSession = useRef(session)
  const [resultSession, setResultSession] = useState(session)
  // Bumped on each completed search: the result views reset their user-chosen
  // highlight on this, not on array identity (REQ-020 AC1, GAP-006/GAP-007).
  const [searchSequence, setSearchSequence] = useState(0)
  const mode: SearchMode = session.mode
  const resultState = loading
    ? 'searching'
    : results === undefined
      ? 'first-run'
      : results.hits.length === 0
        ? 'no-results'
        : 'results'
  // Memoised so a re-render (typing, Options, the row menu) does not hand the
  // tree a new `files` array and read as a new result set (GAP-006).
  // Artifact results follow a rename while they are on screen (Artifacts REQ-019.2).
  useArtifacts(workspaceRoot ? initial.workspaceId : '')
  const artifactLabels = useArtifactListStore(state => state.labels[initial.workspaceId])
  const shownHits = useMemo(() => withCurrentArtifactLabels(results?.hits ?? [], artifactLabels), [results?.hits, artifactLabels])
  const textTree = useMemo(() => textTreeData(shownHits, resultSession, t), [shownHits, resultSession, t])
  const [notice, setNotice] = useState<string>()
  // Open a hit; a board or map item that is gone leaves a notice here instead.
  const openHit = (hit: WorkspaceSearchHit, modifiers: SearchOpenModifiers): void => {
    setNotice(undefined)
    void Promise.resolve(onOpenHit(hit, { ...modifiers, query: resultSession.query, onLateNotice: setNotice })).then((result) => { if (result && result.notice) setNotice(result.notice) }).catch(() => undefined)
  }

  const update = <K extends keyof SearchSession>(key: K, value: SearchSession[K]): void => {
    setSession((current) => ({ ...current, [key]: value }))
  }

  const selectMode = (nextMode: SearchMode): void => {
    if (host === 'overlay') rememberOverlayMode(nextMode)
    update('mode', nextMode)
  }

  /** Search with the session as edited, or with `base` (a kind chosen in the
   *  counts line re-runs the shown search with that kind). */
  const submit = async (base: SearchSession = session): Promise<void> => {
    const requestSession = { ...base, cursor: undefined }
    if (base !== session) setSession(base)
    setNotice(undefined)
    submittedSession.current = requestSession
    onSessionChange?.({ ...requestSession, workspaceId: initial.workspaceId, ...(results ? { results } : {}) })
    setLoading(true)
    setSearchError(undefined)
    setVisibleDocuments(20)
    setColdIndex(false)
    const requestId = `${surfaceId}:${++requestSequence.current}`
    indexingCleanup.current?.()
    const stopIndexing = window.electronAPI.onWorkspaceSearchIndexing?.((event) => {
      if (event.requestId === requestId) setColdIndex(true)
    })
    indexingCleanup.current = stopIndexing

    try {
      const response = await window.electronAPI.workspaceSearch(initial.workspaceId, searchOptionsFor(requestSession), requestId)
      setResults(response)
      setStatus(response.stats)
      setResultSession(requestSession)
      setSearchSequence((value) => value + 1)
      onSessionChange?.({ ...requestSession, workspaceId: initial.workspaceId, results: response })
    } catch (error) {
      setSearchError(errorMessage(error))
    } finally {
      stopIndexing?.()
      if (indexingCleanup.current === stopIndexing) indexingCleanup.current = undefined
      setColdIndex(false)
      setLoading(false)
    }
  }

  // While the index is still being built, quietly re-run the shown search so
  // results fill in as files are read. A new search supersedes it.
  const indexing = results?.stats.indexing
  const [refreshAttempt, setRefreshAttempt] = useState(0)
  const sessionChanged = useRef(onSessionChange)
  sessionChanged.current = onSessionChange
  const workspaceId = initial.workspaceId
  useEffect(() => {
    if (!indexing || loading || loadingMore) return
    const sequence = requestSequence.current
    const timer = setTimeout(() => {
      const shown = submittedSession.current
      window.electronAPI.workspaceSearch(workspaceId, searchOptionsFor(shown)).then((response) => {
        if (sequence !== requestSequence.current) return
        setResults(response)
        setStatus(response.stats)
        sessionChanged.current?.({ ...shown, workspaceId, results: response })
      }).catch(() => { if (sequence === requestSequence.current) setRefreshAttempt(attempt => attempt + 1) })
    }, INDEXING_REFRESH_MS)
    return () => clearTimeout(timer)
  }, [indexing, loading, loadingMore, refreshAttempt, workspaceId])

  // Opened to search something (⌘K, the sidebar): run it once, as if submitted.
  const runOnOpen = useRef(initial.run === true && Boolean(initial.query?.trim()))
  useEffect(() => {
    if (!runOnOpen.current) return
    runOnOpen.current = false
    void submit()
  })

  const loadMore = async (): Promise<void> => {
    if (documentCount(results) > visibleDocuments) {
      setVisibleDocuments((count) => count + 20)
      return
    }
    if (!results?.cursor) return

    setLoadingMore(true)
    setSearchError(undefined)
    try {
      const page = await window.electronAPI.workspaceSearch(initial.workspaceId, searchOptionsFor({
        ...submittedSession.current,
        cursor: results.cursor,
      }))
      setResults((current) => ({
        ...page,
        hits: [...(current?.hits ?? []), ...page.hits],
      }))
      setStatus(page.stats)
      setVisibleDocuments((count) => count + 20)
    } catch (error) {
      setSearchError(errorMessage(error))
    } finally {
      setLoadingMore(false)
    }
  }

  // Last in the panel, so tab order follows what is seen; the overlay keeps its order.
  const includeArchived = (
    <label className="col-span-2 flex items-center gap-2 text-xs text-secondary order-last">
      <input
        type="checkbox"
        data-testid="search-include-archived" checked={session.includeArchived}
        onChange={(event) => update('includeArchived', event.target.checked)}
      />
      {t('workspace:search.surface.includeArchived')}
    </label>
  )

  return (
    <div className={`flex min-h-0 flex-col overflow-hidden bg-surface-1 text-primary ${host === 'panel' ? 'h-full' : 'flex-auto'}`} data-testid="workspace-search-surface" data-host={host} style={{ containerType: host === 'panel' ? 'size' : 'inline-size' }}>
      <form
        className="shrink-0 border-b border-subtle bg-surface-1 p-3"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="flex items-center gap-[10px]">
          <div className="ws-modes flex rounded-[9px] border border-subtle bg-surface-2 p-0.5">
            <button
              type="button"
              aria-label={t('workspace:search.surface.textMode')}
              aria-pressed={mode === 'text'}
              className={`ws-mode ${mode === 'text' ? 'bg-surface-4 text-primary' : 'text-secondary'}`}
              onClick={() => selectMode('text')}
            >
              <TextAlignLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="search-ranked-mode" aria-label={t('workspace:search.surface.rankedMode')}
              aria-pressed={mode === 'ranked'}
              className={`ws-mode ${mode === 'ranked' ? 'bg-surface-4 text-primary' : 'text-secondary'}`}
              onClick={() => selectMode('ranked')}
            >
              <Ranking size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="ws-field relative flex min-w-0 flex-1 items-center rounded-[10px] border border-subtle bg-surface-2 focus-within:border-[var(--border-focus)]">
            <MagnifyingGlass size={11} className="ws-glass text-secondary" aria-hidden="true" />
            <input
              type="text"
              data-testid="search-query" data-search-query
              aria-label={t('workspace:search.surface.queryLabel')}
              placeholder={host === 'overlay' ? t('workspace:search.surface.queryPlaceholder') : undefined}
              readOnly={!editingQuery}
              className="ws-query min-w-0 flex-1 bg-transparent text-sm text-primary outline-none"
              value={session.query}
              onFocus={() => setEditingQuery(true)}
              onChange={(event) => update('query', event.target.value)}
              onKeyDown={(event) => {
                if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results?.hits.length) {
                  event.preventDefault()
                  resultsRef.current?.focus()
                } else if (event.key === 'Enter') {
                  event.preventDefault()
                  void submit()
                }
              }}
            />
            {mode === 'text' && (
              <div className="ws-toggles">
                {/* eslint-disable-next-line i18next/no-literal-string -- toggle glyph */}
                <button type="button" aria-label={t('workspace:search.surface.matchCase')} aria-pressed={session.matchCase} className={session.matchCase ? 'contrast-fill [--contrast-fill:var(--focus-blue)]' : undefined} onClick={() => update('matchCase', !session.matchCase)}>Aa</button>
                {/* eslint-disable-next-line i18next/no-literal-string -- toggle glyph */}
                <button type="button" aria-label={t('workspace:search.surface.wholeWord')} aria-pressed={session.wholeWord} className={session.wholeWord ? 'contrast-fill [--contrast-fill:var(--focus-blue)]' : undefined} onClick={() => update('wholeWord', !session.wholeWord)}>ab</button>
                <button type="button" aria-label={t('workspace:search.surface.regex')} aria-pressed={session.isRegex} className={session.isRegex ? 'contrast-fill [--contrast-fill:var(--focus-blue)]' : undefined} onClick={() => update('isRegex', !session.isRegex)}>.*</button>
              </div>
            )}
          </div>
          <button
            type="button"
            data-testid="search-options" aria-label={t('workspace:search.surface.options')}
            aria-expanded={optionsOpen}
            className={HEADER_ACTION}
            onClick={() => setOptionsOpen((value) => !value)}
          >
            <DotsThree size={18} aria-hidden="true" />
          </button>
          {/* DGAP-022: a pinned panel's native title bar owns close (= unpin). */}
          {host === 'overlay' && (
            <>
              <button
                type="button"
                aria-label={t('workspace:search.surface.pin')}
                data-pin-state="outline"
                className={HEADER_ACTION}
                // GAP-037: pin the session the shown results came from, not the
                // live one — a mode toggled without Enter must not be pinned
                // over ranked hits (REQ-020 AC2–3). With no results yet, the
                // live session (query typed so far) is what the panel keeps.
                onClick={() => onPin({ ...(results ? resultSession : session), workspaceId: initial.workspaceId, ...(results ? { results } : {}) })}
              >
                <PushPin size={16} aria-hidden="true" />
              </button>
              <button type="button" aria-label={t('workspace:search.surface.close')} className={HEADER_ACTION} onClick={onClose}>
                <X size={16} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
        {optionsOpen && (
          <div className="ws-options grid grid-cols-2 gap-2 pt-2">
            {host === 'overlay' && includeArchived}
            <input
              type="text"
              aria-label={t('workspace:search.surface.includePatterns')}
              placeholder={t('workspace:search.surface.includePatterns')}
              className="rounded border border-subtle bg-surface-2 px-2 py-1 text-xs"
              value={session.includes.join(', ')}
              onChange={(event) => update('includes', patterns(event.target.value))}
            />
            <input
              type="text"
              aria-label={t('workspace:search.surface.excludePatterns')}
              placeholder={t('workspace:search.surface.excludePatterns')}
              className="rounded border border-subtle bg-surface-2 px-2 py-1 text-xs"
              value={session.excludes.join(', ')}
              onChange={(event) => update('excludes', patterns(event.target.value))}
            />
            {host === 'panel' && includeArchived}
          </div>
        )}
      </form>
      <SearchStatus
        status={status}
        loading={loading}
        coldIndex={coldIndex}
        matches={results?.hits.length}
        documents={documentCount(results)}
        partial={Boolean(results?.cursor)}
        kindCounts={results?.kindCounts}
        extensions={results?.extensions}
        kind={resultSession.kinds[0]}
        chosenExtensions={resultSession.extensions}
        onKindChange={(kind, extensions) => { void submit({ ...resultSession, kinds: kind ? [kind] : [], extensions: kind === 'extension' ? extensions ?? [] : [] }) }}
      />
      {searchError && <div className="shrink-0 px-4 py-2 text-xs text-activity-orange" role="alert">{t('workspace:search.surface.failed', { error: searchError })}</div>}
      {notice && <div className="shrink-0 px-4 py-2 text-xs text-activity-orange" role="alert" data-testid="search-notice">{notice}</div>}
      {results && mode !== resultSession.mode && (
        <div className="shrink-0 px-4 py-2 text-xs text-muted" role="status">
          {mode === 'text' ? t('workspace:search.surface.pressEnterText') : t('workspace:search.surface.pressEnterRanked')}
        </div>
      )}
      {resultSession.mode === 'text' && Boolean(results?.hits.length) ? (
        <SearchResultsTree
          resultsRef={resultsRef}
          files={textTree.files}
          isolated
          scrollRegion
          searchKey={searchSequence}
          isLineActionable={() => true}
          onLineContextMenu={(file, lineIdx, event) => {
            const hit = textTree.hitsByPath.get(file.path)?.[lineIdx]
            if (hit) setMenu({ hit, x: event.clientX, y: event.clientY, invoker: document.activeElement as HTMLElement | null })
          }}
          onOpenLine={(file, lineIdx, preserveSurface) => {
            const hit = textTree.hitsByPath.get(file.path)?.[lineIdx]
            if (hit) openHit(hit, { preserveSurface })
          }}
          onHighlightChange={(row, userChosen) => {
            if (!onChoiceChange) return
            // An artifact has no file or line to hand on as the choice.
            const hit = row && !row.file.artifact
              ? row.lineIdx === null
                ? { path: row.file.path, section: '', sectionLabel: '', snippet: '' }
                : textTree.hitsByPath.get(row.file.path)?.[row.lineIdx] ?? null
              : null
            // The first match's column, 1-based: the runtime's, measured on the
            // source line; the snippet-measured one only for a hit without it (GAP-008).
            const line = row && row.lineIdx !== null ? row.file.lines[row.lineIdx] : undefined
            const column = hit?.column ?? (line ? (line.ranges[0]?.start ?? 0) + 1 : undefined)
            onChoiceChange({ hit, userChosen, mode: 'text', ...(column !== undefined ? { column } : {}) })
          }}
          footer={results?.cursor ? (
            <LoadMoreControl loading={loadingMore} onLoadMore={() => { void loadMore() }}>
              {loadingMore
                ? <Trans ns="workspace" i18nKey="search.loadMore.loadingMatches" values={{ shown: results.hits.length }} components={LOAD_MORE_COUNT} />
                : <Trans ns="workspace" i18nKey="search.loadMore.moreMatches" values={{ shown: results.hits.length }} components={LOAD_MORE_COUNT} />}
            </LoadMoreControl>
          ) : undefined}
        />
      ) : (
        <RankedResults
          resultsRef={resultsRef}
          hits={shownHits}
          mode={resultSession.mode}
          query={resultSession.query}
          state={resultState}
          status={status}
          coldIndex={coldIndex}
          workspaceRoot={workspaceRoot}
          maxDocuments={visibleDocuments}
          canLoadMore={Boolean(results?.cursor) || documentCount(results) > visibleDocuments}
          hasMoreCursor={Boolean(results?.cursor)}
          loadingMore={loadingMore}
          onLoadMore={() => { void loadMore() }}
          onOpenHit={openHit}
          onHitContextMenu={(hit, event) => setMenu({ hit, x: event.clientX, y: event.clientY, invoker: document.activeElement as HTMLElement | null })}
          onHighlightChange={(hit, userChosen) => onChoiceChange?.({ hit: hit?.artifact ? null : hit, userChosen, mode: resultSession.mode })}
          searchKey={searchSequence}
        />
      )}
      {menu && (
        <SearchResultMenu
          x={menu.x}
          y={menu.y}
          onOpenOnCanvas={() => openHit(menu.hit, { preserveSurface: false, target: 'canvas' })}
          onOpenInNewTab={() => openHit(menu.hit, { preserveSurface: false, target: 'tab' })}
          // A board or map result: no "Open externally", and nothing that
          // needs the file tree when it lives in .cooperate/.
          {...(!menu.hit.chat && !menu.hit.artifact && (!menu.hit.item || itemInFileTree(menu.hit.item)) ? {
            onReveal: () => revealHitInFileTree(menu.hit),
            onCopyPath: () => copyHitPath(menu.hit, initial.workspaceId),
          } : {})}
          {...(!menu.hit.item && !menu.hit.chat && !menu.hit.artifact ? { onOpenExternally: () => openHitExternally(menu.hit, initial.workspaceId) } : {})}
          onClose={() => {
            const invoker = menu.invoker
            setMenu(undefined)
            if (invoker?.isConnected) invoker.focus({ preventScroll: true })
            else resultsRef.current?.focus({ preventScroll: true })
          }}
        />
      )}
      {host === 'overlay' && <div className="ws-hint">
        <span><Trans ns="workspace" i18nKey="search.hints.move" components={{ kbd: <kbd /> }} /></span>
        {resultSession.mode === 'ranked' && <span><Trans ns="workspace" i18nKey="search.hints.expand" components={{ kbd: <kbd /> }} /></span>}
        <span><Trans ns="workspace" i18nKey="search.hints.open" components={{ kbd: <kbd /> }} /></span>
        <span><Trans ns="workspace" i18nKey="search.hints.dismiss" components={{ kbd: <kbd /> }} /></span>
      </div>}
    </div>
  )
}
