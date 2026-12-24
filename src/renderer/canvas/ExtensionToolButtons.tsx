// The toolbar's extension buttons (Build Spec C-20, REQ-051.1): one icon button
// per ready extension that declares item kinds, after Board and Map, in the same size and states. A
// click opens a native menu headed by the extension's name: New <kind>… and
// Open…, New ▸ for several kinds, or just Open for a kind with one item per
// workspace. What it makes or opens lands on this canvas, or, with no canvas
// (the tabs-only rail, Toolbar and Sidebar REQ-008), opens as a tab.
import { useEffect, useMemo } from 'react'
import { Tooltip } from '../ui/Tooltip'
import { useAppStore } from '../stores/appStore'
import { ensureExtensionsStarted, useWorkspaceExtensions } from '../stores/extensionsStore'
import { PuzzlePiece } from '@phosphor-icons/react'
import { phosphorIconByName } from '../extensions/extensionIcon'
import { extensionToolbarMenu, menuExtensionsIn, runExtensionCommand } from '../extensions/extensionCreateMenu'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { TOOLBAR_BUTTON_BOX, TOOLBAR_FOCUS, TOOLBAR_GLYPH, type ToolbarButtonSize, type ToolbarTooltipSide } from './toolbar/toolbarLayout'

export function ExtensionToolButtons({ workspaceId, canvasPanelId, tooltipPlacement = 'top', size = 'regular' }: { workspaceId: string; canvasPanelId: string | null; tooltipPlacement?: ToolbarTooltipSide; size?: ToolbarButtonSize }) {
  const where = useWorkspaceExtensions(workspaceId)
  const remote = useAppStore(state => {
    const rootPath = state.workspaces.find(workspace => workspace.id === workspaceId)?.rootPath
    return !!rootPath && !isLocalLocator(rootPath)
  })
  useEffect(() => { ensureExtensionsStarted() }, [])
  const extensions = useMemo(() => menuExtensionsIn(where, remote), [where.list, where.kind, remote]) // eslint-disable-line react-hooks/exhaustive-deps
  return <>{extensions.map(extension => { const Glyph = phosphorIconByName(extension.icon) ?? PuzzlePiece; return <Tooltip key={extension.id} label={extension.name} placement={tooltipPlacement}>
    <button type="button" aria-label={extension.name} data-extension-tool={extension.id}
      className={`flex ${TOOLBAR_BUTTON_BOX[size]} items-center justify-center rounded-full text-secondary hover:bg-hover-strong hover:text-primary focus:outline-none ${TOOLBAR_FOCUS}`}
      onClick={() => {
        void window.electronAPI.showContextMenu(extensionToolbarMenu(extension))
          .then(picked => runExtensionCommand(picked, workspaceId, canvasPanelId ? { placement: { target: 'canvas', canvasPanelId } } : {}))
          .catch(() => undefined)
      }}>
      {/* The toolbar's own glyph colour, like Board and Map (C-20). */}
      <Glyph size={TOOLBAR_GLYPH[size]} aria-hidden />
    </button>
  </Tooltip> })}</>
}
