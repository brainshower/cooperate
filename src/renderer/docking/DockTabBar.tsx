import { sourceDragHost } from '../drag/resolve'
import { useChatsStore } from '../stores/chatsStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { agentWindowGoal, windowChat } from '../lib/agent/agentWindowTitle'
import { UpdatedIndicator } from '../shared/UpdatedIndicator'
import { StatusDot } from '../../agent/renderer/status/StatusDot'
import { statusFromAgentState } from '../../shared/agentStatusDisplay'
// =============================================================================
// DockTabBar — pure tab-pill row rendering. Renders each tab as a TabPill with
// the active accent, icon, title (or rename input), and close button. Used
// inside DockTabStack's tab bar; the +/split/trailing controls live alongside
// in DockTabStack itself.
// =============================================================================

import React from 'react'
import { useContext, useId } from 'react'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { browserPanelUrl, type PanelState, type PanelType, type DockTabStack as DockTabStackType } from '../../shared/types'
import { useSiblingViews } from '../lib/workspace/siblingViews'
import { Lock, X, CopySimple } from '@phosphor-icons/react'
import { useDragStore, useTabSourceVisibility } from '../drag'
import { PANEL_REGISTRY, getPanelDef } from '../panels/registry'
import { documentIconFor } from '../panels/panelIcons'
import { useAppStore } from '../stores/appStore'
import { useAgentInfoByPanel } from '../hooks/useAgentPanelInfo'
import { isMiddleClick } from '../lib/mouse'
import { useT } from '../i18n'
import { panelNeedsInput, useInterruptStore } from '../interrupts/interruptStore'
import { useMissingArtifactPanels } from '../artifacts/missingPanels'
import { ExtensionTabIcon } from '../extensions/extensionIdentity'
import { Tooltip } from '../ui/Tooltip'
import { ResourceTitleOwner, ResourceTitleAttention } from '../panelHeader/ResourceTitleOwner'
import { PanelOwnerZone } from '../panelHeader/PanelOwnerZone'
import { TitleControlPopup } from '../panelHeader/TitleControlPopup'
import { openTitlePathMenu, isPathMenuClick, panelTitlePath, titlePathLabel } from '../lib/pathMenu'
import { useHostWindow } from '../lib/hostWindow'
import { nativeActorId } from '../../shared/nativeActorId'

// Type → icon/tint mirrors the Spotlight overlay so tabs, search results, and
// the command palette speak the same visual language.
export const PANEL_TYPE_TINT: Record<PanelType, string> = Object.fromEntries(
  (Object.keys(PANEL_REGISTRY) as PanelType[]).map((t) => [t, PANEL_REGISTRY[t].tintClass]),
) as Record<PanelType, string>

export function TabIcon({ type, size, logo, agentName, documentType }: { type: PanelType; size: number; logo?: string | null; agentName?: string | null; documentType?: PanelState['documentType'] }) {
  // Terminal panels with a detected agent CLI swap the generic Terminal
  // icon for the agent's logo. Fallback path stays Phosphor.
  const useLogo = type === 'terminal' ? logo : null
  const [imgFailed, setImgFailed] = React.useState(false)
  // Reset error flag when the logo source actually changes so a once-failed
  // image can recover after an HMR or agent swap.
  React.useEffect(() => { setImgFailed(false) }, [useLogo])
  if (useLogo && !imgFailed) {
    return (
      <img
        src={useLogo}
        alt={agentName ?? ''}
        width={size}
        height={size}
        style={{ width: size, height: size, objectFit: 'contain', display: 'block' }}
        draggable={false}
        onError={() => setImgFailed(true)}
      />
    )
  }
  const Icon = type === 'document' ? documentIconFor(documentType) : getPanelDef(type).icon
  return <Icon size={size} />
}

/** Thin wrapper around the tab-pill DOM that calls useTabSourceVisibility(panelId)
 *  in its own component scope. */
export const TabPill = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & {
  panelId: string
  baseStyle: React.CSSProperties
  plain?: boolean
}>(function TabPill({ panelId, baseStyle, plain, style, children, ...rest }, ref) {
  const { hidden } = useTabSourceVisibility(panelId)
  const merged: React.CSSProperties = hidden
    ? { ...baseStyle, ...style, opacity: 0, pointerEvents: 'none' }
    : { ...baseStyle, ...style }
  return (
    <div ref={ref} data-tab-panel-id={!plain ? panelId : undefined} data-window-title={plain ? panelId : undefined} data-dock-panel-id={panelId} style={merged} {...rest}
      data-testid={panelId == null ? undefined : plain ? `dock-panel-id-${panelId}` : `dock-tab-panel-id-${panelId}`}>
      {children}
    </div>
  )
})

export interface DockTabBarProps {
  stack: DockTabStackType
  compact?: boolean
  /** Workspace the tabs belong to — scopes the agent-status lookup. */
  workspaceId?: string
  getPanel: (panelId: string) => PanelState | undefined
  getPanelTitle: (panelId: string) => string
  onClosePanel?: (panelId: string) => void
  onTabClick: (index: number) => void
  onTabMouseDown: (e: React.MouseEvent, panelId: string) => void
  onTabContextMenu: (e: React.MouseEvent, panelId: string, path?: string) => void
  rootPath?: string
  homePath?: string
  terminalFolders?: Record<string, string>
  // Rename state
  renameId: string | null
  renameError?: string
  renameValue: string
  renameInputRef: React.MutableRefObject<HTMLInputElement | null>
  setRenameValue: (v: string) => void
  setRenameId: (id: string | null) => void
  commitRename: (panelId: string) => void
  beginRename?: (panelId: string, title: string) => void
  showLockMark?: boolean
  // Spring-load on tab hover
  mainDock?: boolean
  springLoadTimer: React.MutableRefObject<number | null>
  setActiveTab: (stackId: string, index: number) => void
  // Empty-area handlers (host-supplied)
  onEmptyMouseDown?: (e: React.MouseEvent) => void
  onEmptyContextMenu?: (e: React.MouseEvent) => void
  // New-tab drop placeholder
  showTabPlaceholder: boolean
  // When the drag source is THIS stack, hide the dragged tab from layout
  // and inline the placeholder at its original (clamped) index.
  selfTabDrag?: { draggedPanelId: string; originalIndex: number } | null
  // For the trailing draggable spacer in detached windows.
  onTabBarMouseDown?: (e: React.MouseEvent, panelId?: string) => void
}

export function DockTabBar(props: DockTabBarProps) {
  const siblingTabs = useSiblingViews(state => state.panels)
  const missingArtifacts = useMissingArtifactPanels(state => state.ids)
  const t = useT()
  const renameErrorId = useId()
  const { win } = useHostWindow()
  const routeToMain = useContext(WindowTypeContext) === 'dock'
  const {
    stack, compact, workspaceId, getPanel, getPanelTitle, onClosePanel, rootPath: pathRoot, homePath, terminalFolders,
    onTabClick, onTabMouseDown, onTabContextMenu,
    renameId, renameValue, renameError, renameInputRef, setRenameValue, setRenameId, commitRename, beginRename, showLockMark,
    springLoadTimer, setActiveTab, mainDock,
    onEmptyMouseDown, onEmptyContextMenu,
    showTabPlaceholder, selfTabDrag, onTabBarMouseDown,
  } = props

  const agentInfoByPanel = useAgentInfoByPanel(workspaceId)
  const pending = useInterruptStore(state => state.pending)
  const rootPath = useAppStore(state => state.workspaces.find(ws => ws.id === workspaceId)?.rootPath ?? '')
  const chats = useChatsStore(state => state.chatsByRoot[rootPath])
  const overviews = useAgentOverviewStore(state => workspaceId ? state.workspaces[workspaceId] : undefined)
  const displayTitle = (panelId: string) => {
    const panel = getPanel(panelId)
    if (panel?.type !== 'cateAgent') return getPanelTitle(panelId)
    return (workspaceId && agentWindowGoal({ workspaceId, panelId, chats, overviews })) || getPanelTitle(panelId)
  }


  // Build the visible tab list (skip the in-flight tab when source === this
  // stack) and choose where to slot the placeholder. Clamp to >=1 so a
  // leading-tab drag lets the next tab fill index 0 with the placeholder
  // at index 1 (per the requested "tabs always move right" behaviour).
  const plain = stack.panelIds.length === 1
  const lockMark = showLockMark && (
    <Tooltip key="window-lock" label={t('canvas:node.controls.locked')}>
      <span data-title-mark data-window-lock className="inline-flex shrink-0 text-[var(--focus-blue)]"><Lock size={11} weight="fill" aria-hidden /></span>
    </Tooltip>
  )
  const remainingPanelIds = selfTabDrag
    ? stack.panelIds.filter((id) => id !== selfTabDrag.draggedPanelId)
    : stack.panelIds
  const placeholderInsertAt = selfTabDrag
    ? Math.min(Math.max(selfTabDrag.originalIndex, 1), remainingPanelIds.length)
    : remainingPanelIds.length

  const placeholderNode = showTabPlaceholder ? (
    <div
      key="__tab-placeholder__"
      data-tab-placeholder
      aria-hidden
      className={`flex flex-shrink-0 items-center justify-center whitespace-nowrap select-none rounded-[10px] ${compact ? 'h-[22px] px-2 text-[11px]' : 'h-6 px-3 text-[12px]'}`}
      style={{
        minWidth: 100,
        color: 'var(--focus-blue, #3b82f6)',
        backgroundColor: 'color-mix(in srgb, var(--focus-blue, #3b82f6) 18%, transparent)',
        border: '1px dashed color-mix(in srgb, var(--focus-blue, #3b82f6) 70%, transparent)',
        borderRadius: 10,
      }}
    >
      {t('canvas:docking.tabBar.placeholder')}
    </div>
  ) : null

  return (
    <div
      data-title-identity
      className={`flex items-center flex-1 min-w-0 overflow-hidden ${compact ? 'gap-0.5' : 'gap-1'}`}
      style={onEmptyMouseDown ? { cursor: 'grab' } : undefined}
      onContextMenu={onEmptyContextMenu}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return
        onEmptyMouseDown?.(e)
      }}
    >
      {remainingPanelIds.flatMap((panelId, visIdx) => {
        // Original-index lookup keeps click/active handlers stable when we
        // skip the dragged tab from layout.
        const i = stack.panelIds.indexOf(panelId)
        const isActive = i === stack.activeIndex
        const panel = getPanel(panelId)
        // eslint-disable-next-line i18next/no-literal-string -- panel type ID
        const panelType = (panel?.type ?? 'editor') as PanelType
        const needsInput = agentInfoByPanel[panelId]?.state === 'waitingForInput' || panelNeedsInput(pending, workspaceId, panelId)
        const title = displayTitle(panelId)
        const path = panelTitlePath(panel, terminalFolders?.[panelId])
        const tooltip = path ? titlePathLabel(path, homePath) : title
        const realChat = panelType === 'cateAgent' ? windowChat(chats, panelId) : undefined
        const chatActorId = workspaceId && realChat ? nativeActorId(workspaceId, realChat) : undefined
        const ownerAgentId = overviews?.find(overview => overview.actor.id === chatActorId)?.actor.id
        // eslint-disable-next-line i18next/no-literal-string -- owner mark variants
        const ownerStyle = compact ? 'compact' : 'standard'
        // eslint-disable-next-line i18next/no-literal-string -- resource kind IDs
        const resource = panel?.boardId ? { kind: 'board' as const, id: panel.boardId } : panel?.mapId ? { kind: 'map' as const, id: panel.mapId } : undefined
        const name = (
          <span
            className={`${panel?.type === 'browser' && panel.name ? 'flex' : 'block'} min-w-0 truncate ${plain ? '' : 'flex-1'}`}
          >
            {panel?.type === 'browser' && panel.name ? (
              <>
                <span data-panel-name className="min-w-0 shrink truncate">{panel.name}</span>
                <span className="shrink-0 whitespace-pre">{' · '}</span>
                <span data-panel-page-title className="min-w-0 shrink truncate">
                  {panel.title || browserPanelUrl(panel) || t('canvas:docking.tabBar.browserFallbackTitle')}
                </span>
              </>
            ) : (
              <>
                {siblingTabs.includes(panelId) && (
                  <Tooltip label={t('common:actions.showOtherView')}>
                    <button type="button" data-testid="show-sibling-view" className="float-right ml-1 text-secondary hover:text-primary"
                      aria-label={t('common:actions.showOtherView')}
                      onMouseDown={event => event.stopPropagation()}
                      onClick={event => { event.stopPropagation(); void window.electronAPI.workspaceView({ kind: 'focus', panel: panelId }) }}>
                      <CopySimple size={14} />
                    </button>
                  </Tooltip>
                )}
                <span className="block truncate" data-testid="dock-tab-title">{title}</span>
              </>
            )}
          </span>
        )
        const pill = (
          <TabPill
            key={panelId}
            panelId={panelId}
            plain={plain}
            className={`group relative flex h-[32.6px] min-w-0 items-center whitespace-nowrap cursor-grab select-none rounded-[10px] transition-colors
              ${plain
                ? 'flex-1 gap-2 py-[7px] pl-3 pr-2.5 text-[12.5px] font-medium leading-[18.6px] text-primary'
                : `shrink gap-[7px] px-3 py-[7px] text-[12px] leading-[18.6px] ${isActive ? 'bg-surface-1 text-primary' : 'text-muted hover:text-secondary hover:bg-hover dock-tab-inactive'}`
              }`}
            onClick={(event) => {
              if (path && isPathMenuClick(event)) {
                event.preventDefault()
                event.stopPropagation()
                void openTitlePathMenu({ locator: path, root: pathRoot, home: homePath, workspaceId, host: win, routeToMain, isFolder: panelType === 'terminal' })
                return
              }
              onTabClick(i)
            }}
            onDoubleClick={(e) => {
              if (renameId === panelId) return
              e.stopPropagation()
              beginRename?.(panelId, title)
            }}
            onMouseDown={(e) => {
              // Middle button closes the tab on auxclick (below). Suppress the
              // native middle-click autoscroll and don't start a tab drag.
              if (isMiddleClick(e) || (path && isPathMenuClick(e))) { e.preventDefault(); return }
              onTabMouseDown(e, panelId)
            }}
            onAuxClick={plain ? undefined : (e) => {
              // Middle-click closes the tab — works for both the top dock and
              // canvas-node mini-docks (both render TabPills with onClosePanel).
              // Guarded to the middle button so right-click still opens the menu.
              if (isMiddleClick(e) && onClosePanel) {
                e.preventDefault()
                e.stopPropagation()
                onClosePanel(panelId)
              }
            }}
            onContextMenu={(e) => onTabContextMenu(e, panelId, path)}
            onPointerEnter={() => {
              if (isActive) return
              const drag = useDragStore.getState()
              if (!drag.isDragging) return
              const host = sourceDragHost(drag.source)
              if (mainDock && ((host === 'canvas' && panelType !== 'canvas') || (host === 'main-dock' && panelType === 'canvas'))) return
              if (springLoadTimer.current) window.clearTimeout(springLoadTimer.current)
              const delay = panelType === 'canvas' ? 250 : 600
              springLoadTimer.current = window.setTimeout(() => {
                setActiveTab(stack.id, i)
              }, delay)
            }}
            onPointerLeave={() => {
              if (springLoadTimer.current) {
                window.clearTimeout(springLoadTimer.current)
                springLoadTimer.current = null
              }
            }}
            baseStyle={{
              WebkitAppRegion: 'no-drag',
              ...(needsInput && (plain
                ? { boxShadow: 'inset 0 0 0 2px var(--status-needs-input)' }
                : { outline: '2px solid var(--status-needs-input)', outlineOffset: -2 })),
            } as React.CSSProperties & { WebkitAppRegion: 'no-drag' }}
            title={plain || path ? undefined : title}
          >
            {workspaceId && (resource ? <ResourceTitleOwner workspaceId={workspaceId} panelId={panelId} resource={resource} titleStrip={ownerStyle} /> : <PanelOwnerZone workspaceId={workspaceId} panelId={panelId} agentId={ownerAgentId} titleStrip={ownerStyle} />)}
            <span
              className={`shrink-0 ${isActive && !missingArtifacts[panelId] ? PANEL_TYPE_TINT[panelType] : 'text-muted'}`}
            >
              {/* An extension's tab carries the extension's own icon (Extensions C-1). */}
              {panelType === 'extension' ? <ExtensionTabIcon extensionId={panel?.extensionId} size={compact ? 11 : 13} active={isActive} /> : <TabIcon
                type={panelType}
                size={compact ? 11 : 13}
                logo={agentInfoByPanel[panelId]?.logo}
                agentName={agentInfoByPanel[panelId]?.name}
                documentType={panel?.documentType}
              />}
            </span>
            {renameId === panelId ? (
              <>
              <input
                ref={renameInputRef}
                value={renameValue}
                aria-label={t('canvas:docking.tabMenu.rename')}
                aria-invalid={!!renameError}
                aria-describedby={renameError ? renameErrorId : undefined}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={() => commitRename(panelId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); commitRename(panelId) }
                  else if (e.key === 'Escape') { e.preventDefault(); setRenameId(null) }
                  e.stopPropagation()
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className="truncate flex-1 min-w-0 bg-transparent outline-none border-b border-focus text-primary px-0"
                style={{ font: 'inherit', fieldSizing: 'content', borderColor: renameError ? 'var(--status-failed)' : undefined }}
              />
              {renameError && <TitleControlPopup trigger={renameInputRef} width={240} align="start">
                <div id={renameErrorId} role="alert" className="w-max max-w-[min(240px,calc(100vw-16px))] rounded border border-subtle bg-surface-2 px-2 py-1 text-xs text-[var(--status-failed)] shadow">{renameError}</div>
              </TitleControlPopup>}
              </>
            ) : plain || path ? <Tooltip label={tooltip} wrap>{name}</Tooltip> : name}
            {workspaceId && (resource ? <ResourceTitleAttention workspaceId={workspaceId} panelId={panelId} resource={resource} /> : <PanelOwnerZone workspaceId={workspaceId} panelId={panelId} agentId={ownerAgentId} titleStrip={ownerStyle} attention />)}
            {agentInfoByPanel[panelId]?.state && !['notRunning', 'finished'].includes(agentInfoByPanel[panelId].state) && (
              <span data-title-mark className={`inline-flex shrink-0 ${plain ? '' : 'ml-0.5'}`}><StatusDot status={statusFromAgentState(agentInfoByPanel[panelId].state)} size={6} /></span>
            )}
            <UpdatedIndicator workspaceId={workspaceId} panelId={panelId} hidden={needsInput} />
            {plain && lockMark}
            {!plain && onClosePanel && (
              <Tooltip label={t('common:actions.closePanel')} action={isActive ? 'closePanel' : undefined}>
                <button
                  type="button"
                  aria-label={t('common:actions.closePanel')}
                  data-tab-close
                  data-testid="window-tab-close"
                  className={`shrink-0 p-0.5 rounded-md text-muted hover:text-red-400 hover:bg-hover cursor-pointer transition-opacity ${
                    isActive ? 'opacity-70' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                  }`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onClosePanel(panelId)
                  }}
                >
                  <X size={compact ? 12 : 11} />
                </button>
              </Tooltip>
            )}
          </TabPill>
        )
        // Inline the placeholder right before the tab that now occupies the
        // dragged tab's original slot (clamped). When the slot is at the end
        // we append it after the last tab below.
        if (placeholderNode && visIdx === placeholderInsertAt) {
          return [placeholderNode, pill]
        }
        return [pill]
      })}
      {placeholderNode && placeholderInsertAt >= remainingPanelIds.length && placeholderNode}
      {!plain && lockMark}
      {/* Draggable spacer that fills the rest of the row. */}
      <div
        data-testid="dock-tab-filler"
        className={`min-w-[20px] self-stretch ${plain ? 'w-5 shrink-0' : 'flex-1'}`}
        style={
          onTabBarMouseDown
            ? { cursor: 'grab' }
            : ({ WebkitAppRegion: 'drag' } as React.CSSProperties)
        }
        onMouseDown={onTabBarMouseDown}
        onContextMenu={onEmptyContextMenu}
      />
    </div>
  )
}
