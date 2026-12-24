import { creationAction } from '../lib/menuKeys'
import { shortcutLabel } from '../../shared/i18n/labels'
import { FOCUS_RING } from '../../agent/renderer/header/focusRing'
import { setOpenPoint, useQuickChatRequest, type ScreenPoint } from '../lib/quickChatShortcut'
import {closedOutcome,previewAlone,useQuickPreview,withPreview} from '../../agent/renderer/QuickOutcomeLines'
import { CHAT_DRAG_MIME, readChatDrag } from '../drag/fileDragPayload'
import { endChatDrag } from '../drag/chatDragState'
import { createSeededChatPanel } from '../drag/openChatDrop'
import { panelNeedsInput, useInterruptStore } from '../interrupts/interruptStore'
import { useAgentInfoByPanel } from '../hooks/useAgentPanelInfo'
// =============================================================================
// DockTabStack — tab bar + renders the active panel's component.
// Supports dock-aware drag initiation from tabs and drop zone registration.
// =============================================================================

import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useDockStoreApi } from '../stores/DockStoreContext'
import { registerDropZone, useDragStore } from '../drag'
import type { DockTabStack as DockTabStackType, PanelState, PanelType } from '../../shared/types'
import { useChatsStore } from '../stores/chatsStore'
import { useAppStore } from '../stores/appStore'
import { resolvePanelLocation } from '../lib/workspace/canvasAccess'
import { hasDetachedPdfThumbnails } from '../panels/keepMountedPanels'
import { PanelChromeProvider, type PanelChromeApi } from '../panels/panelChrome'
import { Columns, DotsThree, Plus } from '@phosphor-icons/react'
import { PANEL_ICONS } from '../panels/panelIcons'
import { QuickChatLayer } from '../../agent/renderer/quickChat/QuickChatLayer'
import type { Entry } from '../../agent/renderer/quickChat/QuickChatPicker'
import { pendingQuickChatInterrupt, useQuickChatAnswerReveal } from '../../agent/renderer/quickChat/quickChatInterrupt'
import { directAgentKey } from '../../agent/renderer/directChatSession'
import { useCodingStore } from '../../agent/renderer/codingStore'
import { attachedChatInProgress } from '../../agent/renderer/attachedChatLifetime'
import type { QuickChatState } from '../../shared/types'
import { AttachedChatPane } from '../../agent/renderer/AttachedChatPane'
import { closeAttachedChat } from '../../agent/renderer/attachedChatLifetime'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { showPanelMenu, useHasPanelMenu } from '../panels/panelMenu'
import { TitleStripControls } from './TitleStripControls'
import { DockTabBar } from './DockTabBar'
import { DockTabContextMenu, SPLIT_MENU_ITEMS } from './DockTabContextMenu'
import type { SplitMenuItem } from './DockTabContextMenu'
import type { CanvasMoveSource } from '../lib/workspace/canvasMove'
import { useDockTabActions, useAcceptsPanelType } from './useDockTabActions'
import { setActivePanel } from '../lib/activePanel'
import { Tooltip } from '../ui/Tooltip'
import { useDockTabDrag } from './useDockTabDrag'
import { useStartedTabs } from './useStartedTabs'
import { PANEL_DEFINITIONS, keepsMountedWhenTabHidden } from '../../shared/panels'
import type { AppKey } from '../../shared/i18n'
import { useT } from '../i18n'

/** Resource key of the "+" tab button's label per panel type. Resolved at render. */
const NEW_TAB_LABEL_KEYS: Record<PanelType, AppKey> = {
  terminal: 'canvas:docking.newTab.terminal',
  browser: 'canvas:docking.newTab.browser',
  editor: 'canvas:docking.newTab.editor',
  outline: 'canvas:docking.newTab.outline',
  canvas: 'canvas:docking.newTab.canvas',
  cateAgent: 'canvas:docking.newTab.cateAgent',
  document: 'canvas:docking.newTab.document',
  extension: 'canvas:docking.newTab.extension',
  kanban: 'canvas:docking.newTab.kanban',
  map: 'canvas:docking.newTab.map',
  search: 'canvas:docking.newTab.search',
  contextReadout: 'canvas:docking.newTab.contextReadout',
  artifact: 'canvas:docking.newTab.artifact',
}

function newTabLabelKey(type: PanelType): AppKey {
  return PANEL_DEFINITIONS[type] ? NEW_TAB_LABEL_KEYS[type] : 'canvas:docking.newTab.fallback'
}

export interface SingleCanvasChrome {
  dragInsets?: { left: number; right: number }
}

interface DockTabStackProps {
  stack: DockTabStackType
  zone: 'left' | 'right' | 'bottom' | 'center'
  renderPanel: (panelId: string) => React.ReactNode
  getPanelTitle: (panelId: string) => string
  onClosePanel?: (panelId: string) => void
  getPanel?: (panelId: string) => PanelState | undefined
  workspaceId?: string
  onPanelRemoved?: (panelId: string) => void
  onPanelRenamed?: (panelId: string, title: string) => void
  /** Panel types this stack will refuse from new-tab / split menus and from
   *  drag-and-drop. */
  excludePanelTypes?: PanelType[]
  /** Extra controls rendered to the right of the +/split buttons. */
  trailingControls?: React.ReactNode
  showLockMark?: boolean
  /** Mouse-down handler for the tab bar — fired both for the empty header
   *  area (no panelId) and for individual tab clicks (panelId set). */
  onTabBarMouseDown?: (e: React.MouseEvent, panelId?: string) => void
  /** When true, new panels skip global dock placement. */
  localOnly?: boolean
  canvasMove?: CanvasMoveSource
  moveWholeWindowFromTabBar?: boolean
  canvasAttachedSourceId?: string
  /** When true, render a slimmer tab bar (used by canvas-node mini-docks). */
  compact?: boolean
  /** The enclosing canvas node already draws the attention outline. */
  suppressAttentionOutline?: boolean
  /** When true, this stack's drop-zone returns a null rect so it can't be
   *  hit-tested as a target. */
  dropDisabled?: boolean
  /** Main window's root center stack can omit its header for a lone canvas. */
  singleCanvasChrome?: SingleCanvasChrome
}

export default function DockTabStack({ stack, zone: zoneProp, renderPanel, getPanelTitle, onClosePanel, getPanel: getPanelProp, workspaceId: workspaceIdProp, onPanelRemoved, onPanelRenamed, excludePanelTypes, trailingControls, showLockMark, onTabBarMouseDown, localOnly, canvasMove, moveWholeWindowFromTabBar, compact, suppressAttentionOutline = false, dropDisabled, singleCanvasChrome }: DockTabStackProps) {
  const t = useT()
  const dockStoreApi = useDockStoreApi()
  const mainDock = useContext(WindowTypeContext) === 'main' && !localOnly
  const stackRef = useRef<HTMLDivElement>(null)

  const isDragging = useDragStore((s) => s.isDragging)
  const target = useDragStore((s) => s.target)
  const dragSource = useDragStore((s) => s.source)

  // Memoise the accept predicate so the registered entry is stable across
  // renders (the registry compares by entry identity).
  const acceptsPanelType = useAcceptsPanelType(excludePanelTypes)

  // Register this tab stack as a drop zone.
  const dropDisabledRef = useRef(false)
  dropDisabledRef.current = !!dropDisabled
  useEffect(() => {
    return registerDropZone({
      id: `stack-${stack.id}`,
      zone: zoneProp,
      stackId: stack.id,
      mainDock,
      getRect: () =>
        dropDisabledRef.current ? null : stackRef.current?.getBoundingClientRect() ?? null,
      getElement: () => stackRef.current,
      dockStoreApi,
      acceptsPanelType,
    })
  }, [stack.id, zoneProp, dockStoreApi, acceptsPanelType, mainDock])

  const activePanelId = stack.panelIds[stack.activeIndex]

  // Effective workspace for status lookups: explicit prop, else the selected
  // workspace (matches resolvePanel's fallback). Subscribed so a workspace
  // switch re-scopes the tab agent indicators.
  const selectedWorkspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const effectiveWorkspaceId = workspaceIdProp ?? selectedWorkspaceId

  const resolvePanel = useCallback(
    (panelId: string): PanelState | undefined => {
      if (getPanelProp) return getPanelProp(panelId)
      const wsId = workspaceIdProp ?? useAppStore.getState().selectedWorkspaceId
      const ws = useAppStore.getState().workspaces.find((w) => w.id === wsId)
      return ws?.panels[panelId]
    },
    [getPanelProp, workspaceIdProp],
  )

  const hasCanvasTab = stack.panelIds.some(id => resolvePanel(id)?.type === 'canvas')
  const detachedPdfIds = useAppStore(useShallow(state => {
    const panels = state.workspaces.find(workspace => workspace.id === effectiveWorkspaceId)?.panels
    if (!panels) return []
    const ids = hasCanvasTab ? Object.keys(panels) : stack.panelIds
    return ids.filter(id => hasDetachedPdfThumbnails(panels[id]))
  }))
  // A canvas tab owns the viewport and the node's tab stack, so hiding that
  // canvas must keep it mounted too when one of its PDFs has a page window.
  const canvasesWithDetachedPdf = new Set<string>()
  if (hasCanvasTab) {
    for (const id of detachedPdfIds) {
      const location = resolvePanelLocation(effectiveWorkspaceId, id)
      if (location?.kind === 'canvas') canvasesWithDetachedPdf.add(location.canvasPanelId)
    }
  }
  const keepMounted = (id: string) => {
    const panel = resolvePanel(id)
    return keepsMountedWhenTabHidden(panel?.type) || hasDetachedPdfThumbnails(panel) || canvasesWithDetachedPdf.has(id)
  }
  const started = useStartedTabs(stack.panelIds, activePanelId, keepMounted)
  const agentInfo = useAgentInfoByPanel(effectiveWorkspaceId)
  const pendingInput = useInterruptStore(state => panelNeedsInput(state.pending, effectiveWorkspaceId, activePanelId))
  const needsInput = pendingInput || agentInfo[activePanelId]?.state === 'waitingForInput'
  const showAttentionOutline = needsInput && !suppressAttentionOutline

  const activePanel = activePanelId ? resolvePanel(activePanelId) : undefined
  const hasPanelMenu = useHasPanelMenu(activePanelId)
  const [panelMenuOpen, setPanelMenuOpen] = useState(false)

  // Set while the visible panel's own UI covers its top-right corner (see the
  // worktree chip below, which otherwise overlays exactly there).
  const [, setCornerClaimed] = useState(false)
  const [titleControls, setTitleControls] = useState<HTMLDivElement | null>(null)
  const [terminalFolders, setTerminalFolders] = useState<Record<string, string>>({})
  const setTitlePath = useCallback((path: string | undefined) => {
    if (!activePanelId) return
    setTerminalFolders(previous => {
      if (previous[activePanelId] === path) return previous
      const folders = { ...previous }
      if (path) folders[activePanelId] = path
      else delete folders[activePanelId]
      return folders
    })
  }, [activePanelId])
  const chromeApi = useMemo<PanelChromeApi>(() => ({ setCornerClaimed, titleControls, setTitlePath }), [titleControls, setTitlePath])
  const rootPath = useAppStore(state => state.workspaces.find(workspace => workspace.id === effectiveWorkspaceId)?.rootPath)
  const [home, setHome] = useState<{ root: string; path?: string }>()
  useEffect(() => {
    if (!rootPath || !stack.panelIds.some(id => ['terminal', 'editor', 'document'].includes(resolvePanel(id)?.type ?? ''))) return
    let active = true
    void window.electronAPI?.fsHomeDirectory?.(rootPath).then(path => { if (active) setHome({ root: rootPath, path }) }).catch(() => {})
    return () => { active = false }
  }, [rootPath, resolvePanel, stack.panelIds])

  const owner = useAppStore(state => state.workspaces.find(w => w.id === effectiveWorkspaceId)?.panels[activePanelId])
  const shown = useQuickPreview(state=>state[activePanelId])
  const preview = shown?.id
  const records = useChatsStore(state=>state.chatsByRoot[rootPath ?? ''])
  const previewChat = records?.find(c=>c.id===preview)
  const attachedSourceId = owner?.attachedChat || previewChat ? activePanelId : undefined
  const chats:QuickChatState[] = withPreview(owner?.quickChats ?? [],previewChat ? shown : undefined)
  const [picked, pick] = useState<string>()
  const newest = chats.at(-1)?.chatId
  useEffect(()=>pick(preview ?? newest),[newest,preview])
  const chatId = chats.find(c=>c.chatId===picked)?.chatId || chats.at(-1)?.chatId || null
  const [focusRequest, setFocusRequest] = useState(0)
  const answerReveal = useQuickChatAnswerReveal(request =>
    effectiveWorkspaceId && request && request.workspaceId === effectiveWorkspaceId && request.panelId === activePanelId
      ? request
      : null)
  useEffect(()=>{
    if (!answerReveal) return
    pick(answerReveal.chatId)
    setFocusRequest(value=>value+1)
  },[answerReveal])
  const [attachmentBusy, setAttachmentBusy] = useState(false)
  const pendingAttachment = useRef(false)
  const attachedOpen = !!chatId || (!!attachedSourceId && !rootPath)
  const attachLabel = shortcutLabel('quickChat')
  const canOpenAttachment = !!owner && owner.type !== 'canvas'
  const saveChats = useCallback((items:QuickChatState[])=>{
    useAppStore.getState().setPanelQuickChats(effectiveWorkspaceId, activePanelId, items.filter(c=>c.chatId!==preview || owner?.quickChats?.some(item=>item.chatId===preview)))
  },[effectiveWorkspaceId,activePanelId,preview,owner?.quickChats])
  const runs = useCodingStore(state=>state.panels)
  const interrupts=useInterruptStore(state=>state.pending)
  const entries:Entry[] = chats.map(({chatId:id})=>{
    const record=records?.find(c=>c.id===id)
    const instruction=record?.quickSource?.instruction
    const key=directAgentKey(id)
    const asking=pendingQuickChatInterrupt(interrupts,effectiveWorkspaceId,id)
    return {id,readOnly:id===preview || !!record?.archivedAt,alone:id===preview && shown?.alone!==undefined ? shown.alone : record && previewAlone(record,activePanelId),
      title:instruction && record?.quickContinueAt===undefined ? instruction : t('canvas:attachedChat.subject',{name:instruction || (record?.archivedAt && record.quickSubject?.name) || getPanelTitle(activePanelId)}),
      status:record?.archivedAt?'done':asking?'asking':attachedChatInProgress(runs[key])?'working':'done'}
  })

  useEffect(() => {
    if (!attachedSourceId || !rootPath || !window.electronAPI?.attachedChat) return
    let current = true
    const saved = useAppStore.getState().workspaces.find(w=>w.id===effectiveWorkspaceId)?.panels[attachedSourceId]?.quickChats
    void window.electronAPI.attachedChat(effectiveWorkspaceId, attachedSourceId, 'list',undefined,saved).then(list => {
      if (!current || !list) return
      for(const chat of list) useChatsStore.getState().setAttachedChat(rootPath, attachedSourceId, chat)
      if (saved?.length && list.length === saved.length && list.some((chat,i)=>chat.id !== saved[i].chatId)) {
        saveChats(list.map((chat,i)=>({...saved[i],chatId:chat.id})))
      }
    }).catch(() => {
      const text = t('canvas:attachedChat.openFailed')
      showTransientNotice({state:'error',lead:text,text})
    })
    return () => { current = false }
  }, [attachedSourceId, effectiveWorkspaceId, rootPath, saveChats,t])

  const openAttachment = useCallback(async (sourceId: string, at?: ScreenPoint) => {
    if (pendingAttachment.current) return
    const app = useAppStore.getState()
    const panel = app.workspaces.find(workspace => workspace.id === effectiveWorkspaceId)?.panels[sourceId]
    if (!panel) return
    if (!rootPath) {
      app.setPanelAttachedChat(effectiveWorkspaceId, sourceId)
      return
    }
    pendingAttachment.current = true
    setAttachmentBusy(true)
    try {
      const { title, filePath, boardId, mapId, extensionItemId, artifactId, name } = panel
      const chat = await window.electronAPI.attachedChat(effectiveWorkspaceId, sourceId, 'openNew',
        { title, filePath, boardId, mapId, extensionItemId, artifactId, name })
      if(!chat) throw new Error()
      if (at) setOpenPoint(chat.id, at)
      useChatsStore.getState().setAttachedChat(rootPath, sourceId, chat)
      app.setPanelQuickChats(effectiveWorkspaceId,sourceId,[...(panel.quickChats??[]),{chatId:chat.id}])
      pick(chat.id)
      setFocusRequest(value => value + 1)
    } catch {
      const text = t('canvas:attachedChat.openFailed')
      showTransientNotice({ state: 'error', lead: text, text })
    } finally {
      pendingAttachment.current = false
      setAttachmentBusy(false)
    }
  }, [effectiveWorkspaceId, rootPath, t])

  // The quick chat key (Agent UI Redesign REQ-037 AC5): a press aimed at this
  // stack's window opens a quick chat as the button does. Only new presses count.
  useEffect(() => {
    if (!canOpenAttachment) return
    return useQuickChatRequest.subscribe((request, before) => {
      if (request.seq !== before.seq && request.panelId === activePanelId) void openAttachment(activePanelId, request.at)
    })
  }, [canOpenAttachment, activePanelId, openAttachment])

  const closeAttachment = async (id:string) => {
    if (!attachedSourceId || pendingAttachment.current) return
    if(id===preview){
      useQuickPreview.setState({[activePanelId]:undefined})
      return
    }
    pendingAttachment.current = true
    setAttachmentBusy(true)
    try {
      const record=records?.find(c=>c.id===id)
      const outcome=closedOutcome(record,runs[directAgentKey(id)]?.messages ?? [],rootPath)
      if (await closeAttachedChat(effectiveWorkspaceId, rootPath ?? '', attachedSourceId,id,outcome)) {
        saveChats(chats.filter(c=>c.chatId!==id))
        setFocusRequest(0)
        requestAnimationFrame(() => stackRef.current?.querySelector<HTMLButtonElement>('[data-attach-chat]')?.focus())
      }
    } finally {
      pendingAttachment.current = false
      setAttachmentBusy(false)
    }
  }

  // Tab interaction actions (rename, click, context menus, add/split helpers).
  const actions = useDockTabActions({
    stack,
    zone: zoneProp,
    dockStoreApi,
    workspaceId: workspaceIdProp,
    getPanelProp,
    onClosePanel,
    onPanelRemoved,
    onPanelRenamed,
    excludePanelTypes,
    localOnly,
    canvasMove,
    moveWholeWindowFromTabBar,
    openAttachment: canOpenAttachment ? openAttachment : undefined,
    attachedSourceId,
  })

  // Main-dock tab drag (canvas-node mini-docks route through onTabBarMouseDown).
  const { handleTabMouseDown } = useDockTabDrag({
    stackId: stack.id,
    zone: zoneProp,
    dockStoreApi,
    getPanel: getPanelProp,
    sourceNodeId: canvasMove?.nodeId,
  })

  const excludeKey = (excludePanelTypes ?? []).join(',')
  const visibleSplitItems = useMemo<SplitMenuItem[]>(
    () => SPLIT_MENU_ITEMS.filter((m) => !excludePanelTypes?.includes(m.type)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [excludeKey],
  )

  const onEmptyContextMenu = useCallback(
    (e: React.MouseEvent) => {
      void actions.handleTabBarContextMenu(e, visibleSplitItems)
    },
    [actions, visibleSplitItems],
  )

  // --- Split button (with long-press menu) ---------------------------------
  const [splitMenuOpen, setSplitMenuOpen] = useState(false)
  const [splitMenuPos, setSplitMenuPos] = useState<{ top: number; right: number } | null>(null)
  const splitButtonRef = useRef<HTMLButtonElement>(null)
  const longPressTimer = useRef<number | null>(null)
  const longPressFired = useRef(false)
  const springLoadTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (springLoadTimer.current) {
        window.clearTimeout(springLoadTimer.current)
        springLoadTimer.current = null
      }
    }
  }, [])

  const handleSplitClick = useCallback(() => {
    if (longPressFired.current) {
      longPressFired.current = false
      return
    }
    if (!activePanel) return
    actions.splitWithType(activePanel.type)
  }, [activePanel, actions])

  const handleSplitMouseDown = useCallback(() => {
    longPressFired.current = false
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current)
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true
      const rect = splitButtonRef.current?.getBoundingClientRect()
      if (rect) {
        setSplitMenuPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right })
      }
      setSplitMenuOpen(true)
    }, 350)
  }, [])

  const cancelLongPress = useCallback(() => {
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
  }, [])

  useEffect(() => {
    if (!splitMenuOpen) return
    const onDown = () => setSplitMenuOpen(false)
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [splitMenuOpen])

  // Inline "new tab" placeholder when a dock-tab drop targets this stack.
  // The resolver already vetoes invalid self-drops (single-tab same-stack);
  // anything that arrives here as a dock-tab target is a real reorder/redock,
  // so we show the placeholder regardless of source identity.
  const showTabPlaceholder =
    isDragging &&
    target?.kind === 'dock-tab' &&
    target.stackId === stack.id

  // When the dragged tab originates from THIS stack, hide it from the strip
  // and slot the placeholder at its original index (clamped so a leading
  // drag still leaves the next tab in front of the placeholder).
  const selfTabDrag = useMemo(() => {
    if (!showTabPlaceholder) return null
    if (!dragSource || dragSource.origin.kind !== 'dock-tab') return null
    if (dragSource.origin.stackId !== stack.id) return null
    const idx = stack.panelIds.indexOf(dragSource.panelId)
    if (idx < 0) return null
    return { draggedPanelId: dragSource.panelId, originalIndex: idx }
  }, [showTabPlaceholder, dragSource, stack.id, stack.panelIds])

  // Center-zone tabs float over the panel body ONLY for a canvas, so the canvas
  // grid shows through behind the chromeless header. For any other panel type a
  // floating header would leave the panel's own content/toolbar (e.g. an editor's
  // markdown Preview strip) sitting behind the tabs AND the window chrome
  // (traffic-light island / sidebar toggles), which reads as a broken overlay. So
  // non-canvas center stacks use a solid, in-flow strip that pushes content down —
  // exactly like the docked side/bottom stacks.
  const floatingCenterTabs =
    !compact && zoneProp === 'center' && activePanel?.type === 'canvas'
  const hideCanvasTabBar = !!singleCanvasChrome && stack.panelIds.length === 1 && activePanel?.type === 'canvas'
  const canvasDragInsets = isDragging ? undefined : singleCanvasChrome?.dragInsets

  const chatTarget = (event: React.DragEvent) => {
    const element = event.target as Element
    const targeted = element.closest?.('[data-dock-panel-id]')?.getAttribute('data-dock-panel-id')
    const panel = targeted && stack.panelIds.includes(targeted) ? resolvePanel(targeted) : undefined
    return panel?.type === 'cateAgent' ? panel : activePanel
  }

  return (
    <div
      ref={stackRef}
      // Lets an ancestor map a pointer target back to the leaf stack it landed
      // in — CanvasNode uses it to learn WHICH pane of a split mini-dock the
      // user pressed, so focus goes to that pane and not the first leaf.
      data-dock-stack-id={stack.id}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes(CHAT_DRAG_MIME) || chatTarget(event)?.type !== 'cateAgent') return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
      }}
      onDrop={event => {
        const payload = readChatDrag(event.dataTransfer)
        const panel = chatTarget(event)
        if (!payload || panel?.type !== 'cateAgent' || !effectiveWorkspaceId) return
        event.preventDefault()
        event.stopPropagation()
        if (useChatsStore.getState().getChat(payload.rootPath, payload.chatId)?.hostPanelId !== panel.id) {
          createSeededChatPanel(effectiveWorkspaceId, payload, undefined, { target: 'none' }, id => {
            dockStoreApi.getState().dockPanel(id, zoneProp, { type: 'tab', stackId: stack.id })
          })
        }
        endChatDrag()
      }}
      className={`flex flex-col h-full min-h-0 relative${showAttentionOutline ? ' interrupt-await' : ''}`}
      style={showAttentionOutline ? { outline: `2px solid ${'var(--status-needs-input)'}`, outlineOffset: -2 } : undefined}
      // Mark this stack's active tab as the active panel on any pointer-down
      // inside it (tab bar OR content), so a panel-create shortcut lands here —
      // even in a split and even when the click didn't land on a focusable
      // element. Capture phase so a canvas docked in this stack can re-assert
      // itself on the bubble phase (CanvasPanel sets the same canvas panel, so
      // they agree). `localOnly` mini-docks (canvas nodes) opt out — they must
      // not steal the window-global active panel.
      onPointerDownCapture={
        localOnly
          ? undefined
          : (event) => {
              if (!event.currentTarget.contains(event.target as Node)) return
              const activePanelId = stack.panelIds[stack.activeIndex]
              if (activePanelId) setActivePanel(activePanelId)
            }
      }
    >
      {/* Tab bar — VS Code style: dark strip with active tab merging into the
          content area below via a top accent border. */}
      {hideCanvasTabBar ? (
        showTabPlaceholder ? (
          <div aria-hidden className="dock-tab-bar-floating drop-active pointer-events-none absolute inset-x-0 top-0 z-20 h-8" />
        ) : canvasDragInsets && (
          <div
            aria-hidden
            className="titlebar-drag absolute top-0 z-20 h-8 select-none"
            style={canvasDragInsets}
          />
        )
      ) : (
      <div
        className={`dock-tab-bar flex items-center overflow-hidden ${
          // The canvas header floats: it's positioned absolutely so the canvas
          // content fills the full height BEHIND it, and its background + divider
          // stay transparent until hovered (see .dock-tab-bar-floating in
          // globals.css) — so at rest only the tabs and buttons read against the
          // canvas grid. Canvas-node mini-docks (compact) also go chromeless: no
          // solid band, no divider — the tabs float directly on the panel body so
          // the active pill nests into the node's rounded corner. Docked side/bottom
          // stacks AND non-canvas center stacks keep the solid, in-flow chrome +
          // divider (so their panel content isn't occluded — see floatingCenterTabs).
          floatingCenterTabs
            ? `dock-tab-bar-floating absolute top-0 left-0 right-0 z-20 ${showTabPlaceholder ? 'drop-active' : ''}`
            : compact
              ? 'relative z-[2]'
              : 'relative border-b border-subtle'
        } ${compact ? 'min-h-[26px] px-0.5' : 'min-h-[32px] px-1.5'}`}
        style={{
          ...(!compact && !floatingCenterTabs
            ? { backgroundColor: 'var(--titlebar-bg)' }
            : null),
          ...(onTabBarMouseDown ? { cursor: 'grab' } : null),
        }}
        onContextMenu={onEmptyContextMenu}
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget) return
          onTabBarMouseDown?.(e)
        }}
      >
        <DockTabBar
          stack={stack}
          compact={compact}
          workspaceId={effectiveWorkspaceId}
          getPanel={resolvePanel}
          getPanelTitle={getPanelTitle}
          rootPath={rootPath}
          homePath={home?.root === rootPath ? home?.path : undefined}
          terminalFolders={terminalFolders}
          onClosePanel={onClosePanel}
          onTabClick={actions.handleTabClick}
          onTabMouseDown={(e, panelId) => {
            // In a canvas-node mini-dock (onTabBarMouseDown supplied by the
            // host) route tab mousedown through the SAME handler the empty
            // tab-bar uses, passing the panelId so the host can choose:
            // drag the whole node (single-tab) vs detach just this tab
            // (multi-tab).
            if (onTabBarMouseDown) {
              onTabBarMouseDown(e, panelId)
              return
            }
            handleTabMouseDown(e, panelId)
          }}
          onTabContextMenu={actions.handleTabContextMenu}
          renameId={actions.renameId}
          renameValue={actions.renameValue}
          renameError={actions.renameError}
          renameInputRef={actions.renameInputRef}
          setRenameValue={actions.setRenameValue}
          setRenameId={actions.setRenameId}
          commitRename={actions.commitRename}
          beginRename={actions.beginRename}
          showLockMark={showLockMark}
          springLoadTimer={springLoadTimer}
          mainDock={mainDock}
          setActiveTab={actions.setActiveTab}
          onEmptyMouseDown={(e) => onTabBarMouseDown?.(e)}
          onEmptyContextMenu={onEmptyContextMenu}
          showTabPlaceholder={showTabPlaceholder}
          selfTabDrag={selfTabDrag}
          onTabBarMouseDown={onTabBarMouseDown}
        />

        <TitleStripControls onTarget={setTitleControls} />
        <div data-title-window-buttons className="flex items-center shrink-0 self-center">
        {/* "+" tab — adds a new tab of the active panel's type into this stack. */}
        {activePanel && (
          <Tooltip label={t(newTabLabelKey(activePanel.type))} action={creationAction(activePanel.type)}>
            <button
              className={`flex shrink-0 items-center justify-center self-center rounded-[10px] text-muted hover:text-primary hover:bg-hover cursor-pointer ${compact ? 'mx-0.5 w-[22px] h-[22px]' : 'mx-1 w-6 h-6'}`}
              aria-label={t(newTabLabelKey(activePanel.type))}
              data-window-button
              onClick={() => actions.addTabOfType(activePanel.type)}
            >
              <Plus size={compact ? 12 : 13} />
            </button>
          </Tooltip>
        )}

        {activePanelId && canOpenAttachment && (
          <div className={compact ? 'px-0.5' : 'px-1'}>
            <Tooltip label={attachLabel} action="quickChat">
              <button type="button" data-window-button data-attach-chat data-testid="quick-chat-open" aria-label={attachLabel} aria-pressed={attachedOpen}
                disabled={attachmentBusy} onClick={() => { void openAttachment(activePanelId) }}
                className={`${FOCUS_RING} grid cursor-pointer place-items-center rounded-[10px] hover:bg-hover hover:text-primary disabled:opacity-50 ${attachedOpen ? 'text-primary' : 'text-muted'} ${compact ? 'size-[22px]' : 'size-6'}`}>
                <PANEL_ICONS.cateAgent size={compact ? 14 : 15} aria-hidden />
              </button>
            </Tooltip>
          </div>
        )}

        {/* Dock split button. Click splits; click-and-hold opens a type picker. */}
        {activePanelId && !localOnly && (
          <div className={`relative flex shrink-0 items-center self-center ${compact ? 'px-0.5' : 'px-1'}`}>
            <Tooltip label={t('canvas:docking.split.tooltip')}>
              <button
                ref={splitButtonRef}
                className={`flex items-center justify-center rounded-[10px] text-muted hover:text-primary hover:bg-hover cursor-pointer ${compact ? 'w-[22px] h-[22px]' : 'w-6 h-6'}`}
                aria-label={t('canvas:docking.split.tooltip')}
                data-window-button
                onClick={handleSplitClick}
                onMouseDown={handleSplitMouseDown}
                onMouseUp={cancelLongPress}
                onMouseLeave={cancelLongPress}
              >
                <Columns size={compact ? 12 : 14} />
              </button>
            </Tooltip>
            <DockTabContextMenu
              open={splitMenuOpen}
              position={splitMenuPos}
              items={visibleSplitItems}
              onPick={actions.splitWithType}
              onClose={() => setSplitMenuOpen(false)}
            />
          </div>
        )}

        {/* The active panel's own menu (an artifact's, an extension item's). */}
        {activePanelId && hasPanelMenu && (
          <div className={`flex shrink-0 items-center self-center ${compact ? 'px-0.5' : 'px-1'}`}>
            <Tooltip label={t('canvas:docking.moreActions')}>
              <button
                className={`flex items-center justify-center rounded-[10px] hover:text-primary hover:bg-hover cursor-pointer ${panelMenuOpen ? 'bg-hover text-primary' : 'text-muted'} ${compact ? 'w-[22px] h-[22px]' : 'w-6 h-6'}`}
                aria-label={t('canvas:docking.moreActions')}
                aria-pressed={panelMenuOpen || undefined}
                data-panel-more={activePanelId}
                data-window-button
                onMouseDown={(e) => e.stopPropagation()}
                onClick={async () => {
                  setPanelMenuOpen(true)
                  try { await showPanelMenu(activePanelId) } finally { setPanelMenuOpen(false) }
                }}
              >
                <DotsThree size={compact ? 12 : 14} weight="bold" />
              </button>
            </Tooltip>
          </div>
        )}

        {/* Host-injected trailing controls (e.g. canvas-node lock/maximize/close) */}
        {trailingControls && (
          <div
            className="flex shrink-0 items-center self-center pr-1 gap-0.5"
            onMouseDown={(e) => e.stopPropagation()}
          >
            {trailingControls}
          </div>
        )}
        </div>
      </div>
      )}

      {/* Panel content. Each panel gets its OWN stable keyed slot (keyed by panel
          id): switching between two tabs of the SAME component type
          (canvas↔canvas, terminal↔terminal) must remount the content, not reuse
          the instance with a swapped panelId — panels wire store subscriptions in
          mount-only effects, so a reused instance keeps driving the previous
          panel's store (visible canvas transformed by the hidden canvas's
          zoom/offset).

          Ordinary panels render only while active and unmount otherwise (freeing
          xterm/WebGL, Monaco, etc.). Webview-backed panels
          (keepsMountedWhenTabHidden: browser/extension) instead stay MOUNTED but
          hidden when inactive, so their live `<webview>` guest process survives a
          tab switch — unmounting and remounting would reload the page and lose all
          in-page state (#459). PDF viewers with detached thumbnails and their
          containing canvases also stay mounted to preserve the page window.
          Because each keep-alive panel keeps its stable
          keyed slot, toggling active only flips visibility rather than
          remounting. */}
      <div className="relative isolate flex min-h-0 flex-1 overflow-hidden">
      <div className="relative min-w-0 flex-1 overflow-hidden">
        {activePanelId ? (
          stack.panelIds.map((panelId) => {
            const isActive = panelId === activePanelId
            if (!isActive && !(keepMounted(panelId) && started(panelId))) return null
            return (
              <div
                key={panelId}
                className="absolute inset-0"
                // visibility:hidden (not display:none) keeps the hidden webview
                // laid out at full size so it's ready the instant its tab is
                // reselected; pointer-events:none stops the hidden layer from
                // intercepting clicks meant for the active panel.
                style={isActive ? undefined : { visibility: 'hidden', pointerEvents: 'none' }}
                aria-hidden={isActive ? undefined : true}
              >
                <PanelChromeProvider api={chromeApi} enabled={isActive}>
                  {renderPanel(panelId)}
                </PanelChromeProvider>
              </div>
            )
          })
        ) : (
          <div className="flex items-center justify-center h-full text-muted text-sm">
            {t('canvas:docking.noPanel')}
          </div>
        )}
        {/* Terminal worktree chip — overlaid on the panel's top-right rather than crammed
            into the tab strip (where it starved the title). Collapsed to its icon
            until hovered so it covers almost no content (#370). Self-hides for
            single-worktree workspaces, and stands
            down while the panel claims the corner for its own UI (see
            panelChrome) rather than sitting on top of it. */}

      </div>
      {attachedSourceId && attachedOpen && (localOnly || owner?.type==='canvas') && rootPath && stackRef.current &&
        <QuickChatLayer stack={stackRef.current} workspaceId={effectiveWorkspaceId} rootPath={rootPath}
          chats={chats} entries={entries} answerReveal={answerReveal} save={saveChats} close={id=>void closeAttachment(id)}/>}
      {attachedSourceId && attachedOpen && ((!localOnly && owner?.type!=='canvas') || !rootPath) && (
        <AttachedChatPane key={attachedSourceId} workspaceId={effectiveWorkspaceId} rootPath={rootPath} chatId={chatId} sourcePanelId={attachedSourceId}
          entries={[...entries].reverse()} onPick={pick} focusRequest={focusRequest} closing={attachmentBusy}
          onClose={() => { void closeAttachment(chatId ?? "") }} />
      )}
      </div>

    </div>
  )
}
