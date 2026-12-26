// =============================================================================
// CommandPalette — Unified searchable command launcher + workspace navigator.
// A single Cmd+K overlay listing all commands, workspaces, open panels, and
// workspace files. Files and panels are matched by NAME ONLY (no content search
// — that's the separate ripgrep-backed Search view). With no query typed, it
// lists all commands, workspaces, open panels, and recently-opened files.
// =============================================================================

import { platformKeyLabel } from '../../shared/shortcutPlatform'
import { arrange } from '../canvas/sectionCommands'
import { getActiveCanvasOps } from '../stores/appStore'
import { useSelectedWorkspaceHasCanvas } from '../lib/workspace/canvasAccess'
import { detectShortcutPlatform } from '../../shared/types'
import { peekCanvasStoreForPanel } from '../stores/canvasStore'
import { activeDockPanelId } from '../../shared/collectPanelIds'
import { getNodeDockLayout } from '../lib/workspace/canvasAccess'
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  Microphone, ChatCircleDots, Crosshair, Copy, Flag, TextAa, ArrowsOutCardinal, Trash, ListBullets,
  ChatCircle,
  Pulse,
  Terminal,
  Globe,
  FileText,
  SquaresFour,
  Sidebar,
  FolderOpen,
  Stack,
  MagnifyingGlass,
  ArrowsOutSimple,
  Square,
  FloppyDisk,
  ArrowsClockwise,
  GraduationCap,
  PuzzlePiece,
  X,
  Selection,
  ArrowUUpLeft,
  ArrowUUpRight,
  CaretLeft,
  CaretRight,
  CaretDoubleLeft,
  CaretDoubleRight,
  ArrowSquareOut,
  TreeStructure,
  Kanban,
  Keyboard,
  Gear,
} from '@phosphor-icons/react'
import { useT } from '../i18n'
import { browserPanelUrl, type PanelType, type MenuActionId, type ShortcutAction } from '../../shared/types'
import { isNavigablePanelType } from '../../shared/panels'
import { shortcutKeysLabel, shortcutLabel } from '../../shared/i18n/labels'
import { useResolvedShortcuts } from '../stores/shortcutStore'
import { searchWorkspaceFor } from '../workspaceSearch/entryPoint'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { PaletteDialogShell } from './Modal'
import { useUIStore } from '../stores/uiStore'
import { placementForActivePanel, useAppStore } from '../stores/appStore'
import { ensureExtensionsStarted, useWorkspaceExtensions, type WorkspaceExtensions } from '../stores/extensionsStore'
import { ExtensionIcon } from '../extensions/extensionIcon'
import { extensionPaletteCommands, menuExtensionsIn, runExtensionCommand } from '../extensions/extensionCreateMenu'
import { useArtifacts } from '../artifacts/artifactList'
import { useOtherWindowPanels } from '../stores/windowPanelStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useOptionalCanvasStoreApi } from '../stores/CanvasStoreContext'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { runAction } from '../lib/runAction'
import { refuseWhileWatching } from '../lib/workspace/workspaceControl'
import { matchCommands, recentCommands, relatedCommands, rememberCommand } from './paletteMatch'
import { useActivePanelStore } from '../lib/activePanel'
import { useFlagStore } from '../context/flag/flagStore'
import { zoomToLastCanvasPointer } from '../lib/canvas/zoomToPointer'
import { searchSettings } from '../settings/registry'
import { useHasRepo } from '../nav/useHasRepo'
import { sectionKey, resolveSectionForScreen } from '../settings/settingsSections'
import type { SettingEntry } from '../settings/registry/types'
import { useExternalTools } from '../settings/useExternalTools'
import { storedShortcut } from '../../shared/types'
import { FIXED_MENU_KEYS, passesWhileWatching, WATCHING_PALETTE_ROWS } from '../../shared/watchingShortcuts'
import { useWorkspacePanelTree } from '../lib/workspace/useWorkspacePanelTree'
import { revealPanel } from '../lib/workspace/panelReveal'
import { findFilePanel } from '../lib/fs/filePanelLookup'
import { NAV_SECTIONS } from '../../shared/navSidebar'
import { useNavStore } from '../nav/navStore'
import { resetNavLayout, setNavSectionShown, showWorkspaceList } from '../nav/navActions'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { isPresentationFile, openPresentationFile } from '../lib/fs/presentationFiles'
import { getRecentFiles } from '../lib/fs/recentFiles'
import { pathDisplayName, relativeDisplayPath } from '../lib/fs/displayPath'

// -----------------------------------------------------------------------------
// Command definitions
// -----------------------------------------------------------------------------

interface CommandItem {
  id: string
  title: string
  secondary?: string
  /** The command's keys, e.g. `⇧⌘F`. */
  keys?: string
  aliases?: string
  icon: React.ReactNode
  action: () => void
}

// Local icon aliases — small wrappers so JSX call sites stay unchanged.
const ICON_SIZE = 16
const TerminalIcon = () => <Terminal size={ICON_SIZE} />
const GlobeIcon = () => <Globe size={ICON_SIZE} />
const FileTextIcon = () => <FileText size={ICON_SIZE} />
const LayoutIcon = () => <SquaresFour size={ICON_SIZE} />
const SidebarIcon = () => <Sidebar size={ICON_SIZE} />
const FolderOpenIcon = () => <FolderOpen size={ICON_SIZE} />
const SearchIcon = () => <MagnifyingGlass size={ICON_SIZE} />
const LayersIcon = () => <Stack size={ICON_SIZE} />
const ZoomResetIcon = () => <MagnifyingGlass size={ICON_SIZE} />
const ZoomToFitIcon = () => <ArrowsOutSimple size={ICON_SIZE} />
const ZoomSelectionIcon = () => <Selection size={ICON_SIZE} />
const SaveIcon = () => <FloppyDisk size={ICON_SIZE} />
const ReloadIcon = () => <ArrowsClockwise size={ICON_SIZE} />
const TutorialIcon = () => <GraduationCap size={ICON_SIZE} />
const SkillsIcon = () => <PuzzlePiece size={ICON_SIZE} />
const AgentIcon = () => <ChatCircle size={ICON_SIZE} />
const CloseIcon = () => <X size={ICON_SIZE} />
const UndoIcon = () => <ArrowUUpLeft size={ICON_SIZE} />
const RedoIcon = () => <ArrowUUpRight size={ICON_SIZE} />
const PreviousWorkspaceIcon = () => <CaretLeft size={ICON_SIZE} />
const NextWorkspaceIcon = () => <CaretRight size={ICON_SIZE} />
// Phase 13 (REQ-005.5, Build Spec C-10): the three new entries' icons.
const RelatedIcon = () => <Pulse size={ICON_SIZE} />
const ReleaseIcon = () => <ArrowSquareOut size={ICON_SIZE} />
const NextTabIcon = () => <CaretDoubleRight size={ICON_SIZE} />
const PreviousTabIcon = () => <CaretDoubleLeft size={ICON_SIZE} />

/** The command workspace search runs under; its keys label the search row. */
const SEARCH_ACTION: ShortcutAction = 'toggleSearch'

// -----------------------------------------------------------------------------
// Result types
// -----------------------------------------------------------------------------

interface FileResult {
  path: string
  name: string
  relativePath: string
}

interface PanelResult {
  panelId: string
  title: string
  type: PanelType
  secondary: string
  /** Set when the panel lives in another window — activating it focuses that
   *  window instead of revealing locally. */
  inOtherWindow?: boolean
}

interface WorkspaceResult {
  id: string
  name: string
  rootPath?: string
  color: string
  isCurrent: boolean
}

// A single navigable entry in the flat list, used for keyboard selection.
type FlatItem =
  | { kind: 'command'; command: CommandItem }
  | { kind: 'setting'; setting: SettingEntry }
  | { kind: 'workspace'; workspace: WorkspaceResult }
  | { kind: 'panel'; panel: PanelResult }
  | { kind: 'file'; file: FileResult }
  | { kind: 'search'; query: string }

/** Whether a palette row changes nothing in the workspace (REQ-014 AC3): a command by
 *  its declared rule, any other row by its kind (shared/watchingShortcuts.ts: going
 *  to a panel moves the ring only; opening a file doesn't pass). */
function paletteItemPasses(item: FlatItem): boolean {
  if (item.kind === 'setting') return true
  if (item.kind === 'command') return passesWhileWatching(item.command.id)
  return WATCHING_PALETTE_ROWS[item.kind] === 'passes'
}

// -----------------------------------------------------------------------------
// Component
// -----------------------------------------------------------------------------

export const CommandPalette: React.FC = () => {
  const t = useT()
  const showCommandPalette = useUIStore((s) => s.showCommandPalette)
  const setShowCommandPalette = useUIStore((s) => s.setShowCommandPalette)
  const selectedWorkspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const workspaces = useAppStore((s) => s.workspaces)
  const selectedWorkspace = workspaces.find(w => w.id === selectedWorkspaceId)
  const workspaceName = selectedWorkspace?.name
  const canvasApi = useOptionalCanvasStoreApi()
  // Detached windows have no sidebar, so sidebar toggles are hidden there.
  const isMainWindow = useContext(WindowTypeContext) === 'main'

  const [searchText, setSearchText] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [fileResults, setFileResults] = useState<FileResult[]>([])
  const [searching, setSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const selectedRowRef = useRef<HTMLDivElement>(null)

  const close = useCallback(() => {
    setShowCommandPalette(false)
    setSearchText('')
    setSelectedIndex(0)
    setFileResults([])
  }, [setShowCommandPalette])

  // Dispatch a menu/shortcut action through the SAME code path as the keyboard
  // shortcut and native menu (lib/runAction) — so panel creation here is
  // context-aware (drops onto the focused canvas or tabs into the focused dock
  // stack) exactly like ⌘T / ⌘⇧B do, instead of the old dock-center default.
  // `source:'palette'` lets switcher actions (Switch to Next/Previous Panel)
  // commit as a quick tap instead of waiting for a modifier release (REQ-020.4).
  const run = useCallback(
    (action: MenuActionId) => () => { void runAction(action, canvasApi ?? undefined, { source: 'palette' }) },
    [canvasApi],
  )
  const shortcutTitle = useCallback((action: ShortcutAction) => shortcutLabel(action), [])
  // Each command shows its keys, as bound now (custom bindings included).
  const shortcuts = useResolvedShortcuts()
  const keysOf = useCallback((action: ShortcutAction): string | undefined => {
    const shortcut = shortcuts[action]
    return shortcut?.key ? shortcutKeysLabel(shortcut) : undefined
  }, [shortcuts])

  const navHidden = useNavStore(state => state.nav.hidden)
  // The Artifacts section exists only once the workspace has an artifact (Artifacts REQ-025.1).
  const hasArtifacts = useArtifacts(selectedWorkspace?.rootPath ? selectedWorkspaceId : '').artifacts.length > 0
  // Every ready extension's New, Open… and Open, found by its name (REQ-051.4).
  // The workspace in front's extensions: a joined one's are its server's (REQ-030 AC12).
  const { kind: extensionsKind, list: extensionsList } = useWorkspaceExtensions()
  const isOffHostWorkspace = useAppStore((s) => {
    const rootPath = s.workspaces.find((w) => w.id === s.selectedWorkspaceId)?.rootPath
    return !!rootPath && !isLocalLocator(rootPath)
  })
  useEffect(() => { ensureExtensionsStarted() }, [])
  const extensionCommands: CommandItem[] = useMemo(
    () => extensionPaletteCommands(menuExtensionsIn({ kind: extensionsKind, list: extensionsList } as WorkspaceExtensions, isOffHostWorkspace)).map((command) => ({
      id: command.id,
      title: command.title,
      icon: <ExtensionIcon name={command.extension.icon} size={ICON_SIZE} />,
      // What it makes or opens lands where a new panel would: the active canvas, or beside the active tab.
      action: () => { void runExtensionCommand(command.id, selectedWorkspaceId, { placement: placementForActivePanel() }) },
    })),
    [extensionsKind, extensionsList, isOffHostWorkspace, selectedWorkspaceId],
  )
  const hasCanvas = useSelectedWorkspaceHasCanvas()
  const activeId = useActivePanelStore(state => state.activePanelId)
  const front = activeId ? selectedWorkspace?.panels[activeId] : undefined
  const browser = front?.type === 'browser'
  const canvas = front?.type === 'canvas' && activeId ? peekCanvasStoreForPanel(activeId) : undefined
  const selectedId = React.useSyncExternalStore(canvas?.subscribe ?? noSubscription, () => {
    const selection = canvas?.getState().selection
    if (activeId && selection?.length === 1) return activeDockPanelId(getNodeDockLayout(activeId, selection[0]))
  })
  const target = selectedId ? selectedWorkspace?.panels[selectedId] : front
  const documentOpen = target?.type === 'editor' && !target.diffMode
  const markdown = documentOpen && /\.mdx?$/i.test(target.filePath ?? '')
  const localCapture = useSettingsStore(state => state.optimizationCapture?.enabled)
  const serverCapture = useFlagStore(state => state.server?.settings.enabled)
  const platform = detectShortcutPlatform()
  // Build command items
  const allCommands: CommandItem[] = useMemo(
    () => [
      { id: 'newTerminal', title: shortcutTitle('newTerminal'), icon: <TerminalIcon />, action: run('newTerminal') },
      { id: 'newBrowser', title: shortcutTitle('newBrowser'), icon: <GlobeIcon />, action: run('newBrowser') },
      { id: 'newEditor', title: shortcutTitle('newEditor'), icon: <FileTextIcon />, action: run('newEditor') },
      { id: 'newAgent', title: shortcutTitle('newAgent'), icon: <AgentIcon />, action: run('newAgent') },
      { id: 'newCanvas', title: shortcutTitle('newCanvas'), icon: <LayoutIcon />, action: run('newCanvas') },
      { id: 'newMap', title: t('common:commandPalette.newMap'), icon: <TreeStructure size={ICON_SIZE} />, action: run('newMap') },
      { id: 'openMap', title: t('common:commandPalette.openMap'), icon: <TreeStructure size={ICON_SIZE} />, action: run('openMap') },
      { id: 'newBoard', title: t('common:commandPalette.newBoard'), icon: <Kanban size={ICON_SIZE} />, action: run('newBoard') },
      { id: 'openBoard', title: t('common:commandPalette.openBoard'), icon: <Kanban size={ICON_SIZE} />, action: run('openBoard') },
      ...extensionCommands,
      { id: 'buildExtension', title: t('common:commandPalette.buildExtension'), icon: <PuzzlePiece size={ICON_SIZE} />, action: run('buildExtension') },
      { id: 'newWorkspace', title: shortcutTitle('newWorkspace'), icon: <FolderOpenIcon />, action: run('newWorkspace') },
      { id: 'closeWorkspace', title: shortcutTitle('closeWorkspace'), icon: <X size={ICON_SIZE} />, action: run('closeWorkspace') },
      { id: 'newWorkspaceWindow', title: shortcutTitle('newWorkspaceWindow'), icon: <FolderOpenIcon />, action: run('newWorkspaceWindow') },
      { id: 'openWorkspace', title: shortcutTitle('openWorkspace'), icon: <FolderOpenIcon />, action: run('openWorkspace') },
      { id: 'closePanel', title: shortcutTitle('closePanel'), icon: <CloseIcon />, action: run('closePanel') },
      { id: 'saveFile', title: shortcutTitle('saveFile'), icon: <SaveIcon />, action: run('saveFile') },
      // Sidebar toggles only exist in the main window; hidden in detached windows.
      ...(isMainWindow
        ? [
            { id: 'toggleSidebar', title: shortcutTitle('toggleSidebar'), icon: <SidebarIcon />, action: run('toggleSidebar') },
            { id: 'toggleFileExplorer', title: shortcutTitle('toggleFileExplorer'), icon: <FolderOpenIcon />, action: run('toggleFileExplorer') },
            { id: 'toggleSearch', title: shortcutTitle('toggleSearch'), aliases: t('common:commandPalette.searchAliases'), icon: <SearchIcon />, action: run('toggleSearch') },
            ...NAV_SECTIONS.filter(section => section !== 'files' && (section !== 'artifacts' || hasArtifacts)).map(section => {
              const shown = !navHidden.includes(section)
              const name = t(`workspace:sidebar.nav.sections.${section}`)
              return {
                id: `nav-section-${section}`,
                title: shown ? t('common:commandPalette.hideSection', { section: name }) : t('common:commandPalette.showSection', { section: name }),
                icon: <SidebarIcon />,
                action: () => setNavSectionShown(section, !shown),
              }
            }),
            { id: 'nav-reset-layout', title: t('common:commandPalette.resetSidebarLayout'), icon: <SidebarIcon />, action: resetNavLayout },
            { id: 'nav-switch-workspace', title: t('common:commandPalette.switchWorkspace'), icon: <SidebarIcon />, action: showWorkspaceList },
          ]
        : []),
      // Canvas-only commands are listed only when the workspace has a canvas: with tabs only they could do nothing.
      ...(hasCanvas
        ? [
            // Phase 13 (REQ-005): the six zoom entries are consecutive, in this order.
            { id: 'zoomIn', title: shortcutTitle('zoomIn'), icon: <ZoomToFitIcon />, action: run('zoomIn') },
            { id: 'zoomOut', title: shortcutTitle('zoomOut'), icon: <ZoomToFitIcon />, action: run('zoomOut') },
            { id: 'zoomReset', title: shortcutTitle('zoomReset'), icon: <ZoomResetIcon />, action: run('zoomReset') },
            { id: 'zoomToFit', title: shortcutTitle('zoomToFit'), icon: <ZoomToFitIcon />, action: run('zoomToFit') },
            { id: 'zoomToSelection', title: shortcutTitle('zoomToSelection'), icon: <ZoomSelectionIcon />, action: run('zoomToSelection') },
            { id: 'zoomToPointer', title: shortcutTitle('zoomToPointer'), icon: <ZoomToFitIcon />, action: zoomToLastCanvasPointer },
            { id: 'fitToContents', title: shortcutTitle('fitToContents'), icon: <ArrowsOutCardinal size={ICON_SIZE} />, action: run('fitToContents') },
            { id: 'deleteNode', title: shortcutTitle('deleteNode'), icon: <Trash size={ICON_SIZE} />, action: run('deleteNode') },
            {id:'tidyUp',title:shortcutTitle('tidyUp'),icon:<LayersIcon />,action:run('tidyUp')},
            {id:'fitSection',title:shortcutTitle('fitSection'),icon:<LayersIcon />,action:run('fitSection')},
            ...(['compact','distribute'] as const).map(mode=>({id:mode,title:t(`canvas:section.${mode}`),icon:<LayersIcon />,action:()=>{const api=getActiveCanvasOps()?.storeApi;if(api)arrange(api,mode)}})),
            { id: 'autoLayout', title: shortcutTitle('autoLayout'), icon: <LayersIcon />, action: run('autoLayout') },
            { id: 'smartOrganize', title: t('canvas:contextMenu.smartOrganize'), icon: <LayersIcon />, action: () => {const api=getActiveCanvasOps()?.storeApi;if(api)arrange(api,'related')} },
            { id: 'toggleMinimap', title: shortcutTitle('toggleMinimap'), icon: <LayoutIcon />, action: run('toggleMinimap') },
          ]
        : []),
      { id: 'focusNext', title: shortcutTitle('focusNext'), icon: <NextWorkspaceIcon />, action: run('focusNext') },
      { id: 'focusPrevious', title: shortcutTitle('focusPrevious'), icon: <PreviousWorkspaceIcon />, action: run('focusPrevious') },
      ...(hasCanvas ? [{ id: 'showRelated', title: shortcutTitle('showRelated'), icon: <RelatedIcon />, action: run('showRelated') }] : []),
      ...(hasCanvas ? [{ id: 'releaseToCanvas', title: shortcutTitle('releaseToCanvas'), icon: <ReleaseIcon />, action: run('releaseToCanvas') }] : []),
      { id: 'nextTab', title: shortcutTitle('nextTab'), icon: <NextTabIcon />, action: run('nextTab') },
      { id: 'previousTab', title: shortcutTitle('previousTab'), icon: <PreviousTabIcon />, action: run('previousTab') },
      ...(hasCanvas ? [{ id: 'toggleTool', title: shortcutTitle('toggleTool'), icon: <Selection size={ICON_SIZE} />, action: run('toggleTool') }] : []),
      { id: 'undo', title: shortcutTitle('undo'), icon: <UndoIcon />, action: run('undo') },
      { id: 'redo', title: shortcutTitle('redo'), icon: <RedoIcon />, action: run('redo') },
      ...(['voiceNew', 'voiceContinue', 'dictate'] as const).map(id => ({
        id, title: shortcutTitle(id), icon: <Microphone size={ICON_SIZE} />, action: run(id),
      })),
      { id: 'quickChat', title: shortcutTitle('quickChat'), icon: <ChatCircleDots size={ICON_SIZE} />, action: run('quickChat') },
      { id: 'contextReadout', title: shortcutTitle('contextReadout'), icon: <Crosshair size={ICON_SIZE} />, action: run('contextReadout') },
      { id: 'contextCopy', title: shortcutTitle('contextCopy'), icon: <Copy size={ICON_SIZE} />, action: run('contextCopy') },
      ...(localCapture || serverCapture ? [{ id: 'contextFlag', title: shortcutTitle('contextFlag'), icon: <Flag size={ICON_SIZE} />, action: run('contextFlag') }] : []),
      { id: 'switchWorkspaceWindow', title: shortcutTitle('switchWorkspaceWindow'), icon: <CaretRight size={ICON_SIZE} />, action: run('switchWorkspaceWindow') },
      ...(['interfaceBigger','interfaceSmaller','interfaceReset'] as const).map(id => ({
        id, title: shortcutTitle(id), icon: <TextAa size={ICON_SIZE} />, action: run(id),
      })),
      ...(markdown ? [{ id: 'markdownPreview', title: shortcutTitle('markdownPreview'), icon: <FileText size={ICON_SIZE} />, action: run('markdownPreview') }] : []),
      ...(documentOpen ? [{ id: 'toggleOutline', title: shortcutTitle('toggleOutline'), icon: <ListBullets size={ICON_SIZE} />, action: run('toggleOutline') }] : []),
      {
        id: 'closeWindow', title: t('main:menu.file.closeWindow'), icon: <X size={ICON_SIZE} />,
        keys: platformKeyLabel(FIXED_MENU_KEYS.closeWindow.shortcut, platform), action: () => { void window.electronAPI.windowClose() },
      },
      {
        id: 'reloadWindow', title: t('main:menu.view.forceReload'), icon: <ArrowsClockwise size={ICON_SIZE} />,
        keys: platformKeyLabel(FIXED_MENU_KEYS.reloadWindow.shortcut, platform),
        action: () => { void (browser ? window.electronAPI.browserShortcut('reloadHard') : window.electronAPI.windowForceReload()) },
      },
      ...(browser ? ([
        ['reload','r',t('main:menu.browser.reload'),ArrowsClockwise],
        ['back','[',t('main:menu.browser.back'),CaretLeft],
        ['forward',']',t('main:menu.browser.forward'),CaretRight],
        ['focusUrl','l',t('main:menu.browser.focusAddressBar'),Globe],
      ] as const).map(([id, key, title, Icon]) => ({
        id, title, icon: <Icon size={ICON_SIZE} />, keys: platformKeyLabel(storedShortcut(key, { command: true }), platform),
        action: () => { void window.electronAPI.browserShortcut(id) },
      })) : []),
      { id: 'manageLayouts', title: t('common:commandPalette.savedLayouts'), icon: <SaveIcon />, action: run('manageLayouts') },
      { id: 'shortcutHelp', title: shortcutTitle('shortcutHelp'), aliases: t('common:commandPalette.shortcutHelpAliases'), icon: <Keyboard size={ICON_SIZE} />, action: run('shortcutHelp') },
      {
        id: 'settings',
        keys: platformKeyLabel(
          { key: ',', command: true, control: false, option: false, shift: false },
          detectShortcutPlatform(),
        ),
        title: t('common:commandPalette.settings'),
        icon: <Gear size={ICON_SIZE} />,
        action: () => useUIStore.getState().openSettings(),
      },
      ...(selectedWorkspaceId ? [{
        id: 'workspaceConfiguration',
        aliases: t('common:commandPalette.settings'),
        secondary: workspaceName,
        title: t('common:commandPalette.workspaceConfiguration'),
        icon: <Gear size={ICON_SIZE} />,
        action: () => useUIStore.getState().openSettings({ screen: 'workspace', workspaceId: selectedWorkspaceId }),
      }] : []),
      {
        id: 'skills',
        title: t('common:commandPalette.skills'),
        icon: <SkillsIcon />,
        action: () => useUIStore.getState().setShowSkillsDialog(true),
      },
      {
        id: 'showTutorial',
        title: t('common:commandPalette.showTutorial'),
        icon: <TutorialIcon />,
        // Replays the first-run guided tour by clearing the completed flag.
        action: () => {
          useSettingsStore.getState().setSetting('onboardingCompleted', false)
          try { window.electronAPI?.trackFeatureUsed?.('onboarding_replayed') } catch { /* noop */ }
        },
      },
      { id: 'previousCanvas', title: shortcutTitle('previousCanvas'), icon: <PreviousWorkspaceIcon />, action: run('previousCanvas') },
      { id: 'nextCanvas', title: shortcutTitle('nextCanvas'), icon: <NextWorkspaceIcon />, action: run('nextCanvas') },
      { id: 'reloadWorkspace', title: t('common:commandPalette.reloadWorkspace'), icon: <ReloadIcon />, action: run('reloadWorkspace') },
    ],
    [run, shortcutTitle, isMainWindow, selectedWorkspaceId, t, navHidden, hasArtifacts, workspaceName, extensionCommands, hasCanvas, browser, documentOpen, markdown, localCapture, serverCapture, platform],
  )
  // Commands with a shortcut show its keys.
  const commandsWithKeys = useMemo<CommandItem[]>(() => allCommands.map((command) => {
    const keys = command.id in shortcuts ? keysOf(command.id as ShortcutAction) : command.keys
    const aliases = t(`common:commandAliases.${command.id}`, { defaultValue: '' })
    return { ...command, keys, aliases: [command.aliases, aliases].filter(Boolean).join(' ') }
  }), [allCommands, keysOf, shortcuts, t])

  // Open panels in the current workspace.
  // Panels come from the SAME source as the sidebar workspace overview
  // (useWorkspacePanelTree): ws.panels joined against every canvas store + the
  // dock store. So a panel docked or on a secondary canvas still appears, ghosts
  // (placed nowhere) and panels detached into other windows don't, and the order
  // mirrors the overview's tree.
  const { panels, orderedPanels } = useWorkspacePanelTree(selectedWorkspaceId)

  // Panels that live in OTHER windows for this workspace (bidirectional: the main
  // window sees detached panels, and a detached window sees the main window's).
  const otherWindowPanels = useOtherWindowPanels(selectedWorkspaceId, Object.keys(panels))

  const rootPath = useAppStore((s) => s.workspaces.find((w) => w.id === s.selectedWorkspaceId)?.rootPath)

  const query = searchText.trim().toLowerCase()

  // Commands matched by title (empty query → all).
  const filteredCommands = useMemo(() =>
    matchCommands(commandsWithKeys, query, showCommandPalette ? recentCommands() : []),
  [commandsWithKeys, query, showCommandPalette])
  const related = query ? relatedCommands(commandsWithKeys, filteredCommands) : []
  const { tools } = useExternalTools(false)
  const candidates = useMemo(() => {
    if (!showCommandPalette || !query) return []
    const matches = searchSettings(query, t, platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : 'linux', tools.map(tool => tool.name))
      .filter(entry => entry.kind === 'row' && entry.section !== 'keyboard-shortcuts' && (entry.screen === 'global' ||
        (selectedWorkspace && (!entry.needsFolder || rootPath) && (!entry.localOnly || !selectedWorkspace.connection))))
    // The board specifies these two result sets. Other searches use the
    // Settings registry's full descriptions and keywords in registry order.
    const order = query === t('common:commandPalette.textSizeQuery').toLocaleLowerCase()
      ? ['text-size-on-the-canvas','text-size-in-tabs','markdown-preview-text-size','interface-size']
      : query === t('common:commandPalette.zoomQuery').toLocaleLowerCase() ? ['zoom-speed'] : []
    if (!order.length) return matches
    return order.flatMap(anchor => matches.filter(entry => entry.anchor === anchor))
  }, [showCommandPalette, query, t, platform, selectedWorkspace, rootPath, tools])
  // Avoid watching a folder for every keystroke unless a visible result requires git.
  const checkRepo = candidates.slice(0, 8).some(entry => entry.gitOnly)
  const hasRepo = useHasRepo(selectedWorkspaceId ?? '', checkRepo ? rootPath ?? '' : '')
  const settings = candidates.filter(entry => !entry.gitOnly || hasRepo).slice(0, 8)

  const searchItem = useMemo<FlatItem[]>(() => (query && selectedWorkspaceId ? [{ kind: 'search', query: searchText.trim() }] : []), [query, searchText, selectedWorkspaceId])

  const filteredWorkspaces = useMemo<WorkspaceResult[]>(() => (
    workspaces
      .filter((workspace) => (
        !query ||
        workspace.name.toLowerCase().includes(query) ||
        workspace.rootPath?.toLowerCase().includes(query)
      ))
      .map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        rootPath: workspace.rootPath,
        color: workspace.color,
        isCurrent: workspace.id === selectedWorkspaceId,
      }))
  ), [workspaces, selectedWorkspaceId, query])

  // Navigable panels in overview order, matched by title. Local panels first,
  // then panels living in other windows (labelled "Other window").
  const filteredPanels = useMemo<PanelResult[]>(() => {
    const results: PanelResult[] = []
    for (const panel of orderedPanels) {
      if (!isNavigablePanelType(panel.type)) continue
      const title = panel.title ?? panel.type
      if (query && !title.toLowerCase().includes(query)) continue
      results.push({
        panelId: panel.id,
        title,
        type: panel.type,
        secondary: panel.filePath ?? browserPanelUrl(panel) ?? panel.type,
      })
    }
    for (const panel of otherWindowPanels) {
      if (!isNavigablePanelType(panel.type)) continue
      if (query && !panel.title.toLowerCase().includes(query)) continue
      results.push({
        panelId: panel.panelId,
        title: panel.title,
        type: panel.type,
        secondary: t('common:commandPalette.otherWindow'),
        inOtherWindow: true,
      })
    }
    return results
  }, [orderedPanels, otherWindowPanels, query, t])

  // With a query, search workspace files by name (debounced). With an empty box,
  // skip the filesystem walk and show recently-opened files instead.
  useEffect(() => {
    if (!showCommandPalette || !query) { setFileResults([]); return }
    const ws = useAppStore.getState().workspaces.find(
      (w) => w.id === useAppStore.getState().selectedWorkspaceId,
    )
    if (!ws?.rootPath) { setFileResults([]); return }

    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const hits = await window.electronAPI.fsSearch(ws.rootPath!, searchText, { maxResults: 50 }, ws.id)
        setFileResults(
          hits
            .filter((h) => !h.isDirectory)
            .map((h) => ({ path: h.path, name: h.name, relativePath: h.relativePath })),
        )
      } catch {
        setFileResults([])
      }
      setSearching(false)
    }, 200)

    return () => { clearTimeout(timer); setSearching(false) }
  }, [searchText, query, showCommandPalette])

  // Recently-opened files, shown when the search box is empty. Skip files that
  // are already open (they appear under Panels), and resolve a display name/path.
  const recentFileResults = useMemo<FileResult[]>(() => {
    if (query) return []
    const openPaths = new Set(Object.values(panels).map((p) => p.filePath).filter(Boolean) as string[])
    return getRecentFiles(selectedWorkspaceId)
      .filter((p) => !openPaths.has(p))
      .map((p) => ({
        path: p,
        name: pathDisplayName(p) || p,
        relativePath: relativeDisplayPath(p, rootPath ?? ''),
      }))
  }, [query, panels, selectedWorkspaceId, rootPath])

  const displayedFiles = query ? fileResults : recentFileResults

  // Flat list of every navigable item, in render order. Drives keyboard nav.
  const flatItems = useMemo<FlatItem[]>(() => [
    ...filteredCommands.map((command) => ({ kind: 'command', command }) as FlatItem),
    ...related.map(command => ({ kind: 'command', command }) as FlatItem),
    ...settings.map(setting => ({ kind: 'setting', setting }) as FlatItem),
    ...filteredWorkspaces.map((workspace) => ({ kind: 'workspace', workspace }) as FlatItem),
    ...filteredPanels.map((panel) => ({ kind: 'panel', panel }) as FlatItem),
    ...displayedFiles.map((file) => ({ kind: 'file', file }) as FlatItem),
    ...searchItem,
  ], [filteredCommands, related, settings, searchItem, filteredWorkspaces, filteredPanels, displayedFiles])

  const totalItems = flatItems.length

  // Clamp selection when the list changes.
  useEffect(() => {
    setSelectedIndex((prev) => (prev >= totalItems ? Math.max(0, totalItems - 1) : prev))
  }, [totalItems])

  // Keep the selected row in view as arrow-nav moves through items that have
  // scrolled out of the (max-height, overflow-y-auto) results list.
  useEffect(() => {
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  // Focus input when shown.
  useEffect(() => {
    if (showCommandPalette) {
      setSearchText('')
      setSelectedIndex(0)
      setFileResults([])
      requestAnimationFrame(() => { inputRef.current?.focus() })
    }
  }, [showCommandPalette])

  // Navigate to a panel the same way the sidebar overview does — revealPanel
  // resolves the panel's real location (dock zone or any canvas) and brings it
  // forward, so docked / secondary-canvas panels are reached correctly.
  const focusPanelById = useCallback(
    (panelId: string) => { void revealPanel(selectedWorkspaceId, panelId, { retry: true }) },
    [selectedWorkspaceId],
  )

  const openFile = useCallback(
    (file: FileResult) => {
      const appStore = useAppStore.getState()
      const wsId = appStore.selectedWorkspaceId
      // PPTX Presentations REQ-013: a deck opens in the default app.
      if (isPresentationFile(file.path)) { void openPresentationFile(file.path, wsId); return }
      const panelId = findFilePanel(wsId, file.path)
      if (panelId) void revealPanel(wsId, panelId, { retry: true })
      else openFileAsPanel(wsId, file.path)
    },
    [],
  )

  const activate = useCallback(
    (item: FlatItem) => {
      close()
      // Always-On Server Fixes REQ-014 AC3: on a watching screen a command follows its
      // shortcut's rule. A refused one closes the palette, runs nothing and flashes the strip.
      if (!paletteItemPasses(item) && refuseWhileWatching(useAppStore.getState().selectedWorkspaceId)) return
      if (item.kind === 'command') {
        rememberCommand(item.command.id)
        item.command.action()
      } else if (item.kind === 'setting') {
        const { screen, section, anchor } = item.setting
        const ui = useUIStore.getState()
        if (screen === 'global') ui.openSettings({ screen, section: resolveSectionForScreen(screen, section), anchor })
        else if (selectedWorkspaceId) ui.openSettings({ screen, workspaceId: selectedWorkspaceId, section: resolveSectionForScreen(screen, section), anchor })
      } else if (item.kind === 'workspace') {
        void useAppStore.getState().selectWorkspace(item.workspace.id)
      } else if (item.kind === 'search') {
        searchWorkspaceFor(item.query)
      } else if (item.kind === 'panel') {
        // A panel in another window: ask main to focus that window and reveal it.
        if (item.panel.inOtherWindow) void window.electronAPI.focusWindowPanel(item.panel.panelId)
        else focusPanelById(item.panel.panelId)
      } else {
        openFile(item.file)
      }
    },
    [close, focusPanelById, openFile, selectedWorkspaceId],
  )

  // Arrow/Enter/Escape are handled on the search input's own onKeyDown (see the
  // <input> below). The input is the element that actually holds focus while the
  // palette is open, so binding there is reliable — a document-level listener
  // would only fire if focus happened to stay on the host document, which it
  // doesn't when the palette opens over a focused terminal/canvas surface.

  if (!showCommandPalette) return null

  // Section boundaries within the flat list.
  const relatedStart = filteredCommands.length
  const settingsStart = relatedStart + related.length
  const workspaceStart = settingsStart + settings.length
  const panelStart = workspaceStart + filteredWorkspaces.length
  const fileStart = panelStart + filteredPanels.length
  const searchIndex = fileStart + displayedFiles.length
  const searchKeys = keysOf(SEARCH_ACTION)
  const listed = totalItems - searchItem.length
  const filesLabel = query ? t('common:commandPalette.files') : t('common:commandPalette.recentFiles')

  return (
    <PaletteDialogShell
      onClose={close}
      cardClassName="w-[600px] max-w-[600px] max-h-[520px] mt-[120px] overflow-hidden flex flex-col self-start"
      cardProps={{ 'data-onboarding': 'command-palette' }}
    >
        {/* Search input */}
        <div className="p-2 shrink-0">
          <div className="flex items-center gap-2 px-2.5 h-8 rounded-md bg-surface-0/60 border border-strong focus-within:border-[rgba(255,255,255,0.18)] transition-colors">
            <MagnifyingGlass size={15} className="text-muted shrink-0" />
            <input
              data-testid="palette-input"
              ref={inputRef}
              autoFocus
              type="text"
              value={searchText}
              onChange={(e) => { setSearchText(e.target.value); setSelectedIndex(0) }}
              onKeyDown={(e) => {
                switch (e.key) {
                  case 'ArrowDown':
                    e.preventDefault()
                    setSelectedIndex((prev) => (totalItems === 0 ? 0 : (prev + 1) % totalItems))
                    break
                  case 'ArrowUp':
                    e.preventDefault()
                    setSelectedIndex((prev) => (totalItems === 0 ? 0 : (prev - 1 + totalItems) % totalItems))
                    break
                  case 'Enter': {
                    e.preventDefault()
                    const item = flatItems[selectedIndex]
                    if (item?.kind === 'workspace' && (e.metaKey || e.ctrlKey)) { close(); useUIStore.getState().openSettings({ screen: 'workspace', workspaceId: item.workspace.id }) }
                    else if (item) activate(item)
                    break
                  }
                  case 'Escape':
                    e.preventDefault()
                    close()
                    break
                }
              }}
              placeholder={t('common:commandPalette.placeholder')}
              className="flex-1 bg-transparent text-primary text-[13px] outline-none placeholder:text-muted"
            />
          </div>
        </div>

        {/* Results list */}
        {/* The list and the search row reserve the same scrollbar gutter, so
            their keys line up. */}
        <div className="flex-1 overflow-y-auto pb-1.5" style={{ scrollbarGutter: 'stable' }}>
          {listed === 0 ? (
            // With the search row below, "No results" would say there is nothing to do.
            (searching || searchItem.length === 0) && <div className="text-muted text-[13px] text-center py-5">
              {searching ? t('common:commandPalette.searching') : t('common:commandPalette.noResults')}
            </div>
          ) : (
            <>
              {[filteredCommands, related].map((rows, group) => rows.length > 0 && (
                <React.Fragment key={group}>
                  {group === 1 && <Separator />}
                  <SectionHeader>{group === 0 ? t('common:commandPalette.commands') : t('common:commandPalette.related')}</SectionHeader>
                  {rows.map((cmd, i) => {
                    const index = group === 0 ? i : relatedStart + i
                    const selected = index === selectedIndex
                    return (
                      <Row
                        key={cmd.id}
                        commandId={group === 0 ? cmd.id : undefined}
                        relatedId={group === 1 ? cmd.id : undefined}
                        ref={selected ? selectedRowRef : undefined}
                        selected={selected}
                        onClick={() => activate({ kind: 'command', command: cmd })}
                        onMouseEnter={() => setSelectedIndex(index)}
                      >
                        <span className="shrink-0 text-secondary">{cmd.icon}</span>
                        <span className="text-[13px] flex-1 truncate text-primary">{cmd.title}</span>
                        {cmd.secondary && <span className={`shrink-0 text-[11px] ${hintTone(selected)}`}>{cmd.secondary}</span>}
                        {cmd.keys && <span className={`shrink-0 text-[11px] ${hintTone(selected)}`} data-palette-keys data-testid="palette-key">{cmd.keys}</span>}
                      </Row>
                    )
                  })}
                </React.Fragment>
              ))}
              {settings.length > 0 && (
                <>
                  {settingsStart > 0 && <Separator />}
                  <SectionHeader>{t('common:commandPalette.settingsHeading')}</SectionHeader>
                  {settings.map((setting, i) => {
                    const index = settingsStart + i
                    const selected = index === selectedIndex
                    const section = t(sectionKey(setting.screen, setting.section))
                    return (
                      <Row key={setting.screen + setting.anchor} settingAnchor={setting.anchor}
                        ref={selected ? selectedRowRef : undefined} selected={selected}
                        onClick={() => activate({ kind: 'setting', setting })} onMouseEnter={() => setSelectedIndex(index)}>
                        <Gear size={ICON_SIZE} className="shrink-0 text-secondary" />
                        <span className="text-[13px] flex-1 truncate text-primary">{t(setting.labelKey)}</span>
                        <span className={`shrink-0 text-[11px] ${hintTone(selected)}`}>
                          {t(setting.screen === 'global' ? 'common:commandPalette.globalHint' : 'common:commandPalette.workspaceHint', { section })}
                        </span>
                      </Row>
                    )
                  })}
                </>
              )}

              {/* Workspaces */}
              {filteredWorkspaces.length > 0 && (
                <>
                  {workspaceStart > 0 && <Separator />}
                  <SectionHeader>{t('common:commandPalette.workspaces')}</SectionHeader>
                  {filteredWorkspaces.map((workspace, i) => {
                    const itemIndex = workspaceStart + i
                    const isSelected = itemIndex === selectedIndex
                    return (
                      <Row
                        key={workspace.id}
                        ref={isSelected ? selectedRowRef : undefined}
                        selected={isSelected}
                        onClick={() => activate({ kind: 'workspace', workspace })}
                        onMouseEnter={() => setSelectedIndex(itemIndex)}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: workspace.color || 'var(--text-muted)' }}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-primary text-[13px] truncate">{workspace.name}</div>
                          {workspace.rootPath && (
                            <div className={`${hintTone(isSelected)} text-[11px] truncate`}>{workspace.rootPath}</div>
                          )}
                        </div>
                        {isSelected && (
                          <button
                            className={`shrink-0 ${hintTone(isSelected)} text-[11px] hover:text-primary`}
                            onClick={event => {
                              event.stopPropagation()
                              close()
                              useUIStore.getState().openSettings({
                                screen: 'workspace', workspaceId: workspace.id,
                              })
                            }}
                          >
                            {t('common:commandPalette.configuration')}
                          </button>
                        )}
                        {workspace.isCurrent && <span className={`text-[11px] ${hintTone(isSelected)}`}>{t('common:commandPalette.current')}</span>}
                      </Row>
                    )
                  })}
                </>
              )}

              {/* Panels */}
              {filteredPanels.length > 0 && (
                <>
                  {(workspaceStart > 0 || filteredWorkspaces.length > 0) && <Separator />}
                  <SectionHeader>{t('common:commandPalette.panels')}</SectionHeader>
                  {filteredPanels.map((panel, i) => {
                    const itemIndex = panelStart + i
                    const isSelected = itemIndex === selectedIndex
                    return (
                      <Row
                        key={panel.panelId}
                        ref={isSelected ? selectedRowRef : undefined}
                        selected={isSelected}
                        onClick={() => activate({ kind: 'panel', panel })}
                        onMouseEnter={() => setSelectedIndex(itemIndex)}
                      >
                        <PanelIcon type={panel.type} />
                        <span data-testid="palette-window" className="text-[13px] text-primary flex-1 truncate">{panel.title}</span>
                        <span className={`text-[11px] ${hintTone(isSelected)} capitalize`}>{panel.inOtherWindow ? t('common:commandPalette.otherWindow') : panel.type}</span>
                      </Row>
                    )
                  })}
                </>
              )}

              {/* Files */}
              {displayedFiles.length > 0 && (
                <>
                  {(workspaceStart > 0 || filteredWorkspaces.length > 0 || filteredPanels.length > 0) && <Separator />}
                  <SectionHeader>{filesLabel}</SectionHeader>
                  {displayedFiles.map((file, i) => {
                    const itemIndex = fileStart + i
                    const isSelected = itemIndex === selectedIndex
                    return (
                      <Row
                        key={file.path}
                        ref={isSelected ? selectedRowRef : undefined}
                        selected={isSelected}
                        onClick={() => activate({ kind: 'file', file })}
                        onMouseEnter={() => setSelectedIndex(itemIndex)}
                      >
                        <span className="shrink-0 text-amber-400"><FileText size={ICON_SIZE} /></span>
                        <div className="flex-1 min-w-0">
                          <div className="text-primary text-[13px] truncate">{file.name}</div>
                          <div className={`${hintTone(isSelected)} text-[11px] truncate`}>{file.relativePath}</div>
                        </div>
                      </Row>
                    )
                  })}
                </>
              )}
            </>
          )}
        </div>

        {/* Search the workspace for the typed text */}
        {searchItem.map((item) => item.kind === 'search' && (
          <div key="search" className={`shrink-0 overflow-y-hidden py-1.5 ${listed > 0 || searching ? 'border-t border-subtle' : ''}`} style={{ scrollbarGutter: 'stable' }} data-testid="palette-search" data-palette-search>
            <Row
              ref={selectedIndex === searchIndex ? selectedRowRef : undefined}
              selected={selectedIndex === searchIndex}
              onClick={() => activate(item)}
              onMouseEnter={() => setSelectedIndex(searchIndex)}
            >
              <span className="shrink-0 text-secondary"><SearchIcon /></span>
              <span className="text-[13px] flex-1 truncate text-primary">{t('common:commandPalette.searchWorkspaceFor', { query: item.query })}</span>
              {searchKeys && <span className={`shrink-0 text-[11px] ${hintTone(selectedIndex === searchIndex)}`} data-palette-keys>{searchKeys}</span>}
            </Row>
          </div>
        ))}
    </PaletteDialogShell>
  )
}

// -----------------------------------------------------------------------------
// Layout primitives — slim rows, section headers, separators, keycap shortcuts
// -----------------------------------------------------------------------------

/** The palette's selected-row style. Phase 13's switcher highlights its rows
 *  with exactly this string (REQ-022.11, Build Spec B.4.1), so the two overlays'
 *  "selected" can never drift apart. */
export const PALETTE_SELECTED_ROW_CLASS = 'bg-[rgb(var(--agent-rgb))]/25 ring-1 ring-inset ring-[rgb(var(--agent-rgb))]/40'

/** A row's 11 px secondary text: muted on the card, text-secondary on the
 *  selected row, whose tint is darker (light) or lighter (dark) than the card,
 *  where muted falls under 4.5 : 1 (DGAP-040). */
function hintTone(selected: boolean): string {
  return selected ? 'text-secondary' : 'text-muted'
}

const Row = React.forwardRef<HTMLDivElement, {
  selected: boolean
  onClick: () => void
  onMouseEnter: () => void
  children: React.ReactNode
  /** The command id, exposed as `data-palette-command` for tests. */
  commandId?: string
  relatedId?: string
  settingAnchor?: string
}>(({ selected, onClick, onMouseEnter, children, commandId, relatedId, settingAnchor }, ref) => (
  <div
    ref={ref}
    data-testid={commandId ? 'palette-command' : relatedId ? 'palette-related' : settingAnchor ? 'palette-setting' : undefined}
    data-palette-command={commandId}
    data-palette-related={relatedId}
    data-palette-setting={settingAnchor}
    className={`flex items-center gap-2.5 mx-1.5 px-2.5 py-1.5 cursor-pointer rounded-md ${
      selected ? PALETTE_SELECTED_ROW_CLASS : ''
    }`}
    onClick={onClick}
    onMouseEnter={onMouseEnter}
  >
    {children}
  </div>
))
Row.displayName = 'Row'

const SectionHeader: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div data-testid="palette-heading" className="px-3.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
    {children}
  </div>
)

const Separator: React.FC = () => <div className="mx-3.5 my-1 border-t border-subtle" />

// -----------------------------------------------------------------------------
// Panel icon — type-aware glyph matching the canvas panel colors
// -----------------------------------------------------------------------------

function PanelIcon({ type }: { type: PanelType }) {
  const cls = 'shrink-0'
  if (type === 'terminal') return <span className={`${cls} text-emerald-400`}><Terminal size={ICON_SIZE} /></span>
  if (type === 'browser')  return <span className={`${cls} text-sky-400`}><Globe size={ICON_SIZE} /></span>
  if (type === 'editor' || type === 'document') return <span className={`${cls} text-orange-400`}><FileText size={ICON_SIZE} /></span>
  if (type === 'cateAgent') return <span className={`${cls} text-[rgb(var(--agent-rgb))]`}><ChatCircle size={ICON_SIZE} /></span>
  return <span className={`${cls} text-violet-400`}><Square size={ICON_SIZE} /></span>
}

function noSubscription() { return () => {} }
