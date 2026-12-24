// =============================================================================
// ToolbarItems — the toolbar's one list of buttons (Toolbar and Sidebar
// REQ-006, INV-01, Requirements §7.1, Build Spec C-1). The floating bottom bar,
// its compact fly-out and the right rail all render this list, in this order:
//
//   Select/Hand toggle, worktrees | Terminal, Browser, Document, Agent, Board, Map,
//   extensions | Voice, Show agent activity | zoom − % +
//
// The target canvas comes in by id, not from the surrounding canvas tree, so the
// rail can render outside every canvas. With no canvas (`canvasPanelId: null`,
// a tabs-only workspace) the canvas-only buttons and their dividers are left
// out and what the creation buttons make opens as a tab (REQ-008).
// =============================================================================

import React, { useContext, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChatCircle, Cursor, FileText, Globe, Hand, Minus, Plus, Terminal } from '@phosphor-icons/react'
import type { StoreApi } from 'zustand'
import { useStore } from 'zustand'
import { ToolCreationButtons, ToolCreationProvider } from '../ToolCreation'
import WorktreeToolbarMenu from '../WorktreeToolbarMenu'
import { ExtensionToolButtons } from '../ExtensionToolButtons'
import { ActivityToggleButton } from '../relations/ActivityToggleButton'
import { VoiceToolbarButton } from './VoiceToolbarButton'
import { getOrCreateCanvasStoreForPanel, type CanvasStore } from '../../stores/canvasStore'
import { isHandToolActive, useUIStore } from '../../stores/uiStore'
import { useAppStore } from '../../stores/appStore'
import type { ShortcutAction } from '../../../shared/types'
import { WindowTypeContext } from '../../stores/WindowTypeContext'
import { PANEL_DEFAULT_SIZES } from '../../../shared/types'
import { shortcutLabel } from '../../../shared/i18n/labels'
import { useT } from '../../i18n'
import { inheritedWorktreeFromSelection } from '../../lib/inheritWorktree'
import { ensureWorkspaceFolder, runAction } from '../../lib/runAction'
import { Tooltip } from '../../ui/Tooltip'
import {
  TOOLBAR_BUTTON_BOX,
  TOOLBAR_GLYPH,
  toolbarButtonSize,
  toolbarMenuSide,
  toolbarTooltipSide,
  type ToolbarButtonSize,
  type ToolbarLayout,
  type ToolbarTooltipSide,
} from './toolbarLayout'

export interface ToolbarItemsProps {
  layout: ToolbarLayout
  /** The canvas the buttons act on; null in a workspace with no canvas. */
  canvasPanelId: string | null
  workspaceId: string
  rootPath: string
  /** Create handlers that place on this canvas. Without them a click does what
   *  the matching keyboard shortcut does (a tab where there is no canvas). */
  onNewTerminal?: () => void
  onNewBrowser?: () => void
  onNewEditor?: () => void
  onNewAgent?: () => void
  /** The worktree fly-out opened or closed (keeps the compact card open). */
  onMenuOpenChange?: (open: boolean) => void
}

const BUTTON_STATES = 'flex items-center justify-center rounded-full hover:text-primary hover:bg-hover-strong active:bg-hover-strong active:scale-[0.92] focus:outline-none focus-visible:outline-none focus-visible:bg-hover-strong focus-visible:text-primary transition-all duration-100'

const ToolbarButton: React.FC<{
  onClick: () => void
  title?: string
  action: ShortcutAction
  box: string
  active?: boolean
  pressed?: boolean
  'data-testid'?: string
  onMouseDown?: (e: React.MouseEvent) => void
  placement: ToolbarTooltipSide
  /** Tooltip distance from the button; the rail's narrower zoom controls use a
   *  larger one so every rail tooltip clears the seam alike (DGAP-010). */
  tooltipGap?: number
  children: React.ReactNode
}> = ({ onClick, action, title = shortcutLabel(action), box, active = false, pressed, 'data-testid': testId, onMouseDown, placement, tooltipGap, children }) => (
  <Tooltip label={title} action={action} placement={placement} gap={tooltipGap}>
    <button
      type="button"
      onClick={onClick}
      onMouseDown={pressed === undefined ? onMouseDown : event => {
        if (event.button === 0) event.currentTarget.removeAttribute('data-keyboard-focus')
        onMouseDown?.(event)
      }}
      onFocus={pressed === undefined ? undefined : event => {
        event.currentTarget.toggleAttribute('data-keyboard-focus', event.currentTarget.matches(':focus-visible'))
      }}
      onBlur={pressed === undefined ? undefined : event => event.currentTarget.removeAttribute('data-keyboard-focus')}
      aria-label={title}
      aria-pressed={pressed}
      data-testid={testId}
      style={{ WebkitTapHighlightColor: 'transparent' }}
      className={`${box} ${active || pressed ? 'bg-hover-strong text-primary' : 'bg-transparent text-secondary'} ${BUTTON_STATES}`}
    >
      {children}
    </button>
  </Tooltip>
)

// Terminal button with drag-to-place on a canvas: a plain click runs onClick,
// while dragging onto the canvas spawns a ghost that follows the cursor and
// drops a terminal at that exact spot. The cursor is the new terminal's centre.
// With no canvas there is nothing to drop onto, so it is a plain button.
const TerminalSpawnButton: React.FC<{
  onClick: () => void
  canvasPanelId: string | null
  store: StoreApi<CanvasStore> | null
  size: ToolbarButtonSize
  placement: ToolbarTooltipSide
}> = ({ onClick, canvasPanelId, store, size, placement }) => {
  const t = useT()
  const [ghost, setGhost] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const justDragged = useRef(false)

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || !store || !canvasPanelId) return
    const startX = e.clientX
    const startY = e.clientY
    let moved = false

    const onMove = (ev: MouseEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
      moved = true
      const zoom = store.getState().zoomLevel
      const base = PANEL_DEFAULT_SIZES.terminal
      const w = base.width * zoom
      const h = base.height * zoom
      setGhost({ x: ev.clientX - w / 2, y: ev.clientY - h / 2, w, h })
    }
    const onUp = async (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('mouseup', onUp, true)
      setGhost(null)
      if (!moved) return // a click — let onClick run
      justDragged.current = true // suppress the click that follows this drag
      const target = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
      const container = target?.closest('[data-canvas-container]') as HTMLElement | null
      if (!container) return
      // The terminal lands on the canvas under the pointer: from the rail that
      // need not be the focused one (REQ-012.5), and a nested canvas is its own.
      const dropCanvasId = container.dataset.canvasPanelId || canvasPanelId
      const dropStore = dropCanvasId === canvasPanelId ? store : getOrCreateCanvasStoreForPanel(dropCanvasId)
      const rect = container.getBoundingClientRect()
      const center = dropStore.getState().viewToCanvas({ x: ev.clientX - rect.left, y: ev.clientY - rect.top })
      const base = PANEL_DEFAULT_SIZES.terminal
      const pos = { x: center.x - base.width / 2, y: center.y - base.height / 2 }
      const selected = useAppStore.getState().selectedWorkspaceId
      // A drop on the welcome page (no folder yet) asks for a folder first, like
      // the click path (REQ-001 AC5); cancelled, nothing is created.
      const wsId = selected ? await ensureWorkspaceFolder(selected) : null
      const app = useAppStore.getState()
      // Pin to the drop canvas so it lands there, not on the workspace's
      // primary canvas (matters on secondary/nested canvases), and inherit the
      // selected terminal/agent's worktree like the click path does.
      if (wsId) {
        const wt = inheritedWorktreeFromSelection(dropStore.getState(), app.getWorkspace(wsId)?.panels)
        const newId = app.createTerminal(wsId, undefined, pos, { target: 'canvas', canvasPanelId: dropCanvasId }, wt.cwd)
        if (newId && wt.worktreeId) app.setPanelWorktreeId(wsId, newId, wt.worktreeId)
      }
    }
    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('mouseup', onUp, true)
  }

  return (
    <>
      <ToolbarButton
        onClick={() => {
          if (justDragged.current) { justDragged.current = false; return }
          onClick()
        }}
        onMouseDown={handleMouseDown}
        data-testid="toolbar-new-terminal"
        action="newTerminal"
        box={TOOLBAR_BUTTON_BOX[size]}
        placement={placement}
      >
        <Terminal size={TOOLBAR_GLYPH[size]} />
      </ToolbarButton>
      {ghost &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              left: ghost.x, top: ghost.y, width: ghost.w, height: ghost.h,
              borderRadius: 8,
              border: '1.5px solid rgba(74, 158, 255, 0.75)',
              background: 'rgba(74, 158, 255, 0.1)',
              boxShadow: '0 12px 32px rgba(0,0,0,0.4)',
              pointerEvents: 'none',
              zIndex: 2147483000,
              overflow: 'hidden',
              backdropFilter: 'blur(1px)',
            }}
          >
            <div style={{ height: 22, background: 'rgba(74, 158, 255, 0.22)',
              display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px',
              color: 'rgba(255,255,255,0.9)', fontSize: 11, fontWeight: 600,
              fontFamily: 'var(--font-sans)' }}>
              <Terminal size={12} /> {t('canvas:toolbar.terminal.ghostLabel')}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}

/** Zoom − % + for one canvas, read from that canvas's own store (REQ-006.6). */
export const ToolbarZoom: React.FC<{ store: StoreApi<CanvasStore>; layout: 'horizontal' | 'rail' }> = ({ store, layout }) => {
  const zoom = useStore(store, (s) => s.zoomLevel)
  const rail = layout === 'rail'
  const placement: ToolbarTooltipSide = rail ? 'left' : 'top'
  const stepBox = rail ? 'w-7 h-7' : 'w-8 h-8'
  // In the 40 px rail a 32 px button's tooltip ends 2 px past the seam; the
  // 28 px steps and the 30 px % label sit further in, so they reach further.
  const stepGap = rail ? 8 : undefined
  const labelGap = rail ? 7 : undefined
  const resetLabel = shortcutLabel('zoomReset')
  return (
    <>
      <ToolbarButton
        onClick={() => store.getState().animateZoomTo(zoom - 0.1)}
        action="zoomOut"
        box={stepBox}
        placement={placement}
        tooltipGap={stepGap}
      >
        <Minus size={16} />
      </ToolbarButton>
      <Tooltip label={resetLabel} action="zoomReset" placement={placement} gap={labelGap}>
        <button
          type="button"
          onClick={() => store.getState().animateZoomTo(1.0)}
          aria-label={resetLabel}
          data-toolbar-zoom-level=""
          style={{ WebkitTapHighlightColor: 'transparent' }}
          className={`text-[11px] font-mono text-secondary hover:text-primary text-center select-none rounded-full bg-transparent hover:bg-hover-strong active:bg-hover-strong cursor-pointer focus:outline-none focus-visible:outline-none focus-visible:bg-hover-strong focus-visible:text-primary transition-all duration-100 ${
            rail ? 'min-w-[30px] h-[26px] px-1' : 'min-w-[40px] px-1.5 py-1'
          }`}
        >
          {`${Math.round(zoom * 100)}%`}
        </button>
      </Tooltip>
      <ToolbarButton
        onClick={() => store.getState().animateZoomTo(zoom + 0.1)}
        action="zoomIn"
        box={stepBox}
        placement={placement}
        tooltipGap={stepGap}
      >
        <Plus size={16} />
      </ToolbarButton>
    </>
  )
}

const DIVIDER: Record<ToolbarLayout, string> = {
  horizontal: 'w-px h-5 bg-surface-5 mx-1',
  compact: 'h-px w-6 bg-surface-5 my-1',
  rail: 'h-px w-5 bg-surface-5 my-[5px]',
}

export const ToolbarItems: React.FC<ToolbarItemsProps> = ({
  layout,
  canvasPanelId,
  workspaceId,
  rootPath,
  onNewTerminal,
  onNewBrowser,
  onNewEditor,
  onNewAgent,
  onMenuOpenChange,
}) => {
  const t = useT()
  const windowType = useContext(WindowTypeContext)
  const handToolActive = useUIStore(isHandToolActive)
  const ToolIcon = handToolActive ? Hand : Cursor
  const store = useMemo(() => (canvasPanelId ? getOrCreateCanvasStoreForPanel(canvasPanelId) : null), [canvasPanelId])

  const size = toolbarButtonSize(layout)
  const box = TOOLBAR_BUTTON_BOX[size]
  const glyph = TOOLBAR_GLYPH[size]
  const place = toolbarTooltipSide(layout)
  const hasCanvas = canvasPanelId !== null && store !== null
  // Detached windows have no Voice panel to open (ASSUMPTION-01).
  const showVoice = windowType === 'main'
  const divider = <div data-toolbar-divider="" className={DIVIDER[layout]} />

  const buttons = (
    <>
      {hasCanvas && (
        <>
          <ToolbarButton
            onClick={() => {
              const ui = useUIStore.getState()
              ui.setActiveTool(ui.activeTool === 'hand' ? 'select' : 'hand')
            }}
            action="toggleTool"
            title={handToolActive ? t('canvas:toolbar.selectTool') : t('canvas:toolbar.handTool')}
            pressed={handToolActive}
            data-testid="canvas-tool-toggle"
            box={box}
            placement={place}
          >
            <ToolIcon size={glyph} />
          </ToolbarButton>
          <WorktreeToolbarMenu
            canvasPanelId={canvasPanelId}
            workspaceId={workspaceId}
            rootPath={rootPath}
            tooltipPlacement={place}
            menuSide={toolbarMenuSide(layout)}
            size={size}
            onOpenChange={onMenuOpenChange}
          />
          {divider}
        </>
      )}
      <TerminalSpawnButton
        onClick={onNewTerminal ?? (() => { void runAction('newTerminal') })}
        canvasPanelId={canvasPanelId}
        store={store}
        size={size}
        placement={place}
      />
      <ToolbarButton onClick={onNewBrowser ?? (() => { void runAction('newBrowser') })} action="newBrowser" box={box} placement={place}>
        <Globe size={glyph} />
      </ToolbarButton>
      <ToolbarButton onClick={onNewEditor ?? (() => { void runAction('newEditor') })} action="newEditor" box={box} placement={place}>
        <FileText size={glyph} />
      </ToolbarButton>
      <ToolbarButton onClick={onNewAgent ?? (() => { void runAction('newAgent') })} action="newAgent" box={box} placement={place}>
        <ChatCircle size={glyph} />
      </ToolbarButton>
      <ToolCreationButtons tooltipPlacement={place} size={size} />
      <ExtensionToolButtons canvasPanelId={canvasPanelId} workspaceId={workspaceId} tooltipPlacement={place} size={size} />
      {(showVoice || hasCanvas) && divider}
      {showVoice && <VoiceToolbarButton placement={place} size={size} />}
      {hasCanvas && <ActivityToggleButton canvasPanelId={canvasPanelId} placement={place} size={size} />}
    </>
  )

  if (layout === 'rail') {
    // The rail lives outside every canvas, so it brings its own creation
    // context. The button column scrolls on a short window; zoom stays pinned
    // to the rail's foot (Build Spec C-5). It scrolls without a visible bar,
    // whose gutter would push the 32 px buttons off the rail's centre line
    // (DGAP-009); a part-shown button shows there is more.
    return (
      <ToolCreationProvider workspaceId={workspaceId} canvasPanelId={canvasPanelId}>
        <div data-toolbar-layout="rail" className="flex flex-col items-center w-full flex-1 min-h-0">
          <div data-onboarding="toolbar" className="flex flex-col items-center gap-0.5 w-full flex-1 min-h-0 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:flex-shrink-0 [&_button]:flex-shrink-0">
            {buttons}
          </div>
          {hasCanvas && (
            <div data-toolbar-zoom="" className="flex flex-col items-center gap-0.5 flex-shrink-0 pb-[10px]">
              {divider}
              <ToolbarZoom store={store} layout="rail" />
            </div>
          )}
        </div>
      </ToolCreationProvider>
    )
  }

  return (
    <div
      data-toolbar-layout={layout}
      className={layout === 'horizontal' ? 'flex items-center gap-0.5' : 'flex flex-col items-center gap-0.5'}
    >
      {buttons}
      {layout === 'horizontal' && hasCanvas && (
        <>
          {divider}
          <ToolbarZoom store={store} layout="horizontal" />
        </>
      )}
    </div>
  )
}
