import { terminalActorForPanel } from '../lib/agent/terminalActor'
import { showTransientNotice } from '../ui/transientNoticeStore'
import React, { useMemo, useState, useCallback, useRef } from 'react'
import { useShallow } from 'zustand/shallow'
import { CaretDown, CaretUp, DotsSixVertical } from '@phosphor-icons/react'
import type { WorkspaceState, PanelState, WindowPanelInfo } from '../../shared/types'
import { useStatusStore } from '../stores/statusStore'
import { useAppStore } from '../stores/appStore'
import { revealPanel } from '../lib/workspace/panelReveal'
import { terminalRegistry } from '../lib/terminal/terminalRegistry'
import { closePanelWithConfirm } from '../lib/closePanelWithConfirm'
import { openSidebarPanelMenu } from './sidebarPanelMenu'
import { panelRowLabel } from '../lib/panelTitle'
import { useAgentInfoByPanel } from '../hooks/useAgentPanelInfo'
import { getAgentLogo } from '../lib/agent/agentLogos'
import { recordHumanPanelWrite } from '../lib/panelWriteHistory'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { currentAgentWindowGoal } from '../lib/agent/agentWindowTitle'
import { TerminalPanelRow, type PanelRenameProps } from './WorkspacePanelRow'
import { useRovingRows } from '../nav/useRovingRows'
import { useWorkspaceSidebarTree } from './workspaceSidebarData'
import { useT } from '../i18n'
import { shownText } from '../../shared/i18n/messageError'
import { WINDOW_KINDS, windowGroupingForRoot, type WindowKind } from '../../shared/navSidebar'
import { useNavStore } from '../nav/navStore'
import { useChatsStore } from '../stores/chatsStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'

const EMPTY_PORTS: Record<string, number[]> = {}
async function focusWorkspacePanel(workspaceId: string, panelId: string): Promise<void> {
  await revealPanel(workspaceId, panelId, { retry: true })
}

/** The left sidebar's Windows section, ordered by displayed window name. */
export function WorkspaceContents({ workspace }: {
  workspace: WorkspaceState
  /** Kept for callers; the section has no workspace header any more. */
  onRename?: () => void
  embedded?: boolean
}) {
  const t = useT()
  const grouped = useNavStore(state => windowGroupingForRoot(state.nav, workspace.rootPath) === 'kind')
  const savedKindOrder = useNavStore(state => state.nav.windowKindOrder)
  const [dragKind, setDragKind] = useState<WindowKind | null>(null)
  const [dropTarget, setDropTarget] = useState<{ kind: WindowKind; edge: 'before' | 'after' } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  useRovingRows(listRef)
  // Listening ports per ptyId for this workspace. Returned as a FLAT map so
  // `useShallow` can compare it entry-by-entry: the per-terminal port arrays are
  // stable references while unchanged, so the memoized snapshot stays referentially
  // stable and `useSyncExternalStore` doesn't re-render forever. (Wrapping this in
  // an outer `{ listeningPorts }` object defeated useShallow — the wrapper was a
  // fresh object every render, so the snapshot never compared equal → infinite loop.)
  const portsByPty = useStatusStore(useShallow((s) => {
    const ws = s.workspaces[workspace.id]
    if (!ws) return EMPTY_PORTS
    return Object.fromEntries(
      Object.entries(ws.terminals).map(([id, terminal]) => [id, terminal.listeningPorts]),
    )
  }))
  const agentInfoByPanel = useAgentInfoByPanel(workspace.id)


  const { canvasPanels, childrenByCanvas, orphanCanvasChildren, freePanels,
    detachedCanvases, detachedChildrenByCanvas, detachedTopLevel } = useWorkspaceSidebarTree(workspace.id)

  // Agent goals can change without a panel record changing.
  useChatsStore(state => state.chatsByRoot[workspace.rootPath])
  useAgentOverviewStore(state => state.workspaces[workspace.id])
  useCateAgentStore(state => state.activeChatByPanel)


  // Ports in the status store are keyed by ptyId, but panel rows are keyed by
  // panelId. Translate via terminalRegistry so the indicators on the workspace
  // overview line up. (Agent state/name/logo come pre-mapped from
  // useAgentInfoByPanel.)
  const portsByPanel = useMemo(() => {
    const out: Record<string, number[]> = {}
    for (const [ptyId, ports] of Object.entries(portsByPty)) {
      const pid = terminalRegistry.panelIdForPty(ptyId)
      if (pid) out[pid] = ports
    }
    return out
  }, [portsByPty])

  // Per-panel rename state (distinct from the workspace rename above). When set,
  // the matching panel row renders an inline input in place of its label.
  const [renamingPanelId, setRenamingPanelId] = useState<string | null>(null)
  const [panelRenameValue, setPanelRenameValue] = useState('')
  const [panelRenameError, setPanelRenameError] = useState<string>()
  const panelRenamePendingRef = useRef(false)
  // The value the rename input was seeded with. The seed is the row's DERIVED
  // label (file basename / browser URL / type when the panel has no title), so
  // committing it unchanged would freeze that derived label as a permanent
  // user title (titleUserOverridden) — only write when the user actually edited.
  const panelRenameSeedRef = useRef('')

  const beginPanelRename = useCallback((panelId: string, currentTitle: string) => {
    setPanelRenameError(undefined)
    panelRenameSeedRef.current = currentTitle
    setPanelRenameValue(currentTitle)
    setRenamingPanelId(panelId)
  }, [])

  const handlePanelRenameSubmit = useCallback((panelId: string) => {
    if (panelRenamePendingRef.current) return
    const trimmed = panelRenameValue.trim()
    if (!trimmed || trimmed === panelRenameSeedRef.current) { setRenamingPanelId(null); return }
    const complete = () => { recordHumanPanelWrite(workspace.id, panelId, 'rename'); setRenamingPanelId(null); setPanelRenameError(undefined) }
    const failed = (error: unknown) => {
      const detail = shownText(error instanceof Error ? error.message : String(error))
      setPanelRenameError(detail)
      if (terminalActorForPanel(workspace.id, panelId)) {
        const text = t('workspace:sidebar.nav.chatMenu.renameFailed', { error: detail })
        showTransientNotice({ state: 'warning', lead: text, text })
      }
    }
    try {
      const result = useAppStore.getState().renamePanelByUser(workspace.id, panelId, trimmed)
      if (result && typeof result.then === 'function') {
        panelRenamePendingRef.current = true
        void result.then(complete).catch(failed)
          .finally(() => { panelRenamePendingRef.current = false })
      } else complete()
    } catch (error) { failed(error) }
  }, [panelRenameValue, workspace.id, t])

  const handleClosePanel = useCallback(async (panelId: string) => {
    // Routes canvas panels through the move/delete/close flow (closing a canvas
    // from the sidebar previously skipped it and orphaned the children).
    await closePanelWithConfirm(workspace.id, panelId)
  }, [workspace.id])

  const handlePanelContextMenu = useCallback((e: React.MouseEvent, panelId: string, currentTitle: string) =>
    openSidebarPanelMenu(e, { location: 'local', workspaceId: workspace.id, panelId },
      () => beginPanelRename(panelId, currentTitle)), [beginPanelRename, workspace.id])

  const handleDetachedContextMenu = useCallback((e: React.MouseEvent, panelId: string) =>
    openSidebarPanelMenu(e, { location: 'detached', workspaceId: workspace.id, panelId }, () => {}), [workspace.id])

  const handlePanelClick = useCallback(async (e: React.MouseEvent, panelId: string) => {
    e.stopPropagation()
    await focusWorkspacePanel(workspace.id, panelId)
  }, [workspace.id])

  // Detached rows use the owner window’s agent state, logo and ports.
  // Clicking a row reveals the panel in that window.
  const renderDetachedRow = (p: WindowPanelInfo, canvasName?: string) => {
    const onClick = (e: React.MouseEvent): void => {
      e.stopPropagation()
      void window.electronAPI.focusWindowPanel(p.panelId)
    }
    const titleHint = t('workspace:contents.inOtherWindow', { title: p.title })
    return (
        <TerminalPanelRow
          key={p.panelId}
          panel={{ id: p.panelId, type: p.type, title: p.title }}
          indent={false}
          canvasName={canvasName}
          agentState={p.agentState}
          agentLogo={getAgentLogo(p.agentName ?? null)}
          hasPorts={!!p.hasPorts}
          onClick={onClick}
          onContextMenu={(e) => handleDetachedContextMenu(e, p.panelId)}
          titleHint={titleHint}
        />
      )
  }

  const renderPanelRow = (p: PanelState, canvasName?: string) => {
    const label = (p.type === 'cateAgent' ? currentAgentWindowGoal(p.id) : null) ?? panelRowLabel(p)
    const isRenaming = renamingPanelId === p.id
    const rename: PanelRenameProps = {
      renameValue: isRenaming ? panelRenameValue : null,
      error: panelRenameError,
      onRenameChange: setPanelRenameValue,
      onRenameSubmit: () => handlePanelRenameSubmit(p.id),
      onRenameCancel: () => setRenamingPanelId(null),
      onBeginRename: () => beginPanelRename(p.id, label),
      onContextMenu: (e) => handlePanelContextMenu(e, p.id, label),
    }
    const info = agentInfoByPanel[p.id]
    return (
        <TerminalPanelRow
          key={p.id}
          panel={p}
          indent={false}
          canvasName={canvasName}
          agentState={info?.state}
          agentLogo={info?.logo}
          hasPorts={(portsByPanel[p.id]?.length ?? 0) > 0}
          onClick={(e) => handlePanelClick(e, p.id)}
          onClose={() => handleClosePanel(p.id)}
          rename={rename}
        />
      )
  }

  type Row = { local: PanelState; canvasName?: string } | { detached: WindowPanelInfo; canvasName?: string }
  const rows: Row[] = []
  const seen = new Set<string>()
  const add = (id: string, row: Row) => {
    if (!seen.has(id)) { seen.add(id); rows.push(row) }
  }
  for (const canvas of canvasPanels) {
    add(canvas.id, { local: canvas })
    for (const child of childrenByCanvas[canvas.id] ?? []) add(child.id, { local: child, canvasName: panelRowLabel(canvas) })
  }
  for (const panel of [...orphanCanvasChildren, ...freePanels]) add(panel.id, { local: panel })
  for (const canvas of detachedCanvases) {
    add(canvas.panelId, { detached: canvas })
    for (const child of detachedChildrenByCanvas[canvas.panelId] ?? []) add(child.panelId, { detached: child, canvasName: canvas.title })
  }
  for (const panel of detachedTopLevel) add(panel.panelId, { detached: panel })
  const rowLabel = (row: Row) => 'local' in row
    ? (row.local.type === 'cateAgent' ? currentAgentWindowGoal(row.local.id) : null) ?? panelRowLabel(row.local)
    : row.detached.title
  rows.sort((a, b) => rowLabel(a).localeCompare(rowLabel(b)))
  const showCanvasNames = canvasPanels.length + detachedCanvases.length > 1
  const renderRow = (row: Row) => 'local' in row
    ? renderPanelRow(row.local, showCanvasNames ? row.canvasName : undefined)
    : renderDetachedRow(row.detached, showCanvasNames ? row.canvasName : undefined)

  if (grouped) {
    type Kind = WindowKind
    const kinds = new Map<Kind, Row[]>()
    for (const row of rows) {
      const type = 'local' in row ? row.local.type : row.detached.type
      const kind: Kind = type === 'editor' || type === 'document' ? 'documents' : type === 'artifact' ? 'artifacts' : type
      kinds.set(kind, [...(kinds.get(kind) ?? []), row])
    }
    const label = (kind: Kind) => t(`workspace:contents.windowKinds.${kind}`)
    const priority: Kind[] = ['canvas', 'documents', 'artifacts']
    const rank = (kind: Kind) => {
      const index = priority.indexOf(kind)
      return index === -1 ? priority.length : index
    }
    const defaults = [...WINDOW_KINDS].sort((a, b) => rank(a) - rank(b) || label(a).localeCompare(label(b)))
    const order = [...(savedKindOrder ?? []), ...defaults.filter(kind => !savedKindOrder?.includes(kind))]
    const sorted = order.filter(kind => kinds.has(kind)).map(kind => [kind, kinds.get(kind)!] as const)
    const move = (kind: Kind, target: Kind, edge: 'before' | 'after') => {
      if (kind === target) return
      const next = order.filter(item => item !== kind)
      next.splice(next.indexOf(target) + (edge === 'after' ? 1 : 0), 0, kind)
      useNavStore.getState().setWindowKindOrder(next)
      const visible = next.filter(item => kinds.has(item))
      setAnnouncement(t('workspace:contents.groupMoved', { group: label(kind), position: visible.indexOf(kind) + 1, count: visible.length }))
    }
    const clearDrag = () => { setDragKind(null); setDropTarget(null) }
    return (
      <div ref={listRef} data-workspace-contents={workspace.id} data-nav-rows className="min-h-0 px-2 py-1">
        <div className="flex flex-col gap-[14px]">
          {sorted.map(([kind, rows], index) => (
            <div key={kind} data-workspace-kind={kind} className="relative flex flex-col gap-px"
              onDragOver={event => {
                if (!dragKind || dragKind === kind) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                const rect = event.currentTarget.getBoundingClientRect()
                setDropTarget({ kind, edge: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' })
              }}
              onDrop={event => {
                if (!dragKind || !dropTarget || dropTarget.kind !== kind) return
                event.preventDefault()
                move(dragKind, kind, dropTarget.edge)
                clearDrag()
              }}
            >
              {dropTarget?.kind === kind && <div aria-hidden className={`absolute left-2 right-2 h-0.5 bg-accent z-10 ${dropTarget.edge === 'before' ? 'top-0' : 'bottom-0'}`} />}
              <div draggable onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', kind); setDragKind(kind) }}
                onDragEnd={clearDrag} title={t('workspace:contents.dragGroup', { group: label(kind) })}
                className="group/kind flex items-center gap-1 h-6 pl-1 pr-2 text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted cursor-grab active:cursor-grabbing">
                <DotsSixVertical size={12} className="shrink-0 opacity-50 group-hover/kind:opacity-100" />
                <span className="flex-1">{label(kind)}</span>
                <span className="flex opacity-0 group-hover/kind:opacity-100 focus-within:opacity-100">
                  <button type="button" disabled={index === 0} aria-label={t('workspace:contents.moveGroupUp', { group: label(kind) })}
                    onClick={() => move(kind, sorted[index - 1][0], 'before')} className="p-1 disabled:opacity-30"><CaretUp size={11} /></button>
                  <button type="button" disabled={index === sorted.length - 1} aria-label={t('workspace:contents.moveGroupDown', { group: label(kind) })}
                    onClick={() => move(kind, sorted[index + 1][0], 'after')} className="p-1 disabled:opacity-30"><CaretDown size={11} /></button>
                </span>
              </div>
              {rows.map(renderRow)}
            </div>
          ))}
          <div className="sr-only" aria-live="polite">{announcement}</div>
        </div>
      </div>
    )
  }

  return (
    <div ref={listRef} data-workspace-contents={workspace.id} data-nav-rows className="min-h-0 px-2 py-1">
      <div className="flex flex-col gap-px">{rows.map(renderRow)}</div>
    </div>
  )
}
