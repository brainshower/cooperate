import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { UpdatedIndicator } from '../shared/UpdatedIndicator'
import React, { useEffect, useRef, useState } from 'react'
import { X, Terminal as TerminalIcon, type Icon as PhosphorIcon } from '@phosphor-icons/react'
import { dismissNeedsYou, panelNeedsInput, useInterruptStore } from '../interrupts/interruptStore'
import { StatusDot } from '../../agent/renderer/status/StatusDot'
import { statusFromAgentState } from '../../shared/agentStatusDisplay'
import { browserPanelUrl, type PanelState, type PanelType, type AgentState } from '../../shared/types'
import { useActivePanelStore } from '../lib/activePanel'
import { isMiddleClick } from '../lib/mouse'
import { PANEL_REGISTRY } from '../panels/registry'
import { documentIconFor } from '../panels/panelIcons'
import { getDocumentType } from '../lib/fs/fileRouting'
import { panelRowLabel } from '../lib/panelTitle'
import { useAgentWindowGoal } from '../lib/agent/agentWindowTitle'
import { Tooltip } from '../ui/Tooltip'
import { moveRowFocus } from '../nav/rowFocus'
import { useT } from '../i18n'
import { ExtensionGlyph } from '../extensions/extensionIdentity'

export interface PanelRenameProps {
  error?: string
  /** Inline-edit value when this row is being renamed (null = not renaming). */
  renameValue: string | null
  onRenameChange: (value: string) => void
  onRenameSubmit: () => void
  onRenameCancel: () => void
  onBeginRename: () => void
  onContextMenu: (e: React.MouseEvent) => void
}

// Canonical row-label logic lives in lib/panelTitle (shared with the cross-
// window panel report and the Cate agent chat). Re-exported for existing
// importers of this module.
export { panelRowLabel }

export interface TerminalPanelRowProps {
  panel: Pick<PanelState, 'id' | 'type' | 'title' | 'filePath' | 'tabs' | 'activeTabId'> & Pick<Partial<PanelState>, 'extensionId'>
  indent: boolean
  canvasName?: string
  agentState: AgentState | undefined
  agentLogo?: string | null
  hasPorts: boolean
  onClick: (e: React.MouseEvent) => void
  closed?: boolean
  /** Middle-click closes the row (mirrors the dock tab behavior). */
  onClose?: () => void
  rename?: PanelRenameProps
  /** Context menu for rows without rename support (detached rows). Local rows
   *  route their menu through rename.onContextMenu instead. */
  onContextMenu?: (e: React.MouseEvent) => void
  /** Overrides the row's hover tooltip (used by detached rows to note the panel
   *  lives in another window). Falls back to the panel's path / url / label. */
  titleHint?: string
}


function usePanelWorkspaceId(panelId: string, workspaceId?: string): string | undefined {
  const local = useAppStore(state => state.workspaces.find(workspace => workspace.panels[panelId])?.id)
  const remote = useWindowPanelStore(state => state.panels.find(panel => panel.panelId === panelId)?.workspaceId)
  return workspaceId ?? local ?? remote
}

/** One interrupt notification control shared by local, detached and canvas rows. */
export function WindowNeedsInputIndicator({ panelId, workspaceId, hover: rowHover }: { panelId: string; workspaceId?: string; hover?: boolean }) {
  const t = useT()
  const pending = useInterruptStore(state => state.pending)
  const ref = useRef<HTMLSpanElement>(null)
  const [hover, setHover] = useState(false)
  useEffect(() => {
    const parent = ref.current?.parentElement
    if (!parent) return
    const enter = () => setHover(true)
    const leave = () => setHover(false)
    const blur = (event: FocusEvent) => { if (!parent.contains(event.relatedTarget as Node | null)) setHover(false) }
    parent.addEventListener('mouseenter', enter); parent.addEventListener('mouseleave', leave)
    parent.addEventListener('focusin', enter); parent.addEventListener('focusout', blur)
    return () => { parent.removeEventListener('mouseenter', enter); parent.removeEventListener('mouseleave', leave); parent.removeEventListener('focusin', enter); parent.removeEventListener('focusout', blur) }
  }, [])
  const ws = usePanelWorkspaceId(panelId, workspaceId) ?? pending.find(record => record.askerPanelId === panelId || record.surfaceId === panelId)?.workspaceId
  const needs = rowHover !== undefined || panelNeedsInput(pending, ws, panelId)
  return <span ref={ref} className="inline-flex shrink-0"><UpdatedIndicator workspaceId={ws} panelId={panelId} hidden={needs} />{needs && ((rowHover ?? hover) ? <Tooltip label={t('workspace:panelRow.dismiss')}><button type="button" data-window-needs-dismiss aria-label={t('workspace:panelRow.dismiss')} style={{ width: 16, height: 16, borderRadius: 5, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'color-mix(in srgb, var(--status-needs-input) 18%, transparent)' }} onClick={event => { event.stopPropagation(); void dismissNeedsYou(panelId) }}><X size={10} /></button></Tooltip> : <StatusDot status="needs-input" size={7} ring />)}</span>
}

/** Keys on a Windows row: Return or Space opens, Shift-F10 or the context-menu
 *  key opens its menu, and the arrow keys move between rows. */
export function windowRowKeys(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.currentTarget.click(); return }
  if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
    event.preventDefault()
    const box = event.currentTarget.getBoundingClientRect()
    event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 12, clientY: box.bottom }))
    return
  }
  moveRowFocus(event)
}

export const TerminalPanelRow: React.FC<TerminalPanelRowProps> = ({ panel, closed, indent, canvasName, agentState, agentLogo: agentLogoProp, hasPorts, onClick, onClose, rename, titleHint, onContextMenu }) => {
  const t = useT()
  const selected = useActivePanelStore(s => s.activePanelId === panel.id)
  // A video or audio file shows its own glyph, as its tab does (Video Support C-1).
  const Icon = panel.type === 'document' && panel.filePath ? documentIconFor(getDocumentType(panel.filePath) ?? undefined) : PANEL_ICONS[panel.type] ?? TerminalIcon
  const pending = useInterruptStore(state => state.pending)
  const workspaceId = usePanelWorkspaceId(panel.id) ?? pending.find(record => record.askerPanelId === panel.id || record.surfaceId === panel.id)?.workspaceId
  const label = useAgentWindowGoal(workspaceId, panel.id, panel.type === 'cateAgent') ?? panelRowLabel(panel)
  const isAwaiting = agentState === 'waitingForInput' || panelNeedsInput(pending, workspaceId, panel.id)
  const [hover, setHover] = useState(false)
  const agentLogo = panel.type === 'terminal' ? agentLogoProp : null
  const isRenaming = rename?.renameValue != null

  return (
    <div role="button" data-nav-row data-window-row={panel.id} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHover(false) }} onKeyDown={windowRowKeys}
      className={`group/panel mx-0 my-0 rounded-lg flex items-center gap-1.5 h-7 pr-2 text-[13px] text-left min-w-0 focus:outline-none nav-row-focus ${
        indent ? 'pl-8' : 'pl-6'
      } text-primary ${selected ? 'bg-surface-selected nav-row-selected' : 'hover:bg-hover'}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onClick}
      onContextMenu={onContextMenu ?? rename?.onContextMenu}
      onMouseDown={(e) => { if (isMiddleClick(e)) e.preventDefault() }}
      onAuxClick={(e) => {
        if (isMiddleClick(e) && onClose) {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
      title={titleHint ?? (panel.filePath || browserPanelUrl(panel) || label)} data-testid={panel.id == null ? undefined : 'window-row-' + String(panel.id)}
    >
      {agentLogo ? (
        <img
          src={agentLogo}
          alt=""
          width={11}
          height={11}
          draggable={false}
          className="flex-shrink-0"
          style={{ width: 11, height: 11, objectFit: 'contain', display: 'block', opacity: 0.95 }}
        />
      ) : panel.type === 'extension' ? (
        <ExtensionGlyph extensionId={panel.extensionId} size={11} className="flex-shrink-0" style={{ opacity: 0.6 }} />
      ) : (
        <Icon
          size={11}
          className="flex-shrink-0"
          style={{ opacity: 0.6 }}
        />
      )}
      {isRenaming ? (
        <PanelRenameInput rename={rename!} />
      ) : (
        <span
          className="truncate min-w-0 flex-1"
          onDoubleClick={(e) => { e.stopPropagation(); rename?.onBeginRename() }}
        >
          {label}
        </span>
      )}
      {closed && <span className="text-[11px] text-muted">{t('workspace:panelMenu.closed')}</span>}
      {canvasName && <span data-window-canvas className="min-w-0 max-w-[40%] truncate text-[11px] text-muted" title={canvasName}>{canvasName}</span>}
      {!isAwaiting && <UpdatedIndicator workspaceId={workspaceId} panelId={panel.id} />}
      {isAwaiting ? <WindowNeedsInputIndicator panelId={panel.id} workspaceId={workspaceId} hover={hover} /> : agentState && !['notRunning', 'finished'].includes(agentState) ? (
        <StatusDot status={statusFromAgentState(agentState)} size={isAwaiting ? 7 : 6} ring={isAwaiting} />
      ) : hasPorts ? <span role="img" aria-label={t('workspace:sidebar.nav.listeningPorts')} title={t('workspace:sidebar.nav.listeningPorts')} data-window-ports className="flex-shrink-0 w-1.5 h-1.5 rounded-full bg-muted opacity-50" /> : null}
    </div>
  )
}

// Inline edit input for a panel-row rename. Mirrors the workspace rename input
// UX: Enter / blur commits, Escape cancels. Click is swallowed so it doesn't
// trigger the row's focus-panel handler.
export const PanelRenameInput: React.FC<{ rename: PanelRenameProps }> = ({ rename }) => {
  const t = useT()
  // Focus + select ONCE on mount. A callback ref running focus/select would
  // re-run on every render (new fn identity each render) and re-select all text
  // after each keystroke — making it impossible to type more than one character.
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = inputRef.current
    if (el) { el.focus(); el.select() }
  }, [])
  return (
    <>
    <input
      ref={inputRef}
      data-testid="window-row-rename"
      className="flex-1 min-w-0 text-[13px] bg-surface-3 border border-subtle rounded px-1 py-0 outline-none text-primary"
      value={rename.renameValue ?? ''}
      aria-label={t('workspace:panelRow.renameLabel')}
      aria-invalid={!!rename.error}
      title={rename.error}
      onChange={(e) => rename.onRenameChange(e.target.value)}
      onBlur={rename.onRenameSubmit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') rename.onRenameSubmit()
        if (e.key === 'Escape') rename.onRenameCancel()
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
    {rename.error && <span role="alert" className="absolute left-2 top-full z-50 rounded bg-surface-2 px-2 py-1 text-xs text-red-400 shadow">{rename.error}</span>}
    </>
  )
}

export const PANEL_ICONS: Record<PanelType, PhosphorIcon> = Object.fromEntries(
  (Object.keys(PANEL_REGISTRY) as PanelType[]).map((t) => [t, PANEL_REGISTRY[t].icon]),
) as Record<PanelType, PhosphorIcon>
