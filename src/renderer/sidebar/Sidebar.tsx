import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useRenderCount } from '../lib/perf/perfClient'
import { FileExplorer } from './FileExplorer'
import { SourceControlView } from './SourceControlView'
import { VoiceView } from '../../agent/renderer/voice/VoiceView'
import { captureForVoiceComposer } from '../../agent/renderer/voice/voiceCapture'
import { useAppStore } from '../stores/appStore'
import { useUIStore, useSidebarLayout } from '../stores/uiStore'
import type { SidebarView, SidebarSide } from '../stores/uiStore'
import {
  FolderOpen,
  GitBranch,
  Stack,
  Microphone,
  SidebarSimple,
} from '@phosphor-icons/react'
import { Tooltip } from '../ui/Tooltip'
import { IS_MAC } from '../lib/platform'
import { useWindowFullscreen } from '../lib/useWindowFullscreen'
import { MAC_CHROME_HEIGHT } from '../shells/MacWindowChrome'
import { NeedsInputSection } from '../interrupts/NeedsInputSection'
import { SidebarSectionHeader } from './SidebarSectionHeader'
import { useT } from '../i18n'
import type { AppKey } from '../../shared/i18n'
import { ToolbarItems } from '../canvas/toolbar/ToolbarItems'
import { useSelectedWorkspaceHasCanvas, useToolbarCanvasPanelId } from '../lib/workspace/canvasAccess'
import { useCanvasCreateHandlers } from '../canvas/toolbar/useCanvasCreateHandlers'
import { useSettingsStore } from '../stores/settingsStore'

// ---------------------------------------------------------------------------
// View metadata — icon + title for each possible sidebar view
// ---------------------------------------------------------------------------

// Icons are called as `<Icon size={n} className=… />`; Phosphor icons and the
// Cate wordmark both satisfy this call signature. A plain function type (rather
// than ComponentType) sidesteps the static propTypes clash between Phosphor's
// forward-ref icons and a custom SVG component.
type SidebarViewIcon = (props: { size?: number; className?: string }) => React.ReactNode

// The `cateAgent` id is kept for the Voice view (Voice Interface REQ-018 c1):
// saved layouts, the needs-input section and the e2e harness all name it.
// Titles are resource keys, resolved at render. `activeTitleKey` is the
// tooltip of the view's button while it is open (the toolbar's Voice button).
export const VIEW_META: Record<SidebarView, { icon: SidebarViewIcon; titleKey: AppKey; activeTitleKey: AppKey }> = {
  workspaces: { icon: Stack, titleKey: 'workspace:sidebar.views.workspaces.title', activeTitleKey: 'workspace:sidebar.views.workspaces.activeTitle' },
  explorer: { icon: FolderOpen, titleKey: 'workspace:sidebar.views.explorer.title', activeTitleKey: 'workspace:sidebar.views.explorer.activeTitle' },
  git: { icon: GitBranch, titleKey: 'workspace:sidebar.views.git.title', activeTitleKey: 'workspace:sidebar.views.git.activeTitle' },
  cateAgent: { icon: Microphone, titleKey: 'workspace:sidebar.views.voice.title', activeTitleKey: 'workspace:sidebar.views.voice.activeTitle' },
}

// ---------------------------------------------------------------------------
// Content renderer — renders whichever view is active, regardless of side
// ---------------------------------------------------------------------------

export const SidebarViewContent: React.FC<{ view: SidebarView; rootPath: string; isVisible?: boolean }> = ({
  view,
  rootPath,
}) => {
  const t = useT()
  const selectedWorkspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const setWorkspaceRootPath = useAppStore((s) => s.setWorkspaceRootPath)

  switch (view) {
    case 'workspaces':
      // The workspace list lives in the left sidebar's switcher now.
      return null
    case 'explorer':
      return rootPath ? (
        <FileExplorer rootPath={rootPath} />
      ) : (
        <div className="flex flex-col min-h-0">
          <SidebarSectionHeader title={t('workspace:sidebar.noFolder.title')} large />
          <div className="flex flex-col items-center text-muted text-xs gap-3 p-4">
            <span>{t('workspace:sidebar.noFolder.message')}</span>
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 rounded text-secondary hover:text-primary bg-surface-5 hover:bg-hover transition-colors"
              onClick={async () => {
                const path = await window.electronAPI.openFolderDialog()
                if (path && selectedWorkspaceId) {
                  setWorkspaceRootPath(selectedWorkspaceId, path)
                }
              }}
            >
              <FolderOpen size={13} />
              {t('workspace:sidebar.noFolder.openFolder')}
            </button>
          </div>
        </div>
      )
    case 'git':
      return <SourceControlView rootPath={rootPath} />
    case 'cateAgent':
      return <VoiceView wsId={selectedWorkspaceId ?? ''} rootPath={rootPath} />
    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// Shared activity bar sidebar — parameterized by side
// ---------------------------------------------------------------------------

/** Width of an activity-bar rail (icon strip). Shared with MainWindowShell so
 *  it can reserve the right amount of top-left space past the macOS lights. */
export const BAR_WIDTH = 40

interface ActivityBarSidebarProps {
  side: SidebarSide
  defaultWidth: number
  minWidth: number
  maxWidth: number
}

const ActivityBarSidebar: React.FC<ActivityBarSidebarProps> = ({ side, defaultWidth, minWidth, maxWidth }) => {
  useRenderCount('Sidebar')
  const t = useT()
  const layout = useSidebarLayout()
  const views = layout[side]
  const activeView = useUIStore((s) => (side === 'left' ? s.activeLeftSidebarView : s.activeRightSidebarView))
  const setActiveView = useUIStore((s) =>
    side === 'left' ? s.setActiveLeftSidebarView : s.setActiveRightSidebarView,
  )
  // Either sidebar can be fully hidden (rail + content, width 0) via its top
  // toggle; reopened from the floating edge toggle in MainWindowShell. Selected
  // by side so the shared rail's toggle drives the correct one.
  const leftSidebarHidden = useUIStore((s) => s.leftSidebarHidden)
  const rightSidebarHidden = useUIStore((s) => s.rightSidebarHidden)
  const setLeftSidebarHidden = useUIStore((s) => s.setLeftSidebarHidden)
  const setRightSidebarHidden = useUIStore((s) => s.setRightSidebarHidden)
  const sidebarHidden = side === 'left' ? leftSidebarHidden : rightSidebarHidden
  const setSidebarHidden = side === 'left' ? setLeftSidebarHidden : setRightSidebarHidden

  // The right side (Toolbar and Sidebar REQ-004, REQ-008, REQ-011): in Bottom
  // position Voice's button lives in each canvas's bar, so with a canvas there
  // is no rail — only the Voice panel, while it is open, with its own close
  // strip. In Right position, or in a workspace with no canvas, the rail holds
  // the toolbar's buttons.
  const hasCanvas = useSelectedWorkspaceHasCanvas()
  const toolbarRight = useSettingsStore((s) => s.toolbarPosition === 'right')
  const showRail = side === 'left' || !hasCanvas || toolbarRight
  const panelOnly = !showRail
  // Guard: if activeView is not present on this side (e.g. layout changed), clear it
  useEffect(() => {
    if (activeView !== null && !views.includes(activeView)) {
      setActiveView(null)
    }
  }, [activeView, views, setActiveView])

  const isExpanded = activeView !== null && !(panelOnly && sidebarHidden)
  const isFloating = activeView === 'workspaces' || activeView === 'explorer'
  const isEmpty = views.length === 0

  // macOS: the traffic-light island (MacWindowChrome) floats over the top-left,
  // so the left sidebar insets its content below it while its surface fills to
  // y=0 (seamless behind the lights). Only the left side sits under it. Nothing
  // of ours lives in that strip any more (the rail carries its own toggle in its
  // own 36px header), so it exists purely to clear the lights — in native
  // fullscreen the OS hides them and the inset must collapse, or the rail and
  // content stay pushed down by an empty band.
  const isFullscreen = useWindowFullscreen()
  const macChromeInset = side === 'left' && IS_MAC && !isFullscreen ? MAC_CHROME_HEIGHT : 0

  const [width, setWidth] = useState(defaultWidth)
  const [isResizing, setIsResizing] = useState(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(0)

  const selectedWorkspace = useAppStore((s) => {
    const id = s.selectedWorkspaceId
    return s.workspaces.find((w) => w.id === id)
  })
  const rootPath = selectedWorkspace?.rootPath ?? ''
  const workspaceId = selectedWorkspace?.id ?? ''
  // The rail's buttons act on the focused canvas, else the last used (REQ-012).
  const railCanvasPanelId = useToolbarCanvasPanelId(workspaceId)
  const railCreateHandlers = useCanvasCreateHandlers(workspaceId, railCanvasPanelId)

  const handleResizeDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsResizing(true)
    startXRef.current = e.clientX
    startWidthRef.current = width
  }, [width])

  useEffect(() => {
    if (!isResizing) return
    let pendingX = startXRef.current
    let rafId = 0
    const onMove = (e: MouseEvent) => {
      pendingX = e.clientX
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          // Left: dragging right grows width; Right: dragging left grows width.
          const delta = side === 'left' ? pendingX - startXRef.current : startXRef.current - pendingX
          setWidth(Math.min(maxWidth, Math.max(minWidth, startWidthRef.current + delta)))
        })
      }
    }
    const onUp = () => setIsResizing(false)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [isResizing, side, minWidth, maxWidth])

  const handleIconClick = useCallback((view: SidebarView) => {
    if (activeView === view) setActiveView(null)
    else {
      if (view === 'cateAgent') captureForVoiceComposer()
      setActiveView(view)
    }
  }, [activeView, setActiveView])

  const bar = (
    <div
      className="flex-shrink-0 flex flex-col items-center h-full relative"
      style={{
        width: BAR_WIDTH,
        backgroundColor: isExpanded
          ? 'color-mix(in srgb, var(--surface-0) 60%, transparent)'
          : undefined,
      }}
    >
      {/* Collapse toggle — its own 36px header so it centers on the same line
          as the canvas tab bar's +/split buttons, then fully hides this
          sidebar. Reopened from the floating edge toggle in MainWindowShell.
          The icon points toward the window edge it collapses to. */}
      <div className="flex items-center justify-center w-full flex-shrink-0" style={{ height: 36 }}>
        <Tooltip label={t('workspace:sidebar.hide')} placement={side === 'left' ? 'right' : 'left'}>
          <button
            type="button"
            className="flex items-center justify-center w-8 h-8 rounded-lg text-muted hover:text-secondary hover:bg-hover transition-colors"
            onClick={() => setSidebarHidden(true)}
            aria-label={t('workspace:sidebar.hide')}
          >
            <SidebarSimple
              size={16}
              className="pointer-events-none"
              style={side === 'right' ? { transform: 'scaleX(-1)' } : undefined}
            />
          </button>
        </Tooltip>
      </div>
      {side === 'right' ? (
        <ToolbarItems
          layout="rail"
          canvasPanelId={railCanvasPanelId}
          workspaceId={workspaceId}
          rootPath={rootPath}
          {...railCreateHandlers}
        />
      ) : (
        <div className="flex flex-col items-center w-full relative">
          {views.map((view) => {
            const meta = VIEW_META[view]
            const Icon = meta.icon
            const isActive = activeView === view
            return (
              <div key={view} className="relative w-full flex items-center justify-center">
                <div
                  role="button"
                  tabIndex={0}
                  data-sidebar-icon=""
                  data-sidebar-view={view}
                  onMouseDown={event => {
                    if (view === 'cateAgent' && !isActive && event.button === 0 && document.activeElement?.closest('[data-panel-host]')) event.preventDefault()
                  }}
                  className={`relative flex items-center justify-center w-8 h-8 my-1 rounded-lg transition-colors cursor-pointer ${
                    isActive ? 'text-primary' : 'text-muted hover:text-secondary'
                  }`}
                  onClick={() => handleIconClick(view)}
                  title={isActive ? t(meta.activeTitleKey) : t(meta.titleKey)}
                >
                  <Icon size={16} className="pointer-events-none" />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )

  const floatingPanelStyle: React.CSSProperties | undefined = isFloating ? {
    display: sidebarHidden ? 'none' : undefined,
    position: 'absolute',
    top: macChromeInset,
    left: side === 'left' ? BAR_WIDTH : undefined,
    right: side === 'right' ? BAR_WIDTH : undefined,
    width,
    maxHeight: `calc(100% - ${macChromeInset}px)`,
    zIndex: 40,
    backgroundColor: 'var(--surface-1)',
    border: '1px solid var(--border-subtle)',
    borderRadius: '0 0 10px 10px',
    boxShadow: '0 8px 24px rgba(0,0,0,.2)',
  } : undefined

  const content = (
    <div
      data-sidebar-flyout={isFloating ? activeView : undefined}
      data-workspace-flyout={activeView === 'workspaces' ? side : undefined}
      style={floatingPanelStyle}
      className={`min-w-0 flex flex-col overflow-hidden transition-opacity duration-200 ${isFloating ? '' : 'flex-1 h-full relative'} ${
        isExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
      } ${
        // Left sidebar's vertical scrollbar is on its right edge — exactly where
        // the 6px resize handle sits. Inset the content by the handle width so
        // the scrollbar clears it and stays draggable. (The right sidebar's
        // scrollbar is next to its activity bar, away from its handle.)
        side === 'left' ? 'pr-1' : ''
      }`}
    >
      {side === 'left' && <NeedsInputSection />}
      {/* With the toolbar at the bottom the Voice panel stands alone, so it
          carries the close button the rail used to (Build Spec C-6). It closes
          Voice rather than hiding the sidebar: there is nothing else to hide
          (ASSUMPTION-02). */}
      {panelOnly && isExpanded && (
        <div className="flex items-center justify-end flex-shrink-0 relative" style={{ height: 36, padding: '0 6px' }}>
          <Tooltip label={t('workspace:sidebar.hide')} placement="left">
            <button
              type="button"
              data-voice-panel-close=""
              className="flex items-center justify-center w-8 h-8 rounded-lg text-muted hover:text-secondary hover:bg-hover transition-colors"
              onClick={() => setActiveView(null)}
              aria-label={t('workspace:sidebar.hide')}
            >
              <SidebarSimple size={16} className="pointer-events-none" style={{ transform: 'scaleX(-1)' }} />
            </button>
          </Tooltip>
        </div>
      )}
      <div className={isFloating ? 'flex flex-col min-h-0 overflow-hidden' : 'flex-1 min-h-0 overflow-hidden relative'}>
        {activeView && (
          <div key={activeView} className={isFloating ? 'flex flex-col min-h-0 animate-sidebar-view-in' : 'absolute inset-0 animate-sidebar-view-in'}>
            <SidebarViewContent view={activeView} rootPath={rootPath} isVisible={!sidebarHidden} />
          </div>
        )}
      </div>
      {isFloating && <div aria-label={activeView === 'workspaces' ? t('workspace:sidebar.resizeWorkspace') : t('workspace:sidebar.resizeExplorer')} className={`absolute top-0 bottom-0 ${side === 'left' ? 'right-0' : 'left-0'} w-[4px] cursor-col-resize z-10 ${isResizing ? 'bg-blue-500/30' : ''}`} onMouseDown={handleResizeDown} />}
    </div>
  )

  // Both rails share the three-state model: fully hidden (0), rail-only
  // (BAR_WIDTH), or opened (BAR_WIDTH + docked content width). Workspace/Explorer
  // floats beside the rail, so it reserves only BAR_WIDTH. An empty rail collapses
  // to 0 unless a drag revealed it as a drop target. The right rail also hosts
  // layouts/settings actions; the left does not.
  // The right side with a canvas has no rail: 0, or the panel's width while
  // Voice is open (Toolbar and Sidebar REQ-004).
  const sidebarWidth = panelOnly
    ? (isExpanded ? width : 0)
    : sidebarHidden || (isEmpty && side === 'left')
      ? 0
      : isExpanded && !isFloating
        ? BAR_WIDTH + width
        : BAR_WIDTH

  return (
    <div
      data-sidebar-scrollarea
      data-sidebar-side={side}
      data-testid={`sidebar-scrollarea-${side}`}
      className={`flex-shrink-0 relative flex flex-row h-full select-none ${isFloating && !sidebarHidden ? 'overflow-visible' : 'overflow-hidden'} ${
        isResizing ? '' : 'transition-[width] duration-200 ease-in-out'
      } ${
        // Hairline seam on each rail's canvas-facing edge (right rail's left
        // edge, left rail's right edge). Omitted at 0 width so no stray 1px
        // line shows when collapsed.
        sidebarWidth === 0
          ? ''
          : side === 'right'
            ? 'border-l border-subtle'
            : 'border-r border-subtle'
      }`}
      style={{
        width: sidebarWidth,
        // macOS: reserve the traffic-light island's height at the top so the
        // sidebar's surface fills to y=0 (seamless behind the lights) while its
        // content starts below them. box-sizing keeps the fill under the padding.
        paddingTop: macChromeInset,
        // Solid fill, no backdrop-filter (a live blur re-composites everything
        // behind it every frame). The right sidebar blends into the canvas
        // (canvas-bg); the left stays brighter (surface-1).
        backgroundColor: `var(${side === 'right' ? '--canvas-bg' : '--surface-1'})`,
      }}
    >
      {/* Opaque top strip — matches the dock tab bar height (36px) so the
          sidebar chrome lines up with the canvas tab bar. On the macOS left
          sidebar this band is the traffic-light inset (macChromeInset): nothing
          interactive sits under it (the rail/content start below the inset), so
          make it a window-drag region — otherwise the strip beside the traffic
          lights is a dead zone you can't drag the window by. Elsewhere it stays
          inert (pointer-events-none). */}
      <div
        className={`absolute top-0 left-0 right-0 h-9 ${macChromeInset > 0 ? '' : 'pointer-events-none'}`}
        style={{
          backgroundColor: side === 'right' ? 'var(--canvas-bg)' : 'var(--surface-1)',
          ...(macChromeInset > 0 ? { WebkitAppRegion: 'drag' } : {}),
        } as React.CSSProperties}
      />
      {/* Rail hugs the window edge (left rail on the left, right rail on the
          right); content sits on the canvas-facing side of each. */}
      {side === 'left' ? (
        <>
          {bar}
          {content}
        </>
      ) : (
        <>
          {content}
          {showRail && bar}
        </>
      )}

      {/* Resize handle on the inner edge, only when expanded */}
      {isExpanded && !isFloating && (
        <div
          className={`absolute top-0 ${side === 'left' ? 'right-0' : 'left-0'} w-[4px] h-full cursor-col-resize z-10 ${
            isResizing ? 'bg-blue-500/30' : ''
          }`}
          onMouseDown={handleResizeDown}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Public wrappers
// ---------------------------------------------------------------------------

export const RightSidebar: React.FC = () => (
  <ActivityBarSidebar side="right" defaultWidth={340} minWidth={240} maxWidth={600} />
)
