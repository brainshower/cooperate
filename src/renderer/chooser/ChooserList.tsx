// =============================================================================
// The chooser's list (Build Spec C-31, C-34, C-38; REQ-021 to REQ-026): the
// groups of rows, the earlier-sessions menu on the first heading, the button that counts what opens, and the footer's ways
// to a new workspace or server. An open row goes to the window that has it. Ticks and picked canvases are kept by row, so a
// server's refreshed list replaces its rows without unticking or moving focus.
// =============================================================================

import { useEffect, useMemo, useRef, useState } from 'react'
import { CaretDown, FolderOpen, HardDrives, Plus } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn } from '../ui/Modal'
import type { ChooserData, OpenEntry, OpenTarget } from '../../shared/workspaceChooser'
import { ChooserMenu } from './ChooserMenu'
import { ChooserRow } from './ChooserRow'
import { RemoveServerEntry } from './RemoveServerEntry'
import { ForgetServerStep, ServerHeadingMore } from './ForgetServer'
import { useChooserStore } from './chooserStore'
import { useCantOpenStore } from './CantOpenDialog'
import {
  atCap, chooserGroups, initialTicks, openEntries, sessionTicks, sessionWhen,
  type ChooserGroupModel, type ChooserMode, type ChooserRowModel,
} from './chooserModel'
import '../settings/settingsDialog.css'

export interface ChooserOpenRequest {
  entries: OpenEntry[]
  target: OpenTarget
  /** At launch: the saved session the ticks came from (its windows). */
  session?: number
}

export function ChooserList({
  data,
  mode,
  colorOf,
  onOpen,
  onGoTo,
  onRemoveEntry,
  onNewWorkspace,
  onAddServer,
  onClose,
  onForgotten,
  suspended = false,
}: {
  data: ChooserData
  mode: ChooserMode
  colorOf?: (rootPath: string) => string | undefined
  onOpen: (request: ChooserOpenRequest) => void
  /** An open row was chosen: go to it, where it is open (REQ-026 AC5); nothing ticked opens. */
  onGoTo: (row: ChooserRowModel) => void
  /** Remove from list; resolves to whether it was removed. */
  onRemoveEntry: (remove: ChooserRowModel['remove']) => Promise<boolean>
  onNewWorkspace: () => void
  onAddServer: () => void
  onClose: () => void
  /** A server was forgotten: what to list is read again. */
  onForgotten?: () => void
  suspended?: boolean
}) {
  const t = useT()
  const openExisting = useChooserStore(state => state.openExisting)
  const groups = useMemo(() => chooserGroups(data, mode), [data, mode])
  const rows = useMemo(() => groups.flatMap(group => group.rows), [groups])
  const [ticks, setTicks] = useState<Set<string>>(() => useChooserStore.getState().afterClose ? new Set() : initialTicks(groups))
  const [session, setSession] = useState<number | undefined>(() => mode === 'launch' ? data.sessions[0]?.savedAt : undefined)
  const [canvases, setCanvases] = useState<Map<string, string>>(() => new Map())
  const [focusKey, setFocusKey] = useState<string | undefined>(undefined)
  const [removing, setRemoving] = useState<ChooserRowModel | null>(null)
  const [forgetting, setForgetting] = useState<{ id: string; label: string } | null>(null)
  const [sessionsMenu, setSessionsMenu] = useState(false)
  const openRef = useRef<HTMLButtonElement>(null)
  const sessionsRef = useRef<HTMLButtonElement>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  const tickable = rows.filter(row => !row.open)
  const openCount = data.open.length
  const tickedRows = tickable.filter(row => ticks.has(row.key))
  const capped = atCap(tickedRows.length, openCount)
  // Focus moves over every row, open ones too; it starts on the first that can be ticked.
  const focusRow = rows.find(row => row.key === focusKey) ?? tickable[0] ?? rows[0]

  // Focus on open: the button (REQ-021 AC1); with nothing ticked it is disabled, so the
  // first row (the list's one tab stop) takes it and ↑ / ↓ work at once (B.5).
  // A message over it already holds focus (at launch, "Can't open" shows before the list
  // comes back, C-45): it keeps it, and the list takes focus back once the last one closes.
  const firstRow = useRef(focusRow?.key)
  const messageShowing = useCantOpenStore(state => state.failures.length > 0)
  const mounted = useRef(false)
  useEffect(() => {
    const first = !mounted.current
    mounted.current = true
    if (suspended || messageShowing || document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) return
    // After a message, only when focus fell to the page (nothing else took it).
    if (!first && document.activeElement && document.activeElement !== document.body) return
    if (openRef.current && !openRef.current.disabled) openRef.current.focus()
    else if (firstRow.current) rowRefs.current.get(firstRow.current)?.focus()
  }, [messageShowing, suspended])
  // A refreshed list drops a ticked row that went: it isn't ticked any more.
  useEffect(() => {
    setTicks(current => {
      const kept = new Set([...current].filter(key => rows.some(row => row.key === key && !row.open)))
      return kept.size === current.size ? current : kept
    })
  }, [rows])

  const toggle = (row: ChooserRowModel) => {
    if (row.open) return
    setTicks(current => {
      const next = new Set(current)
      if (next.has(row.key)) next.delete(row.key)
      else if (!atCap(next.size, openCount)) next.add(row.key)
      return next
    })
    setFocusKey(row.key)
  }

  const open = () => {
    if (!tickedRows.length) return
    onOpen({
      entries: openEntries(groups, ticks, canvases),
      target: mode === 'launch' ? 'launch' : 'new-window',
      ...(mode === 'launch' && session !== undefined ? { session } : {}),
    })
  }

  const moveFocus = (step: number) => {
    if (!rows.length) return
    const index = Math.max(0, rows.findIndex(row => row.key === focusRow?.key))
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + step))]
    setFocusKey(next.key)
    rowRefs.current.get(next.key)?.focus()
  }

  const remove = async (row: ChooserRowModel) => {
    if (row.remove.kind === 'server') {
      setRemoving(row)
      return
    }
    // A local row leaves at once; focus goes to the next row (or the one before).
    const index = tickable.findIndex(item => item.key === row.key)
    const next = tickable[index + 1] ?? tickable[index - 1]
    if (await onRemoveEntry(row.remove)) {
      setTicks(current => { const kept = new Set(current); kept.delete(row.key); return kept })
      if (next) { setFocusKey(next.key); requestAnimationFrame(() => rowRefs.current.get(next.key)?.focus()) }
    }
  }

  // Retain the selected session, rows and canvases while browsing for a folder.
  if (suspended) return null
  if (forgetting) {
    return (
      <ForgetServerStep
        server={forgetting.label}
        recordId={forgetting.id}
        onBack={() => setForgetting(null)}
        onDone={() => {
          setForgetting(null)
          onForgotten?.()
          // Focus goes to the list's first row (C-44).
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-chooser-row]')?.focus())
        }}
      />
    )
  }

  if (removing) {
    return (
      <RemoveServerEntry
        workspace={removing.name}
        server={removing.server ?? ''}
        onBack={() => setRemoving(null)}
        onRemove={async () => {
          const removed = await onRemoveEntry(removing.remove)
          if (removed) {
            setTicks(current => { const kept = new Set(current); kept.delete(removing.key); return kept })
            setRemoving(null)
          }
          return removed
        }}
      />
    )
  }

  const heading = (group: ChooserGroupModel) => {
    if (group.id === 'previous' && data.sessions.length > 1) {
      return (
        <div data-chooser-group={group.id} className="px-[10px] pb-1 pt-[10px] text-[12px] leading-[18px] text-muted">
          <button
            ref={sessionsRef}
            type="button"
            data-chooser-sessions
            aria-haspopup="menu"
            aria-expanded={sessionsMenu}
            className={`group/sessions inline-flex items-center gap-[5px] ${sessionsMenu ? 'text-secondary' : 'hover:text-secondary focus-visible:text-secondary'}`}
            onClick={() => setSessionsMenu(!sessionsMenu)}
          >
            {t('workspace:chooser.groups.previousSession')}
            <CaretDown size={12} className={sessionsMenu ? '' : 'invisible group-hover/sessions:visible group-focus-visible/sessions:visible'} />
          </button>
          {sessionsMenu && sessionsRef.current && (
            <ChooserMenu
              use="sessions"
              anchor={sessionsRef.current}
              width={242}
              offset={6}
              dx={-4}
              onClose={() => setSessionsMenu(false)}
              items={data.sessions.map(saved => {
                const when = sessionWhen(saved.savedAt, Date.now())
                return {
                  key: String(saved.savedAt),
                  label: when.day === 'date'
                    ? t('workspace:chooser.sessions.date', { date: when.date, time: when.time })
                    : t(`workspace:chooser.sessions.${when.day}`, { time: when.time }),
                  current: saved.savedAt === session,
                  onChoose: () => { setSession(saved.savedAt); setTicks(sessionTicks(groups, saved)) },
                }
              })}
            />
          )}
        </div>
      )
    }
    return (
      <div data-chooser-group={group.id} className={`flex items-center gap-[6px] px-[10px] pb-1 pt-[10px] text-[12px] leading-[18px] text-muted ${group.serverId ? 'group/server pr-0' : ''}`}>
        {group.server ? <>
          <HardDrives size={12} />
          {group.server}
          {group.serverId && <ServerHeadingMore server={group.server} onForget={() => setForgetting({ id: group.serverId!, label: group.server! })} />}
        </> : t(`workspace:chooser.groups.${group.id === 'previous' ? 'previousSession' : group.id === 'open-now' ? 'openNow' : 'earlier'}`)}
      </div>
    )
  }

  return (
    <div
      data-chooser-step="list"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          // Mid-session it closes; at launch it does nothing (REQ-022 AC4).
          if (mode === 'mid-session') onClose()
        } else if (event.key === 'Enter' && (event.target as HTMLElement).closest('[data-chooser-row]')) {
          event.preventDefault()
          const openRow = rows.find(row => row.open && row.key === (event.target as HTMLElement).closest<HTMLElement>('[data-chooser-row]')?.dataset.rowKey)
          if (openRow) onGoTo(openRow)
          else open()
        }
      }}
    >
      <h1 data-chooser-title className="px-6 pb-4 pt-6 text-[18px] font-semibold leading-[26px] tracking-[-0.1px] text-primary">{t('workspace:chooser.title')}</h1>
      <div
        data-chooser-list
        role="listbox"
        aria-multiselectable="true"
        className="mx-6 max-h-[min(420px,calc(100vh-300px))] overflow-y-auto rounded-[9px] border border-subtle bg-surface-0 p-[6px]"
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            moveFocus(event.key === 'ArrowDown' ? 1 : -1)
          } else if (event.key === ' ' && (event.target as HTMLElement).matches('[data-chooser-row]')) {
            event.preventDefault()
            const row = rows.find(item => item.key === (event.target as HTMLElement).dataset.rowKey)
            if (row?.open) onGoTo(row)
            else if (row) toggle(row)
          } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
            event.preventDefault()
            ;(event.target as HTMLElement).querySelector<HTMLButtonElement>('[data-chooser-row-more]')?.click()
          }
        }}
      >
        {groups.map(group => (
          <div key={group.id} role="group">
            {heading(group)}
            {group.rows.map(row => (
              <ChooserRow
                key={row.key}
                ref={element => { if (element) rowRefs.current.set(row.key, element); else rowRefs.current.delete(row.key) }}
                row={row}
                ticked={ticks.has(row.key)}
                disabled={capped}
                focused={focusRow?.key === row.key}
                canvas={canvases.get(row.key) ?? row.canvas}
                color={row.rootPath ? colorOf?.(row.rootPath) : undefined}
                onToggle={() => toggle(row)}
                onGoTo={() => onGoTo(row)}
                onFocus={() => setFocusKey(row.key)}
                onCanvas={canvas => setCanvases(current => new Map(current).set(row.key, canvas))}
                onRemove={() => { void remove(row) }}
              />
            ))}
          </div>
        ))}
      </div>
      {capped && (
        <p data-chooser-cap-line role="status" className="px-6 pt-[10px] text-[12.5px] leading-[18px] text-muted">{t('workspace:chooser.cap')}</p>
      )}
      <div data-chooser-actions className="flex items-center justify-end gap-2 px-6 pt-4">
        <button ref={openRef} type="button" data-chooser-open data-testid="chooser-open" className={btn.primary} disabled={!tickedRows.length} onClick={open}>
          {t('workspace:chooser.openCount', { count: tickedRows.length })}
        </button>
      </div>
      <div data-chooser-actions className="mt-4 flex flex-wrap gap-2 border-t border-subtle px-6 pb-[22px] pt-4 [&>button]:px-[10px]">
        <button type="button" data-testid="workspace-chooser-new" className={btn.secondary} onClick={onNewWorkspace}>
          <Plus size={13} />
          {t('workspace:chooser.newWorkspace')}
        </button>
        <button type="button" className={btn.secondary} data-testid="workspace-chooser-existing" onClick={openExisting}>
          <FolderOpen size={15} />
          {t('workspace:chooser.openExisting')}
        </button>
        <button type="button" data-testid="chooser-add-server" className={btn.secondary} onClick={onAddServer}>
          <HardDrives size={12} />
          {t('workspace:chooser.addServer')}
        </button>
      </div>
    </div>
  )
}
