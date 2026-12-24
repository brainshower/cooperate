import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X } from '@phosphor-icons/react'
import {
  getEditorSnapshotForPanel,
  subscribeActiveEditor,
  type ActiveEditorLike,
  type ActiveEditorModelLike,
  type ActiveEditorSnapshot,
  type DisposableLike,
} from '../lib/editor/activeEditorRegistry'
import { parseDocumentHeadings, type DocumentHeading } from '../lib/editor/parseDocumentHeadings'
import { normaliseHeadingText } from '../lib/editor/previewHeadingNavigation'
import { useAppStore } from '../stores/appStore'
import type { OutlinePanelProps } from './types'
import { useT } from '../i18n'

const DEPTH_OPTIONS = [2, 3, 4, 5, 6] as const
const INDENTS: Record<number, number> = { 1: 14, 2: 28, 3: 42, 4: 56, 5: 70, 6: 84 }

function usable(editor: ActiveEditorLike | null, model: ActiveEditorModelLike | null): editor is ActiveEditorLike {
  return !!editor && !!model && !editor.isDisposed?.() && !model.isDisposed?.()
}

function nearestHeadingIndex(headings: DocumentHeading[], cursorLine: number): number {
  let result = -1
  for (let index = 0; index < headings.length; index += 1) {
    if (headings[index].line > cursorLine) break
    result = index
  }
  return result
}

function occurrenceIndex(model: ActiveEditorModelLike | null, heading: DocumentHeading): number {
  if (!model || model.isDisposed?.()) return 0
  const renderedText = normaliseHeadingText(heading.text)
  let occurrence = 0
  for (const candidate of parseDocumentHeadings(model, 6)) {
    if (candidate.line >= heading.line) break
    if (normaliseHeadingText(candidate.text) === renderedText) occurrence += 1
  }
  return occurrence
}

function sameSnapshot(left: ActiveEditorSnapshot, right: ActiveEditorSnapshot): boolean {
  return left.panelId === right.panelId && left.editor === right.editor && left.model === right.model
    && left.markdownPreview === right.markdownPreview
    && left.scrollPreviewToHeading === right.scrollPreviewToHeading
    && left.highlightSourceLine === right.highlightSourceLine
}

function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>
  const splitter = new RegExp(`(${escapeRegExp(query)})`, 'ig')
  return <>{text.split(splitter).map((part, index) =>
    part.toLowerCase() === query.toLowerCase()
      ? <mark key={index} className="rounded bg-warning/50 px-0.5 text-inherit">{part}</mark>
      : <React.Fragment key={index}>{part}</React.Fragment>
  )}</>
}

export default function OutlinePanel({ panelId, workspaceId, sourceEditorPanelId }: OutlinePanelProps) {
  const t = useT()
  const [snapshot, setSnapshot] = useState(() => getEditorSnapshotForPanel(workspaceId, sourceEditorPanelId))
  const [headings, setHeadings] = useState<DocumentHeading[]>([])
  const [maxDepth, setMaxDepth] = useState(3)
  const [query, setQuery] = useState('')
  const [searchMatchIndex, setSearchMatchIndex] = useState(-1)
  const [cursorLine, setCursorLine] = useState(1)
  const searchRef = useRef<HTMLInputElement>(null)
  const reparseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const sourceExists = useAppStore((state) => !!state.workspaces
    .find((workspace) => workspace.id === workspaceId)?.panels[sourceEditorPanelId])
  useEffect(() => {
    if (panelId !== sourceEditorPanelId && !sourceExists) useAppStore.getState().closePanel(workspaceId, panelId)
  }, [panelId, sourceEditorPanelId, sourceExists, workspaceId])

  useEffect(() => {
    const refresh = () => {
      const next = getEditorSnapshotForPanel(workspaceId, sourceEditorPanelId)
      setSnapshot((current) => sameSnapshot(current, next) ? current : next)
    }
    refresh()
    return subscribeActiveEditor(workspaceId, refresh)
  }, [sourceEditorPanelId, workspaceId])

  const parseModel = useCallback((model: ActiveEditorModelLike | null = snapshot.model) => {
    setHeadings(model && !model.isDisposed?.() ? parseDocumentHeadings(model, maxDepth) : [])
  }, [maxDepth, snapshot.model])

  useEffect(() => {
    const { editor, model } = snapshot
    if (!editor || !model || editor.isDisposed?.() || model.isDisposed?.()) {
      setHeadings([])
      setCursorLine(1)
      return
    }
    const disposables: DisposableLike[] = []
    setCursorLine(editor.getPosition?.()?.lineNumber ?? 1)
    parseModel(model)
    disposables.push(editor.onDidChangeCursorPosition((event) => setCursorLine(event.position.lineNumber)))
    disposables.push(editor.onDidChangeModelContent(() => {
      if (reparseTimer.current) clearTimeout(reparseTimer.current)
      reparseTimer.current = setTimeout(() => parseModel(editor.getModel()), 300)
    }))
    const activeModel = model
    const language = activeModel.onDidChangeLanguage?.(() => parseModel(editor.getModel()))
    if (language) disposables.push(language)
    return () => {
      disposables.forEach((disposable) => disposable.dispose())
      if (reparseTimer.current) clearTimeout(reparseTimer.current)
      reparseTimer.current = null
    }
  }, [parseModel, snapshot])

  const trimmedQuery = query.trim()
  const matches = useMemo(() => headings.flatMap((heading, index) =>
    heading.text.toLowerCase().includes(trimmedQuery.toLowerCase()) && trimmedQuery ? [index] : []
  ), [headings, trimmedQuery])
  const activeIndex = useMemo(() => nearestHeadingIndex(headings, cursorLine), [cursorLine, headings])

  const navigate = useCallback((heading: DocumentHeading, focusEditor = true) => {
    const { editor, model, markdownPreview, scrollPreviewToHeading, highlightSourceLine } = snapshot
    setCursorLine(heading.line)
    if (!usable(editor, model)) return
    if (markdownPreview) {
      scrollPreviewToHeading?.(heading.text, occurrenceIndex(model, heading))
      return
    }
    editor.revealLineInCenter(heading.line)
    editor.setPosition({ lineNumber: heading.line, column: 1 })
    highlightSourceLine?.(heading.line)
    if (focusEditor) editor.focus()
  }, [snapshot])

  const cycleSearch = () => {
    if (!matches.length) return
    const next = (searchMatchIndex + 1) % matches.length
    setSearchMatchIndex(next)
    navigate(headings[matches[next]], false)
  }

  return <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-surface-2 text-primary" data-editor-outline={sourceEditorPanelId}>
    <header className="border-b border-subtle px-3 py-2"><h2 className="text-sm font-semibold">{t('panels:outline.title')}</h2></header>
    <div className="min-w-0 shrink-0 space-y-2 overflow-hidden border-b border-subtle px-2.5 py-1.5">
      <label className="sr-only" htmlFor={`${panelId}-depth`}>{t('panels:outline.depth')}</label>
      <select id={`${panelId}-depth`} aria-label={t('panels:outline.depth')} value={maxDepth}
        className="box-border block h-7 w-full min-w-0 max-w-full appearance-none rounded-[3px] border border-subtle bg-surface-2 px-2 py-1 text-xs text-primary shadow-none focus:border-focus"
        onChange={(event) => setMaxDepth(Number(event.target.value))}>
        {DEPTH_OPTIONS.map((depth) => <option key={depth} value={depth}>{t('panels:outline.depthOption', { depth })}</option>)}
      </select>
      <div className="relative min-w-0 max-w-full">
        <input ref={searchRef} aria-label={t('panels:outline.search')} value={query} placeholder={t('panels:outline.searchPlaceholder')}
          className="box-border block h-7 w-full min-w-0 max-w-full rounded-[3px] border border-subtle bg-surface-2 px-2 py-1 pr-7 text-xs text-primary placeholder:text-muted shadow-none focus:border-focus"
          onChange={(event) => { setQuery(event.target.value); setSearchMatchIndex(-1) }}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); cycleSearch() } }} />
        {query && <button type="button" aria-label={t('panels:outline.clearSearch')}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded-[3px] p-0.5 text-muted hover:bg-hover hover:text-primary"
          onClick={() => { setQuery(''); setSearchMatchIndex(-1); searchRef.current?.focus() }}><X size={14} /></button>}
      </div>
    </div>
    <div className="min-h-0 min-w-0 flex-1 overflow-auto px-2 py-2">
      {!headings.length ? <div className="flex h-full items-center justify-center px-4 text-center text-sm text-muted">{t('panels:outline.empty')}</div>
        : <ol className="space-y-1">{headings.map((heading, index) => {
          const matchPosition = matches.indexOf(index)
          const active = index === activeIndex
          const matched = matchPosition >= 0
          const focusedMatch = matched && matchPosition === searchMatchIndex
          return <li key={`${heading.line}-${heading.level}-${heading.text}`}><button type="button"
            data-testid="outline-heading-row" data-level={heading.level} data-line={heading.line}
            aria-current={active ? 'location' : undefined}
            className={`outline-heading-row block w-full truncate rounded-r border-l-2 px-2 py-1 text-left transition-colors hover:bg-hover ${heading.level === 1 ? 'text-sm font-semibold' : 'font-normal'} ${heading.level >= 4 ? 'text-xs' : 'text-sm'} ${focusedMatch ? 'border-focus bg-agent text-[var(--text-on-accent)]' : matched ? `${active ? 'border-focus' : 'border-transparent'} bg-warning-tint` : active ? 'border-focus bg-agent/15 text-primary' : 'border-transparent text-primary'}`}
            style={{ paddingLeft: INDENTS[heading.level] }} onClick={() => navigate(heading)}>
            <HighlightedText text={heading.text} query={trimmedQuery} />
          </button></li>
        })}</ol>}
    </div>
  </section>
}
