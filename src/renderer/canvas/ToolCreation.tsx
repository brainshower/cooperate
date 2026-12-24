import { createContext, useContext, useEffect, useState, useCallback, useMemo, type ReactNode } from 'react'
import { ACTIVE_TOOLS, type ToolId } from '../../shared/toolManifest'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { failureText } from '../shared/operationError'
import type { Point } from '../../shared/types'
import { getPanelDef } from '../panels/registry'
import { NewMapForm } from '../map/NewMapForm'
import { projectMapState } from '../map/mapStore'
import NewBoardForm from '../kanban/NewBoardForm'
import { projectBoardState } from '../kanban/boardStore'
import { Modal } from '../ui/Modal'
import { Tooltip } from '../ui/Tooltip'
import { ensureWorkspaceFolder } from '../lib/runAction'
import { folderToOpen } from '../lib/workspace/keepFolder'
import { useUIStore } from '../stores/uiStore'
import { ensureExtensionsStarted } from '../stores/extensionsStore'
import { TOOLBAR_BUTTON_BOX, TOOLBAR_FOCUS, TOOLBAR_GLYPH, type ToolbarButtonSize, type ToolbarTooltipSide } from './toolbar/toolbarLayout'
import { extensionSubmenus, runExtensionCommand, workspaceMenuExtensions } from '../extensions/extensionCreateMenu'

type MenuItem = { id?: string; label?: string; submenu?: MenuItem[] }
type Creation = { tool: ToolId; point?: Point }
const ToolCreationContext = createContext<{
  menus: () => Promise<MenuItem[]>
  act: (id: string | undefined, point?: Point) => Promise<boolean>
}>({ menus: async () => [], act: async () => false })
export const useToolCreation = () => useContext(ToolCreationContext)

/** All canvas entry points share the same argument-carrying tool workflow. With
 *  no canvas id (the tabs-only rail, Toolbar and Sidebar REQ-008) what is made
 *  or opened carries no placement, so it opens as a tab. */
export function ToolCreationProvider({ workspaceId, canvasPanelId, children }: { workspaceId: string; canvasPanelId: string | null; children: ReactNode }) {
  const placement = useMemo(() => (canvasPanelId ? { target: 'canvas' as const, canvasPanelId } : undefined), [canvasPanelId])
  const [creation, setCreation] = useState<Creation | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { ensureExtensionsStarted() }, [])
  const open = useCallback((tool: ToolId, boardId: string, point?: Point) => {
    const manifest = ACTIVE_TOOLS.find(([id]) => id === tool)?.[1]
    if (manifest) getPanelDef(manifest.panelType).create({ workspaceId, ...(tool === 'map' ? { mapId: boardId } : { boardId }), canvasPoint: point, placement })
    setCreation(null)
  }, [workspaceId, placement])
  const menus = useCallback(async (): Promise<MenuItem[]> => {
    // Refresh even with no board panel mounted, so closed stores stay reopenable.
    const state = await window.electronAPI.boardState({ workspaceId }).catch(() => null)
    if (state) projectBoardState(state)
    const maps = await window.electronAPI.mapState({ workspaceId }).catch(() => null)
    if (maps) projectMapState(maps)
    // After Board and Map: one submenu per ready extension (REQ-051.2).
    const extensions = extensionSubmenus(workspaceMenuExtensions(workspaceId))
    return [...ACTIVE_TOOLS.map(([id, tool]) => ({ label: t(tool.labelKey), submenu: [
      { id: `tool:${id}:new`, label: t(tool.canvas.newLabelKey) },
      { id: `tool:${id}:open`, label: t(tool.canvas.openLabelKey) },
      ...(id === 'map' ? Object.values(maps?.maps ?? {}).map(entry => entry.map) : (state?.boards ?? []).map(entry => entry.board)).filter(store => !store.archived_at).map(store => ({ id: `tool:${id}:existing:${store.id}`, label: store.name })),
      ...(id === 'board' ? [{ id: 'tool:board:manage', label: t('canvas:toolCreation.manageBoards') }] : []),
    ] })), ...extensions]
  }, [workspaceId])
  const act = useCallback(async (id: string | undefined, point?: Point): Promise<boolean> => {
    // An extension's entry: what it makes or opens lands on this canvas, at the point clicked.
    if (await runExtensionCommand(id, workspaceId, placement ? { placement, position: point } : {})) return true
    if (!id?.startsWith('tool:')) return false
    const [, toolId, action, ...rest] = id.split(':')
    const tool = ACTIVE_TOOLS.find(([key]) => key === toolId)
    if (!tool) return false
    setError('')
    try {
      if (tool[0] === 'board' && action === 'manage') {
        useUIStore.getState().setBoardManagement({ workspaceId, placement, position: point })
        return true
      }
      if (!await ensureWorkspaceFolder(workspaceId)) return true
      if (action === 'new') {
        setCreation({ tool: tool[0], point })
      } else if (action === 'open' && tool[0] === 'map') {
        const where = await folderToOpen(workspaceId)
        if (!where) return true
        const result = await window.electronAPI.mapOpen({ workspaceId, ...where })
        if (result && 'mapId' in result) open(tool[0], result.mapId, point)
        else if (result && 'message' in result) throw new Error(failureText(result, t('boards:map.operationFailed')))
      } else if (action === 'open') {
        const where = await folderToOpen(workspaceId)
        if (!where) return true
        const result = await window.electronAPI.boardOpen({ workspaceId, ...where })
        if (result) open(tool[0], result.boardId, point)
      } else if (action === 'existing') open(tool[0], rest.join(':'), point)
    } catch (reason) { setError(shownText(String(reason))) }
    return true
  }, [workspaceId, placement, open])
  const context = useMemo(() => ({ menus, act }), [menus, act])
  return <ToolCreationContext.Provider value={context}>
    {children}
    {creation && <Modal title={creation.tool === 'map' ? t('canvas:toolCreation.newMapTitle') : t('canvas:toolCreation.newBoardTitle')} width={480} onClose={() => setCreation(null)}>{creation.tool === 'map' ? <NewMapForm workspaceId={workspaceId} onCreated={id => open(creation.tool, id, creation.point)} onCancel={() => setCreation(null)} /> : <NewBoardForm workspaceId={workspaceId} onCreated={id => open(creation.tool, id, creation.point)} onCancel={() => setCreation(null)} />}</Modal>}
    {error && <Modal title={t('canvas:toolCreation.errorTitle')} onClose={() => setError('')}><p role="alert" className="p-3 text-sm text-primary">{error}</p></Modal>}
  </ToolCreationContext.Provider>
}

export function ToolCreationButtons({ empty = false, tooltipPlacement = 'top', size = 'regular' }: { empty?: boolean; tooltipPlacement?: ToolbarTooltipSide; size?: ToolbarButtonSize }) {
  const { menus, act } = useToolCreation()
  const [error, setError] = useState('')
  return <>{ACTIVE_TOOLS.map(([id, tool], index) => {
    const Icon = getPanelDef(tool.panelType).icon
    return empty ? <div key={id} className="flex gap-3">
      <button onClick={() => { void act(`tool:${id}:new`) }}>{t(tool.canvas.newLabelKey)}</button>
      <button onClick={() => { void act(`tool:${id}:open`) }}>{t(tool.canvas.openLabelKey)}</button>
    </div> : <Tooltip key={id} label={t(tool.labelKey)} placement={tooltipPlacement}><button type="button" aria-label={t(tool.labelKey)} className={`flex ${TOOLBAR_BUTTON_BOX[size]} items-center justify-center rounded-full text-secondary hover:bg-hover-strong hover:text-primary focus:outline-none ${TOOLBAR_FOCUS}`} onClick={() => {
      void menus().then(items => window.electronAPI.showContextMenu(items[index]?.submenu ?? [])).then(selected => act(selected ?? undefined)).catch(reason => setError(String(reason)))
    }}><Icon size={TOOLBAR_GLYPH[size]} /></button></Tooltip>
  })}{error && <span role="alert">{error}</span>}</>
}
