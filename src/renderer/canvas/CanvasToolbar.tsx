// =============================================================================
// CanvasToolbar — floating bottom-center toolbar for panel creation and zoom.
// Ported from CanvasToolbar.swift.
// =============================================================================

import React, { useState, useRef } from 'react'
import { Cursor, Hand } from '@phosphor-icons/react'
import { ToolbarItems } from './toolbar/ToolbarItems'
import { useToolbarFit } from './toolbar/useToolbarFit'
import { isHandToolActive, useUIStore } from '../stores/uiStore'
import { useWorkspaceExtensions } from '../stores/extensionsStore'
import { useT } from '../i18n'
import { Tooltip } from '../ui/Tooltip'

interface CanvasToolbarProps {
  canvasPanelId: string
  workspaceId: string
  rootPath: string
  onNewTerminal: () => void
  onNewBrowser: () => void
  onNewEditor: () => void
  onNewAgent: () => void
}

const CanvasToolbar: React.FC<CanvasToolbarProps> = ({
  canvasPanelId,
  workspaceId,
  rootPath,
  onNewTerminal,
  onNewBrowser,
  onNewEditor,
  onNewAgent,
}) => {
  const t = useT()
  const handToolActive = useUIStore(isHandToolActive)

  // Responsive layout (Toolbar and Sidebar REQ-007): the horizontal bar,
  // centred along the bottom, while it fits clear of the corner minimap
  // button; otherwise a single bottom-left button that reveals the same
  // buttons in a column on hover. The fold point follows the bar's measured
  // width, which grows with each extension button.
  const wrapperRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const extensions = useWorkspaceExtensions().list
  const mode = useToolbarFit(wrapperRef, barRef, extensions)
  const isHorizontal = mode === 'horizontal'

  // In 'compact' mode: hovering reveals the vertical bar, clicking the resting
  // button pins it open, and an open worktree fly-out keeps it open so the
  // pointer can travel to the portaled popover without collapsing the card.
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [openMenu, setOpenMenu] = useState<'worktree' | null>(null)
  const expanded = hovered || pinned || openMenu !== null
  const ToolIcon = handToolActive ? Hand : Cursor

  // One list of buttons for both layouts (INV-01): only the tooltip side,
  // fly-out direction and divider orientation change.
  const itemProps = {
    canvasPanelId,
    workspaceId,
    rootPath,
    onNewTerminal,
    onNewBrowser,
    onNewEditor,
    onNewAgent,
    onMenuOpenChange: (o: boolean) => setOpenMenu(o ? 'worktree' : null),
  }

  return isHorizontal ? (
      /* Wide canvas — the original horizontal bar, centered along the bottom. */
      <div ref={wrapperRef} className="absolute inset-x-0 bottom-4 z-50 flex justify-center pointer-events-none">
        <div
          ref={barRef}
          data-onboarding="toolbar"
          data-toolbar-card
          className="relative pointer-events-auto rounded-full border border-subtle bg-surface-0 shadow-[0_8px_24px_-6px_var(--shadow-node)] px-1 py-1"
        >
          <ToolbarItems layout="horizontal" {...itemProps} />
        </div>
      </div>
    ) : (
      /* Narrow canvas — a single bottom-left button that reveals a vertical bar
         on hover. It floats directly above the resting button; the transparent
         paddingBottom keeps the hover region continuous so the pointer can travel
         up without it collapsing. */
      <div ref={wrapperRef} className="absolute bottom-4 left-4 z-50 pointer-events-none">
        <div
          data-onboarding="toolbar"
          className="relative pointer-events-auto"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <div
            aria-hidden={!expanded}
            style={{
              position: 'absolute',
              bottom: '100%',
              left: 0,
              paddingBottom: 10,
              opacity: expanded ? 1 : 0,
              transform: expanded ? 'translateY(0)' : 'translateY(6px)',
              pointerEvents: expanded ? 'auto' : 'none',
              transition: 'opacity 160ms ease, transform 160ms cubic-bezier(0.16,1,0.3,1)',
            }}
          >
            <div
              data-toolbar-card
              className="rounded-2xl border border-subtle bg-surface-0 shadow-[0_8px_24px_-6px_var(--shadow-node)] p-1"
            >
              <ToolbarItems layout="compact" {...itemProps} />
            </div>
          </div>

          {/* Resting button — shows the active tool; click pins the bar open,
              hovering it (or the bar above) reveals. */}
          <Tooltip label={pinned ? t('canvas:toolbar.collapse') : t('canvas:toolbar.expandHint')} placement="right">
            <button
              type="button"
              onClick={() => setPinned((p) => !p)}
              aria-label={t('canvas:toolbar.label')}
              aria-expanded={expanded}
              style={{ WebkitTapHighlightColor: 'transparent' }}
              className={`w-11 h-11 flex items-center justify-center rounded-full border border-subtle bg-surface-0 shadow-[0_8px_24px_-6px_var(--shadow-node)] ${expanded ? 'text-primary' : 'text-secondary'} hover:text-primary focus-visible:text-primary active:scale-[0.92] focus:outline-none focus-visible:outline-none transition-all duration-100`}
            >
              <ToolIcon size={18} />
            </button>
          </Tooltip>
        </div>
      </div>
    )
}

export default React.memo(CanvasToolbar)
