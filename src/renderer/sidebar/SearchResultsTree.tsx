// =============================================================================
// SearchResultsTree — VS Code-style grouped results: collapsible files, each
// with highlighted match lines (and optional context). Supports keyboard
// navigation, open-at-line, and dismissing a match or a whole file.
// =============================================================================

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CaretRight, CaretDown, X } from '@phosphor-icons/react'
import type { SearchFileResult, SearchMatchRange } from '../../shared/types'
import { getFileIcon } from './FileTreeNode'
import { ItemIcon } from '../workspaceSearch/itemDisplay'
import { CHAT_ROW_KIND, ChatIcon } from '../workspaceSearch/chatDisplay'
import { ARTIFACT_ROW_KIND, ArtifactIcon } from '../workspaceSearch/artifactDisplay'
import { ExtensionHitIcon, RECORD_ROW_KIND, recordTitle } from '../workspaceSearch/extensionDisplay'
import { trimLeading } from './searchDisplay'
import { lookupNodeDecoration, type GitTree } from './gitStatusDecoration'
import { useSearchStore, lineKey } from '../stores/searchStore'
import { useAppStore } from '../stores/appStore'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { setPendingReveal } from '../lib/editor/editorReveal'
import { Tooltip } from '../ui/Tooltip'
import { writeCateFileDrag } from '../drag/fileDragPayload'
import { useT } from '../i18n'

// Uniform row height (px). Both the file-header and code-line rows are forced to
// this height so the windowed (virtualized) list can map scrollTop <-> row index
// with trivial arithmetic — no per-row measurement needed.
const ROW_H = 22
// Extra rows rendered above/below the viewport so fast scrolling never flashes
// blank before the next frame.
const OVERSCAN = 8
const EMPTY_DISMISSED_LINES = new Set<string>()

/** Render a line's text with its match ranges highlighted. */
const Highlighted: React.FC<{ text: string; ranges: SearchMatchRange[] }> = ({ text, ranges }) => {
  if (ranges.length === 0) return <>{text}</>
  const parts: React.ReactNode[] = []
  let cursor = 0
  ranges.forEach((r, i) => {
    if (r.start > cursor) parts.push(<span key={`p${i}`}>{text.slice(cursor, r.start)}</span>)
    parts.push(
      <mark key={`m${i}`} className="bg-surface-6 text-primary rounded-[2px]">
        {text.slice(r.start, r.end)}
      </mark>,
    )
    cursor = Math.max(cursor, r.end)
  })
  if (cursor < text.length) parts.push(<span key="tail">{text.slice(cursor)}</span>)
  return <>{parts}</>
}

const baseName = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i === -1 ? p : p.slice(i + 1)
}
const dirName = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i === -1 ? '' : p.slice(0, i)
}
const extOf = (name: string): string => {
  const i = name.lastIndexOf('.')
  return i === -1 ? '' : name.slice(i + 1)
}

/** Populate a drag with the same MIME types the Explorer uses, so canvas / dock
 *  / terminal / agent drop targets all accept it. For a line drag, also carry
 *  the line + column so canvas/dock drops can open at the match. */
function setFileDrag(e: React.DragEvent, path: string, line?: number, column?: number): void {
  writeCateFileDrag(e.dataTransfer, [path], line == null ? undefined : { path, line, column: column ?? 1 })
  e.dataTransfer.setData('text/plain', path)
  e.dataTransfer.effectAllowed = 'copy'
}

type Row =
  | { kind: 'file'; file: SearchFileResult }
  | { kind: 'line'; file: SearchFileResult; lineIdx: number }

export interface SearchResultsTreeProps {
  resultsRef?: React.MutableRefObject<HTMLDivElement | null>
  /** Visible files (already filtered for dismissed files by the caller). */
  files: SearchFileResult[]
  /** Git decorations for the repo, so file rows tint like the Explorer. */
  git?: GitTree
  /** Isolate collapse state from the sidebar store and disable dismiss actions. */
  isolated?: boolean
  /** Callback-only opening seam for non-sidebar hosts. */
  onOpenLine?: (file: SearchFileResult, lineIdx: number, preserveSurface: boolean) => void
  /** Isolated adapters only: right-click on a line row (REQ-024 AC4). */
  onLineContextMenu?: (file: SearchFileResult, lineIdx: number, event: React.MouseEvent) => void
  /** Explicit hit actionability for isolated adapters; legacy range semantics remain the default. */
  isLineActionable?: (file: SearchFileResult, lineIdx: number) => boolean
  /** Marks this tree as the owning surface's primary scroll region. */
  scrollRegion?: boolean
  /** Optional sticky content rendered at the end of this scroll region. */
  footer?: React.ReactNode
  /** Context Service REQ-020 AC1: the highlighted row and whether the user chose
   *  it (a click or an arrow key) rather than the default highlight. Reset to
   *  `false` on each new search (`searchKey`), or — when the host passes no
   *  key — on each new `files` array. */
  onHighlightChange?: (row: { file: SearchFileResult; lineIdx: number | null } | null, userChosen: boolean) => void
  /** Changes on each new search; a re-render or Load more keeps the choice (GAP-006). */
  searchKey?: unknown
}

export const SearchResultsTree: React.FC<SearchResultsTreeProps> = ({ files, git, isolated = false, onOpenLine, onLineContextMenu, isLineActionable, scrollRegion = false, footer, resultsRef, onHighlightChange, searchKey }) => {
  const t = useT()
  const storeCollapsed = useSearchStore((s) => s.collapsed)
  const storeDismissedLines = useSearchStore((s) => s.dismissedLines)
  const storeToggleCollapse = useSearchStore((s) => s.toggleCollapse)
  const dismissFile = useSearchStore((s) => s.dismissFile)
  const dismissLine = useSearchStore((s) => s.dismissLine)
  const [localCollapsed, setLocalCollapsed] = useState<Set<string>>(() => new Set())
  const collapsed = isolated ? localCollapsed : storeCollapsed
  const dismissedLines = isolated ? EMPTY_DISMISSED_LINES : storeDismissedLines
  const toggleCollapse = useCallback((path: string): void => {
    if (!isolated) {
      storeToggleCollapse(path)
      return
    }
    setLocalCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [isolated, storeToggleCollapse])

  // The first result row: a file's first line, or an artifact's own row.
  const initialSelection = isolated && files.length > 0 && !files[0].artifact ? 1 : 0
  const [selected, setSelected] = useState(initialSelection)
  const selectedRef = useRef(initialSelection)

  const [userChosen, setUserChosen] = useState(false)
  const highlightChangeRef = useRef(onHighlightChange)
  highlightChangeRef.current = onHighlightChange

  /** Highlight a row without counting it as the user's choice (context menu).
   *  Moving the highlight to ANOTHER row this way ends any earlier choice. */
  const select = (index: number): void => {
    if (index !== selectedRef.current) setUserChosen(false)
    selectedRef.current = index
    setSelected(index)
  }
  /** Highlight a row as the user's deliberate choice: a click or an arrow key (REQ-020 AC1). */
  const choose = (index: number): void => {
    select(index)
    setUserChosen(true)
  }

  // A new search returns to the default highlight, which is not a choice. A
  // parent re-render or Load more is not a new search (GAP-006, GAP-007).
  const resetToken = searchKey !== undefined ? searchKey : files
  useEffect(() => { setUserChosen(false) }, [resetToken])

  // --- Virtualization state. Only the rows intersecting the viewport (plus a
  // small overscan) are mounted, so a query with thousands of matches stays
  // responsive. Default the viewport to a plausible height so the very first
  // render is already windowed (avoids momentarily committing every row).
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportH, setViewportH] = useState(600)
  const rafRef = useRef<number | null>(null)

  // Build the flat list of visible rows (file headers + non-dismissed match lines).
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    for (const file of files) {
      out.push({ kind: 'file', file })
      if (collapsed.has(file.path)) continue
      file.lines.forEach((ln, lineIdx) => {
        if (dismissedLines.has(lineKey(file.path, ln.line))) return
        out.push({ kind: 'line', file, lineIdx })
      })
    }
    return out
  }, [files, collapsed, dismissedLines])

  // Per-file count of matches still visible (excludes dismissed match lines).
  const visibleCount = useMemo(() => {
    const m = new Map<string, number>()
    for (const file of files) {
      if (isolated) {
        m.set(file.path, file.matchCount)
        continue
      }
      let c = 0
      for (const ln of file.lines) {
        if (dismissedLines.has(lineKey(file.path, ln.line))) continue
        c += ln.ranges.length
      }
      m.set(file.path, c)
    }
    return m
  }, [files, dismissedLines, isolated])

  // Keep the selected index within bounds as rows change.
  useEffect(() => {
    if (selected >= rows.length) {
      const next = Math.max(0, rows.length - 1)
      selectedRef.current = next
      setSelected(next)
    }
  }, [rows.length, selected])

  useEffect(() => {
    const row = rows[selected]
    highlightChangeRef.current?.(row ? { file: row.file, lineIdx: row.kind === 'line' ? row.lineIdx : null } : null, userChosen)
  }, [rows, selected, userChosen])

  // Track the scroll viewport height (measured before paint so the first frame
  // is already windowed) and react to sidebar resizes.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = (): void => setViewportH(el.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => {
      ro.disconnect()
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  // Keep the keyboard-selected row visible: since off-screen rows aren't mounted,
  // we scroll by arithmetic instead of relying on the element's scrollIntoView.
  useEffect(() => {
    const el = containerRef.current
    if (!el || rows.length === 0) return
    const top = selected * ROW_H
    const bottom = top + ROW_H
    if (top < el.scrollTop) el.scrollTop = top
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight
  }, [selected, rows.length])

  // rAF-throttle scroll updates to one windowing recompute per frame.
  const onScroll = (): void => {
    if (rafRef.current != null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      const el = containerRef.current
      if (el) setScrollTop(el.scrollTop)
    })
  }

  const total = rows.length
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const endIdx = Math.min(total, Math.ceil((scrollTop + viewportH) / ROW_H) + OVERSCAN)
  const visibleRows = rows.slice(startIdx, endIdx)

  const openLine = (file: SearchFileResult, lineIdx: number, preserveSurface = false): void => {
    if (onOpenLine) {
      onOpenLine(file, lineIdx, preserveSurface)
      return
    }
    const wsId = useAppStore.getState().selectedWorkspaceId
    if (!wsId) return
    const ln = file.lines[lineIdx]
    const column = (ln.ranges[0]?.start ?? 0) + 1
    const panelId = openFileAsPanel(wsId, file.path, undefined, { target: 'dock', zone: 'center' })
    setPendingReveal(panelId, { line: ln.line, column })
  }

  const activate = (row: Row, preserveSurface = false): void => {
    // An artifact's row is the result itself: it opens, it does not fold.
    if (row.kind === 'file' && row.file.artifact) openLine(row.file, 0, preserveSurface)
    else if (row.kind === 'file') toggleCollapse(row.file.path)
    else if (!isolated || !isLineActionable || isLineActionable(row.file, row.lineIdx)) {
      openLine(row.file, row.lineIdx, preserveSurface)
    }
  }

  const nextLineIndex = (start: number, direction: -1 | 1): number => {
    if (!isolated) return Math.max(0, Math.min(rows.length - 1, start + direction))
    for (let candidate = start + direction; candidate >= 0 && candidate < rows.length; candidate += direction) {
      if (rows[candidate]?.kind === 'line' || rows[candidate]?.file.artifact) return candidate
    }
    return start
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.target !== e.currentTarget) return
    if (rows.length === 0) return
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        choose(nextLineIndex(selectedRef.current, 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        choose(nextLineIndex(selectedRef.current, -1))
        break
      case 'ArrowRight': {
        const row = rows[selectedRef.current]
        if (row?.kind === 'file' && collapsed.has(row.file.path)) {
          e.preventDefault()
          toggleCollapse(row.file.path)
        }
        break
      }
      case 'ArrowLeft': {
        const row = rows[selectedRef.current]
        if (row?.kind === 'file' && !collapsed.has(row.file.path)) {
          e.preventDefault()
          toggleCollapse(row.file.path)
        }
        break
      }
      case 'Enter': {
        const row = rows[selectedRef.current]
        if (row) {
          e.preventDefault()
          activate(row, e.shiftKey)
        }
        break
      }
    }
  }

  return (
    <div
      ref={(element) => {
        containerRef.current = element
        if (resultsRef) resultsRef.current = element
      }}
      // mr-1.5 insets the scroll box (and its right-edge scrollbar) 6px inboard
      // so the scrollbar no longer sits under the 6px sidebar resize handle and
      // they stop stealing each other's drags.
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none mr-1.5"
      tabIndex={0}
      data-testid="search-results"
      data-keynav=""
      data-scroll-region={scrollRegion ? 'true' : undefined}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
    >
      {/* Tall spacer = full scroll height; the windowed slice below is absolutely
          positioned and translated down to the first visible row. */}
      <div style={{ height: total * ROW_H, position: 'relative', width: '100%' }}>
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            transform: `translateY(${startIdx * ROW_H}px)`,
          }}
        >
          {visibleRows.map((row, i) => {
            const idx = startIdx + i
            const isSel = selected === idx
            if (row.kind === 'file') {
              const file = row.file
              const isCollapsed = collapsed.has(file.path)
              const dir = dirName(file.relativePath)
              const count = visibleCount.get(file.path) ?? file.matchCount
              const fileIcon = getFileIcon(extOf(file.relativePath), false, false)
              // Tint the file name by git status, exactly like the Explorer.
              const { decoration } = lookupNodeDecoration(git, file.path, false)
              // eslint-disable-next-line i18next/no-literal-string -- CSS class
              const nameColor = decoration ? decoration.colorClass : 'text-primary'
              return (
                <div
                  key={`f:${file.path}`}
                  data-testid="search-file"
                  data-path={file.path}
                  data-selected={isSel}
                  className={`group flex items-center gap-1.5 pl-2 pr-2 text-xs cursor-pointer min-w-0 mx-1.5 my-0.5 rounded-lg ${
                    isSel
                      ? `bg-surface-5 ring-1 ring-inset ${isolated ? 'ring-[var(--focus-blue)]' : 'ring-blue-500/40'}`
                      : 'hover:bg-surface-5'
                  }`}
                  style={{ height: ROW_H }}
                  onClick={() => {
                    if (isolated) containerRef.current?.focus()
                    choose(idx)
                    if (!file.artifact) toggleCollapse(file.path)
                  }}
                  onDoubleClick={(e) => { if (file.artifact) openLine(file, 0, e.shiftKey) }}
                  onContextMenu={(e) => {
                    if (!file.artifact || !onLineContextMenu) return
                    e.preventDefault()
                    select(idx)
                    onLineContextMenu(file, 0, e)
                  }}
                  title={file.artifact ? file.artifact.label : file.item || file.record || file.chat ? file.itemLocation : file.relativePath}
                  draggable={!file.item && !file.record && !file.chat && !file.artifact}
                  onDragStart={(e) => { if (!file.item && !file.record && !file.chat && !file.artifact) setFileDrag(e, file.path) }}
                  {...(file.artifact ? { 'data-item-kind': ARTIFACT_ROW_KIND, 'data-artifact-id': file.artifact.id } : file.record ? { 'data-item-kind': RECORD_ROW_KIND, 'data-extension': file.record.extension } : file.item ? { 'data-item-kind': file.item.kind } : file.chat ? { 'data-item-kind': CHAT_ROW_KIND } : {})}
                >
                  <span className="flex-shrink-0 text-muted">
                    {file.artifact ? <span className="inline-block w-3" /> : isCollapsed ? <CaretRight size={12} /> : <CaretDown size={12} />}
                  </span>
                  <span className="flex-shrink-0 flex items-center" style={file.item || file.record || file.chat || file.artifact ? undefined : { color: fileIcon.color }}>
                    {file.artifact ? <ArtifactIcon /> : file.chat ? <ChatIcon /> : file.record ? <ExtensionHitIcon item={file.record} /> : file.item ? <ItemIcon item={file.item} /> : fileIcon.icon}
                  </span>
                  <span
                    className={`truncate flex-shrink-0 max-w-[60%] ${nameColor} ${
                      decoration?.strike ? 'line-through' : ''
                    }`}
                  >
                    {file.artifact ? file.artifact.label : file.chat ? file.chat.title : file.record ? recordTitle(file.record) : file.item ? file.item.title : baseName(file.relativePath)}
                  </span>
                  {file.artifact ? null : file.item || file.record || file.chat
                    ? file.itemLocation && <span className="text-secondary text-[10px] truncate min-w-0">{file.itemLocation}</span>
                    : dir && <span className="text-secondary text-[10px] truncate min-w-0">{dir}</span>}
                  <span className="ml-auto flex-shrink-0 flex items-center gap-1 pl-1">
                    {!file.artifact && <span className="text-secondary text-[10px] tabular-nums rounded-full bg-surface-6 px-1.5 leading-4 group-hover:hidden">
                      {count}
                    </span>}
                    {!isolated && (
                      <Tooltip label={t('workspace:searchResults.dismissFile')}>
                        <button
                          className="hidden group-hover:flex text-muted hover:text-primary"
                          aria-label={t('workspace:searchResults.dismissFile')}
                          onClick={(e) => {
                            e.stopPropagation()
                            dismissFile(file.path)
                          }}
                        >
                          <X size={12} />
                        </button>
                      </Tooltip>
                    )}
                  </span>
                </div>
              )
            }

            const { file, lineIdx } = row
            const ln = file.lines[lineIdx]
            const actionable = isolated && isLineActionable
              ? isLineActionable(file, lineIdx)
              : ln.ranges.length > 0
            const isContext = !actionable
            // Show the line with only leading whitespace trimmed; the row
            // truncates on the RIGHT (CSS), like VS Code — no left "…" clipping,
            // so leading context stays readable.
            const full = trimLeading(ln.text, ln.ranges)
            return (
              <div
                key={`l:${file.path}:${ln.line}:${lineIdx}`}
                data-testid="search-line"
                data-path={file.path}
                data-line={ln.line}
                data-selected={isSel}
                className={`group flex items-center gap-1.5 pr-1 text-xs cursor-pointer mx-1.5 my-0.5 rounded-lg ${
                  isSel
                    ? `bg-surface-5 ring-1 ring-inset ${isolated ? 'ring-[var(--focus-blue)]' : 'ring-blue-500/40'}`
                    : 'hover:bg-surface-5'
                }`}
                style={{ paddingLeft: 20, height: ROW_H }}
                onClick={(e) => {
                  if (isolated) containerRef.current?.focus()
                  choose(idx)
                  // REQ-024 AC1: in the workspace-search surface a single click selects.
                  if (!isContext && !isolated) openLine(file, lineIdx, e.shiftKey)
                }}
                onDoubleClick={(e) => { if (isolated && !isContext) openLine(file, lineIdx, e.shiftKey) }}
                onContextMenu={(e) => {
                  if (!onLineContextMenu || isContext) return
                  e.preventDefault()
                  select(idx)
                  onLineContextMenu(file, lineIdx, e)
                }}
                draggable={!file.item && !file.record && !file.chat}
                onDragStart={(e) => { if (!file.item && !file.record && !file.chat) setFileDrag(e, file.path, ln.line, (ln.ranges[0]?.start ?? 0) + 1) }}
              >
                <span className="flex-shrink-0 text-muted text-[10px] tabular-nums text-left select-none min-w-[1.6rem]">
                  {ln.label ?? `:${ln.line}`}
                </span>
                <span className={`truncate min-w-0 font-mono ${isContext ? 'text-muted' : 'text-primary'}`}>
                  <Highlighted text={full.text} ranges={full.ranges} />
                </span>
                {!isolated && !isContext && (
                  <Tooltip label={t('workspace:searchResults.dismissMatch')}>
                    <button
                      className="ml-auto hidden group-hover:flex flex-shrink-0 text-muted hover:text-primary"
                      aria-label={t('workspace:searchResults.dismissMatch')}
                      onClick={(e) => {
                        e.stopPropagation()
                        dismissLine(file.path, ln.line)
                      }}
                    >
                      <X size={12} />
                    </button>
                  </Tooltip>
                )}
              </div>
            )
          })}
        </div>
      </div>
      {footer}
    </div>
  )
}
