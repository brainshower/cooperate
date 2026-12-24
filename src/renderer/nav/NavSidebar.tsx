// The left sidebar (Navigation Consolidation, concept E). From the top: the
// workspace name, Search, New chat and New voice, Needs Input, the Conversations header
// and its chat list (voice and typed), the Files, Changes and Windows sections, and a footer with Sections and Settings. Docked, it pushes
// the canvas or tabs aside and never floats over them. Popped out, the same
// component fills the Navigator window and rearranges to fit its width: one
// column, chats beside stacked sections, or every section side by side.
import { getAllCanvasStores } from '../stores/canvasStore'
import { suspendPanelAutofocus } from '../lib/editor/editorFocus'
import { platformKeyLabel } from '../../shared/shortcutPlatform'
import { detectShortcutPlatform } from '../../shared/types'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowSquareOut, ArrowUp, Browsers, CaretRight, ChatsCircle, Check, FolderOpen, Gear, GitBranch, ListDashes, MagnifyingGlass, Microphone, Plus, PresentationChart, SidebarSimple, SlidersHorizontal,
} from '@phosphor-icons/react'
import { windowGroupingForRoot, chatGroupingForRoot, conversationsOpenForRoot, NAV_CHATS_MIN_HEIGHT, NAV_SECTION_HEIGHT, NAV_SECTIONS, NAV_VISIBILITY_SECTIONS, NAV_WIDTH, sectionsForRoot, type NavRegion, type NavSection } from '../../shared/navSidebar'
import { navigatorLayout } from '../../shared/navigator'
import { useHostWindow } from '../lib/hostWindow'
import { useActivePanelStore } from '../lib/activePanel'
import { useNavigatorStore } from './navigatorStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { openSettingsAttention, SettingsAttentionDot, useSettingsAttention } from '../settings/SettingsAttention'
import { useResolvedShortcuts } from '../stores/shortcutStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useChatsStore } from '../stores/chatsStore'
import { useChatsLoad } from './useChatsLoad'
import { useGitStatusSnapshot } from '../stores/gitStatusStore'
import { runAction } from '../lib/runAction'
import { FileExplorer } from '../sidebar/FileExplorer'
import { SourceControlView } from '../sidebar/SourceControlView'
import { WorkspaceContents } from '../sidebar/WorkspaceContents'
import { WindowWorkspaces } from './WindowWorkspaces'
import { NeedsInputSection } from '../interrupts/NeedsInputSection'
import ContextMenu from '../shared/ContextMenu'
import { IS_MAC } from '../lib/platform'
import { useWindowFullscreen } from '../lib/useWindowFullscreen'
import { MAC_CHROME_HEIGHT } from '../shells/MacWindowChrome'
import { useT } from '../i18n'
import type { AppKey } from '../../shared/i18n'
import { ChatList } from './ChatList'
import { recordingClock, useNavVoiceRecording, VOICE_SEND_CLASS } from './voiceRecording'
import { runVoiceAction } from '../voice/voiceRuntime'
import { Tooltip } from '../ui/Tooltip'
import { ArtifactList } from './ArtifactList'
import { useArtifacts } from '../artifacts/artifactList'
import { NavSectionFrame } from './NavSectionFrame'
import { useHasRepo } from './useHasRepo'
import { SearchResults, type SearchResultsHandle } from './SearchResults'
import { resizeAtDivider } from './navLayout'
import { useWorkspaceThings } from './workspaceThings'
import { changeEntryCount, thingFoldersInRepo } from '../sidebar/changedThings'
import { useNavStore } from './navStore'
import { prepareWorkspace } from '../../agent/renderer/voice/voiceConversations'
import { SidebarHeaderButton } from '../sidebar/SidebarSectionHeader'

const SECTION_META: Record<NavSection, { icon: typeof FolderOpen; color: string; titleKey: AppKey }> = {
  files: { icon: FolderOpen, color: 'var(--nav-files-icon)', titleKey: 'workspace:sidebar.nav.sections.files' },
  changes: { icon: GitBranch, color: 'var(--nav-changes-icon)', titleKey: 'workspace:sidebar.nav.sections.changes' },
  windows: { icon: Browsers, color: 'var(--nav-windows-icon)', titleKey: 'workspace:sidebar.nav.sections.windows' },
  // The artifact's own glyph and colour, as everywhere it shows (Artifacts Build Spec DS-16).
  artifacts: { icon: PresentationChart, color: 'var(--panel-artifact)', titleKey: 'workspace:sidebar.nav.sections.artifacts' },
}
const KEY_STEP = 16
/** Smallest column in the side-by-side layout. */
const NAV_COLUMN_MIN = 200
/** Starting sizes in the wider layouts (relative weights). */
const DEFAULT_TWO_COLUMNS: [number, number] = [2, 3]
const DEFAULT_SIDE_WIDTH = 300
/** Below this a one-column nav draws New chat as its icon alone, so the Search
 *  field keeps a usable width, at rest and beside New voice's Send. */
const NEW_CHAT_LABEL_MIN_WIDTH = 336

export interface NavSidebarProps {
  /** Docked in a main window (default), or filling the Navigator window. */
  mode?: 'docked' | 'navigator'
}

export function NavSidebar({ mode = 'docked' }: NavSidebarProps) {
  const t = useT()
  const inNavigator = mode === 'navigator'
  const { win: hostWin, doc: hostDoc } = useHostWindow()
  const dockedHidden = useUIStore(s => s.leftSidebarHidden)
  const hidden = inNavigator ? false : dockedHidden
  const navigatorStatus = useNavigatorStore(s => s.status)
  const showFollow = inNavigator && navigatorStatus.mainWindows > 1
  const setHidden = useUIStore(s => s.setLeftSidebarHidden)
  const fileTreeReveal = useUIStore(s => s.fileTreeReveal)
  const workspace = useAppStore(s => s.workspaces.find(w => w.id === s.selectedWorkspaceId))
  const workspaceId = workspace?.id ?? ''
  const rootPath = workspace?.rootPath ?? ''
  const activePanelId = useActivePanelStore(s => s.activePanelId)
  const activePanel = activePanelId ? workspace?.panels[activePanelId] : undefined
  const activeFilePath = activePanel?.type === 'editor' || activePanel?.type === 'document' ? activePanel.filePath : undefined
  const activeAgentPanelId = activePanel?.type === 'cateAgent' ? activePanel.id : undefined
  const nav = useNavStore(s => s.nav)
  const loaded = useNavStore(s => s.loaded)
  const searchFocusRequest = useNavStore(s => s.searchFocusRequest)
  const attention = useSettingsAttention()[0]
  const settingsLabel = t('workspace:sidebar.nav.settingsMenu')
  const settingsGearLabel = attention ? t('externalTools:attention.gear', { label: settingsLabel }) : settingsLabel
  const configurationKey = platformKeyLabel(useResolvedShortcuts().workspaceConfiguration, detectShortcutPlatform())
  const filesOnLaunch = useSettingsStore(s => s.showFileExplorerOnLaunch)
  const sections = useMemo(() => sectionsForRoot(nav, rootPath, filesOnLaunch), [nav, rootPath, filesOnLaunch])
  const isFullscreen = useWindowFullscreen()
  // The Navigator has its own window: on macOS its traffic lights always sit
  // over this strip; elsewhere the strip only holds the Follow switch.
  const topInset = inNavigator ? (IS_MAC || showFollow ? MAC_CHROME_HEIGHT : 0) : IS_MAC && !isFullscreen ? MAC_CHROME_HEIGHT : 0
  const asideRef = useRef<HTMLElement>(null)
  const [hostWidth, setHostWidth] = useState(0)
  useLayoutEffect(() => {
    const el = asideRef.current
    if (!inNavigator || !el) return
    const measure = (elementWidth = el.getBoundingClientRect().width) => {
      const width = hostWin === window ? elementWidth : hostDoc.documentElement.clientWidth || hostWin.innerWidth || elementWidth
      if (width > 0) setHostWidth(width)
    }
    const onResize = () => measure()
    measure()
    const Observer = (hostWin as typeof window).ResizeObserver ?? ResizeObserver
    const observer = new Observer(entries => measure(entries[0]?.contentRect.width))
    observer.observe(el)
    hostWin.addEventListener('resize', onResize)
    return () => {
      observer.disconnect()
      hostWin.removeEventListener('resize', onResize)
    }
  }, [inNavigator, hostWin, hostDoc])
  const layout = inNavigator && hostWidth ? navigatorLayout(hostWidth) : 'one'
  // Focus after pop-out or dock-back: the item that had it, in this copy.
  const focusAfterMove = useNavigatorStore(s => s.focusAfterMove)
  useEffect(() => {
    if (!focusAfterMove || focusAfterMove.in !== mode || hidden) return
    const target = asideRef.current?.querySelector<HTMLElement>(focusAfterMove.selector)
    useNavigatorStore.getState().clearFocusAfterMove()
    if (!target) return
    if (inNavigator) hostWin.focus()
    target.focus()
  }, [focusAfterMove, hidden, inNavigator, hostWin, mode])
  const [query, setQuery] = useState('')
  const navRecording = useNavVoiceRecording()
  // A continue recording whose conversation is no longer in this workspace's
  // list (deleted mid-recording) lands in a new one: New voice is its control.
  const continuedHere = useChatsStore(s => navRecording?.mode === 'continue' && !!navRecording.chatId && !!s.chatsByRoot[rootPath]?.some(chat => chat.id === navRecording.chatId))
  const voiceRecording = navRecording && navRecording.mode === 'continue' && !continuedHere ? { ...navRecording, mode: 'new' as const, chatId: null } : navRecording
  const [menu, setMenu] = useState<null | { kind: 'sections' | 'settings'; x: number; y: number }>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<SearchResultsHandle>(null)
  const searching = query.trim().length > 0
  const columnRef = useRef<HTMLDivElement>(null)
  const chatsRef = useRef<HTMLDivElement>(null)

  useEffect(() => { if (!loaded) void useNavStore.getState().load() }, [loaded])
  useChatsLoad(rootPath, workspace)
  // The list marks the conversation the voice key continues: take it up as the
  // Voice view would, without the view having been opened. Once per workspace.
  useEffect(() => { if (workspaceId && rootPath) void prepareWorkspace(workspaceId, rootPath) }, [workspaceId, rootPath])
  useEffect(() => { setQuery('') }, [rootPath])
  // Opening a folder from Files (no folder yet) keeps Files open for it.
  const previous = useRef({ workspaceId, rootPath })
  useEffect(() => {
    const before = previous.current
    previous.current = { workspaceId, rootPath }
    if (before.workspaceId === workspaceId && !before.rootPath && rootPath) useNavStore.getState().carrySections('', rootPath)
  }, [workspaceId, rootPath])
  useEffect(() => {
    if (!searchFocusRequest || hidden) return
    if (inNavigator) hostWin.focus()
    requestAnimationFrame(() => searchRef.current?.focus())
  }, [searchFocusRequest, hidden, inNavigator, hostWin])
  // "Reveal in file tree": bring Files back and open it.
  useEffect(() => {
    if (!fileTreeReveal || !rootPath) return
    const store = useNavStore.getState()
    if (store.nav.hidden.includes('files')) store.setHidden('files', false)
    if (!sectionsForRoot(store.nav, rootPath, filesOnLaunch).files.open) store.setSectionOpen(rootPath, 'files', true)
  }, [fileTreeReveal, rootPath, filesOnLaunch])

  const hasRepo = useHasRepo(workspaceId, rootPath)
  const { artifacts } = useArtifacts(rootPath ? workspaceId : '')
  // Changes hides itself where there's no git repository, Artifacts until there is one (REQ-025.1).
  const available = (section: NavSection) => (section !== 'changes' || hasRepo) && (section !== 'artifacts' || artifacts.length > 0)
  const shown = NAV_SECTIONS.filter(section => !nav.hidden.includes(section) && available(section))
  const chatsShown = !nav.hidden.includes('conversations') || shown.length === 0
  const visibleCount = shown.length + Number(chatsShown)
  const openShown = shown.filter(section => sections[section].open)

  // Resizing a section's top edge: measure the chat list and every open section
  // body first, then apply new sizes together.
  const measure = useCallback(() => {
    const column = columnRef.current
    const chats = chatsRef.current?.getBoundingClientRect().height ?? 0
    const bodies = openShown.map(section => column?.querySelector<HTMLElement>(`[data-nav-section-body="${section}"]`)?.getBoundingClientRect().height ?? NAV_SECTION_HEIGHT.default)
    return [chats, ...bodies]
  }, [openShown])
  const applySizes = useCallback((sizes: number[]) => {
    const heights: Partial<Record<NavSection, number>> = {}
    openShown.forEach((section, i) => { heights[section] = sizes[i + 1] })
    useNavStore.getState().setSectionHeights(rootPath, heights)
  }, [openShown, rootPath])
  const mins = useMemo(() => [NAV_CHATS_MIN_HEIGHT, ...openShown.map(() => NAV_SECTION_HEIGHT.min)], [openShown])

  const onResizeStart = (section: NavSection, event: React.PointerEvent) => {
    event.preventDefault()
    const divider = openShown.indexOf(section) + 1
    const measured = measure()
    const startY = event.clientY
    const move = (e: PointerEvent) => applySizes(resizeAtDivider(measured, divider, e.clientY - startY, mins))
    const up = () => { hostWin.removeEventListener('pointermove', move); hostWin.removeEventListener('pointerup', up) }
    hostWin.addEventListener('pointermove', move)
    hostWin.addEventListener('pointerup', up)
  }
  const onResizeBy = (section: NavSection, delta: number) => {
    applySizes(resizeAtDivider(measure(), openShown.indexOf(section) + 1, delta, mins))
  }

  // Width: drag the right edge, or arrow keys on it.
  const onWidthStart = (event: React.PointerEvent) => {
    event.preventDefault()
    const startX = event.clientX
    const start = nav.width
    const move = (e: PointerEvent) => useNavStore.getState().setWidth(start + e.clientX - startX)
    const up = () => { hostWin.removeEventListener('pointermove', move); hostWin.removeEventListener('pointerup', up) }
    hostWin.addEventListener('pointermove', move)
    hostWin.addEventListener('pointerup', up)
  }

  // The wider layouts: regions fill shares of a row or column. A drag measures
  // them all first, then saves the new sizes as their weights.
  const regionSize = (id: string, axis: 'x' | 'y') => {
    const rect = asideRef.current?.querySelector<HTMLElement>(`[data-nav-region="${id}"]`)?.getBoundingClientRect()
    return rect ? (axis === 'x' ? rect.width : rect.height) : 0
  }
  const dragRegions = (event: React.PointerEvent, ids: readonly string[], divider: number, axis: 'x' | 'y', min: number, save: (sizes: number[]) => void) => {
    event.preventDefault()
    const measured = ids.map(id => regionSize(id, axis))
    const mins = ids.map(() => min)
    const start = axis === 'x' ? event.clientX : event.clientY
    const move = (e: PointerEvent) => save(resizeAtDivider(measured, divider, (axis === 'x' ? e.clientX : e.clientY) - start, mins))
    const up = () => { hostWin.removeEventListener('pointermove', move); hostWin.removeEventListener('pointerup', up) }
    hostWin.addEventListener('pointermove', move)
    hostWin.addEventListener('pointerup', up)
  }
  const nudgeRegions = (ids: readonly string[], divider: number, axis: 'x' | 'y', delta: number, min: number, save: (sizes: number[]) => void) => {
    save(resizeAtDivider(ids.map(id => regionSize(id, axis)), divider, delta, ids.map(() => min)))
  }
  const sizes = nav.navigator
  const saveTwoColumns = (next: number[]) => useNavStore.getState().setNavigatorSizes(s => ({ ...s, two: { ...s.two, columns: [next[0], next[1]] } }))
  const saveTwoStack = (next: number[]) => useNavStore.getState().setNavigatorSizes(s => ({
    ...s, two: { ...s.two, stack: { ...s.two.stack, ...Object.fromEntries(openShown.map((section, i) => [section, next[i]])) } },
  }))
  const sideRegions: NavRegion[] = [...(chatsShown ? ['chats' as const] : []), ...shown]
  const saveSide = (next: number[]) => useNavStore.getState().setNavigatorSizes(s => ({
    ...s, side: { ...s.side, ...Object.fromEntries(sideRegions.map((region, i) => [region, next[i]])) },
  }))

  const git = useGitStatusSnapshot(rootPath)
  const windowCount = useMemo(() => Object.values(workspace?.panels ?? {}).filter(panel => panel.type !== 'canvas').length, [workspace?.panels])
  // An artifact or an item counts once, as Changes lists it, however many of its files changed.
  const { things } = useWorkspaceThings(rootPath ? workspaceId : '', rootPath ?? '')
  const changeCount = useMemo(() => git.isRepo ? changeEntryCount(git.statusFiles, rootPath ? thingFoldersInRepo(things, rootPath, rootPath) : []) : undefined, [git.isRepo, git.statusFiles, things, rootPath])
  const counts: Partial<Record<NavSection, number>> = { changes: changeCount, artifacts: artifacts.length }

  const body = (section: NavSection) => {
    if (section === 'files') {
      return rootPath ? <FileExplorer rootPath={rootPath} inRepo={hasRepo} activeFilePath={activeFilePath} /> : (
        <div className="flex flex-col items-center gap-3 p-4 text-xs text-muted">
          <span>{t('workspace:sidebar.noFolder.message')}</span>
          <button
            type="button"
            data-nav-open-folder
            className="flex items-center gap-1.5 rounded bg-surface-5 px-3 py-1.5 text-secondary transition-colors hover:bg-hover hover:text-primary"
            onClick={async () => {
              const path = await window.electronAPI.openFolderDialog()
              if (path && workspaceId) useAppStore.getState().setWorkspaceRootPath(workspaceId, path)
            }}
          >
            <FolderOpen size={13} />
            {t('workspace:sidebar.noFolder.openFolder')}
          </button>
        </div>
      )
    }
    if (section === 'changes') return <SourceControlView rootPath={rootPath} />
    if (section === 'artifacts') return <ArtifactList workspaceId={workspaceId} rootPath={rootPath} artifacts={artifacts} />
    if (!workspace) return null
    return windowCount === 0 && !Object.values(workspace.panels).some(panel => panel.type === 'canvas')
      ? <div className="px-[18px] py-[10px] text-[13px] text-muted">{t('workspace:sidebar.nav.nothingOpen')}</div>
      : <WorkspaceContents workspace={workspace} onRename={() => {}} embedded />
  }

  const iconButton = 'flex h-[30px] w-[30px] items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-hover hover:text-primary'
  const wide = layout !== 'one'

  const searchField = (
    <label className={`flex min-w-0 flex-1 items-center gap-[7px] rounded-[7px] border border-subtle bg-surface-0 px-[10px] py-[7px] text-muted focus-within:border-strong ${wide ? 'max-w-[480px]' : ''}`}>
      <MagnifyingGlass size={13} className="flex-none" />
      <input
        ref={searchRef}
        data-nav-search
        onFocus={() => suspendPanelAutofocus(getAllCanvasStores())}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') }
          if (!searching) return
          if (event.key === 'ArrowDown') { event.preventDefault(); resultsRef.current?.focusFirst() }
          if (event.key === 'Enter') { event.preventDefault(); resultsRef.current?.openFirst(event.altKey) }
        }}
        placeholder={t('workspace:sidebar.nav.searchPlaceholder')}
        aria-label={t('workspace:sidebar.nav.search')}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-primary outline-none placeholder:text-muted"
      />
    </label>
  )
  const newVoiceSending = voiceRecording?.mode === 'new'
  // In a narrow one-column nav New chat gives up its label, so the Search field
  // has room to type in and New voice's wider Send still fits the row.
  const topRowWidth = inNavigator ? hostWidth : nav.width
  const newChatCompact = layout === 'one' && topRowWidth > 0 && topRowWidth < NEW_CHAT_LABEL_MIN_WIDTH
  const newChatButton = (
    <Tooltip action="newAgent" label={t('workspace:sidebar.nav.newChat')}>
      <button
        type="button"
        data-nav-new-chat
        data-compact={newChatCompact ? 'true' : undefined}
        aria-label={t('workspace:sidebar.nav.newChat')}
        onClick={() => { void runAction('newAgent') }}
        className="flex flex-none items-center gap-[6px] rounded-[7px] border border-subtle bg-surface-2 px-[10px] py-[7px] text-[13px] text-primary hover:bg-hover"
      >
        {/* Keeps the row's height when the label gives way (the label sets the line). */}
        <Plus size={13} className={newChatCompact ? 'my-[3.25px]' : ''} />
        {!newChatCompact && t('workspace:sidebar.nav.newChat')}
      </button>
    </Tooltip>
  )
  // New voice: the new-conversation key, by mouse. While its recording runs it
  // is that recording's Send; while a continue recording runs (a row has it)
  // it hides, so a stray click cannot send someone else's recording.
  // New voice hides while a row holds the recording. If it held keyboard focus,
  // New chat beside it takes it, so focus is not dropped on the page.
  const newVoiceFocused = useRef(false)
  const newVoiceHidden = voiceRecording?.mode === 'continue'
  const newVoiceHiddenByRule = useRef(false)
  newVoiceHiddenByRule.current = newVoiceHidden
  // Gone for another reason (the Navigator changed layout): the focus it held is not handed on later.
  // A stable callback: an inline one would be called with null on every render and forget the focus.
  const newVoiceRef = useCallback((element: HTMLButtonElement | null) => { if (!element && !newVoiceHiddenByRule.current) newVoiceFocused.current = false }, [])
  useEffect(() => {
    if (newVoiceHidden && newVoiceFocused.current) asideRef.current?.querySelector<HTMLElement>('[data-nav-new-chat]')?.focus()
    if (newVoiceHidden) newVoiceFocused.current = false
  }, [newVoiceHidden])
  const newVoiceLabel = newVoiceSending ? t('workspace:sidebar.nav.sendRecording') : t('workspace:sidebar.nav.newVoice')
  const newVoiceButton = newVoiceHidden ? null : (
    <Tooltip action="voiceNew" label={newVoiceSending ? newVoiceLabel : t('common:actions.voiceNew')}>
      <button
        type="button"
        data-nav-new-voice
        ref={newVoiceRef}
        data-voice-send={newVoiceSending ? 'new' : undefined}
        aria-label={newVoiceLabel}
        // The capture is taken from what was selected: the press must not move focus.
        onMouseDown={(event) => event.preventDefault()}
        onFocus={() => { newVoiceFocused.current = true }}
        onBlur={() => { newVoiceFocused.current = false }}
        onClick={() => { void runVoiceAction('voiceNew') }}
        style={newVoiceSending ? { '--voice-mode': 'var(--voice-new)' } as React.CSSProperties : undefined}
        className={`flex flex-none items-center justify-center self-stretch rounded-[7px] ${newVoiceSending
          ? `gap-[5px] px-[9px] text-[13px] ${VOICE_SEND_CLASS}`
          : 'aspect-square border border-subtle bg-surface-2 text-primary hover:bg-hover'}`}
      >
        {newVoiceSending
          ? <><ArrowUp size={13} className="flex-none text-[var(--voice-mode)]" />{recordingClock(voiceRecording.seconds)}</>
          : <Microphone size={15} />}
      </button>
    </Tooltip>
  )
  const hideButton = (className: string, style?: React.CSSProperties) => (
    <Tooltip action="toggleSidebar" label={t('common:actions.toggleSidebar')}>
      <button type="button" aria-label={t('workspace:sidebar.hide')} onClick={() => setHidden(true)}
        className={`${iconButton} ${className}`} style={style}>
        <SidebarSimple size={16} />
      </button>
    </Tooltip>
  )
  const followSwitch = showFollow && (
    <button
      type="button"
      role="switch"
      aria-checked={navigatorStatus.follow}
      data-nav-follow
      onClick={() => useNavigatorStore.getState().setFollow(!navigatorStatus.follow)}
      className="flex items-center gap-[8px] rounded-[6px] px-[6px] py-[4px] text-[11.5px] text-muted hover:text-primary"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <span className={`relative h-[14px] w-[24px] flex-none rounded-full transition-colors ${navigatorStatus.follow ? 'bg-[var(--accent)]' : 'bg-surface-5'}`}>
        <span className={`absolute top-[2px] h-[10px] w-[10px] rounded-full bg-[var(--text-primary)] transition-[left] ${navigatorStatus.follow ? 'left-[12px]' : 'left-[2px]'}`} />
      </span>
      {t('workspace:sidebar.nav.follow')}
    </button>
  )

  // Conversations: a header like the other sections', over the chat list. It
  // collapses (not in the side-by-side layout, where no section does) and is
  // can also be hidden while another section is visible.
  const conversationsCollapsible = layout !== 'side'
  const conversationsOpen = !conversationsCollapsible || conversationsOpenForRoot(nav, rootPath)
  const grouped = chatGroupingForRoot(nav, rootPath) === 'kind'
  const toggleConversations = () => useNavStore.getState().toggleConversations(rootPath)
  const conversationsTitle = (
    <>
      <ChatsCircle size={15} className="flex-none" style={{ color: 'var(--nav-conversations-icon)' }} />
      <span className="truncate">{t('workspace:sidebar.nav.conversations')}</span>
    </>
  )
  const conversationsHeader = (
    // Stays at the top of the region while Needs Input and the rows scroll under it.
    <div data-nav-conversations-header data-open={conversationsOpen}
      className={`group/section sticky top-0 z-10 flex h-[42px] flex-none items-center gap-[9px] bg-surface-2 pl-[14px] pr-[10px] text-[12px] font-semibold tracking-[.02em] text-primary ${layout === 'one' ? 'border-t border-strong' : ''}`}>
      {conversationsCollapsible ? (
        <button type="button" aria-expanded={conversationsOpen} data-nav-conversations-toggle onClick={toggleConversations}
          className="flex min-w-0 flex-1 items-center gap-[9px] self-stretch text-left focus:outline-none focus-visible:underline">
          <CaretRight size={10} className={`flex-none text-muted transition-transform ${conversationsOpen ? 'rotate-90' : ''}`} />
          {conversationsTitle}
        </button>
      ) : (
        <h2 className="flex min-w-0 flex-1 items-center gap-[9px] self-stretch text-[12px] font-semibold">{conversationsTitle}</h2>
      )}
      <div className="hidden items-center gap-1 group-hover/section:flex group-focus-within/section:flex">
        <SidebarHeaderButton
          data-nav-chat-grouping
          aria-pressed={grouped}
          title={grouped ? t('workspace:sidebar.nav.showTogether') : t('workspace:sidebar.nav.groupByKind')}
          className={grouped ? '!bg-[var(--surface-hover-strong)] !text-primary' : ''}
          onClick={() => useNavStore.getState().setChatGrouping(rootPath, grouped ? 'mixed' : 'kind')}
        >
          <ListDashes size={13} />
        </SidebarHeaderButton>
      </div>
      {visibleCount > 1 && <button type="button" data-nav-section-hide="conversations"
        onClick={() => useNavStore.getState().setHidden('conversations', true)}
        className="hidden flex-none rounded-[5px] px-[8px] py-[3px] text-[11px] font-medium text-muted hover:bg-hover hover:text-primary group-hover/section:inline-flex group-focus-within/section:inline-flex">
        {t('workspace:sidebar.nav.hideSection')}
      </button>}
    </div>
  )
  const chatsRegion = (style: React.CSSProperties) => (
    <div ref={chatsRef} data-nav-chats-region data-nav-region="chats" className="min-h-0 min-w-0 overflow-y-auto" style={style}>
      <NeedsInputSection />
      {workspaceId && conversationsHeader}
      {workspaceId && conversationsOpen && <ChatList workspaceId={workspaceId} rootPath={rootPath} query={query} activeAgentPanelId={activeAgentPanelId} />}
    </div>
  )
  const frame = (section: NavSection, extra: Partial<React.ComponentProps<typeof NavSectionFrame>> = {}) => (
    <NavSectionFrame
      key={section}
      section={section}
      title={t(SECTION_META[section].titleKey)}
      icon={SECTION_META[section].icon}
      color={SECTION_META[section].color}
      actions={section === 'windows' && workspaceId ? <SidebarHeaderButton
        data-nav-window-grouping
        aria-pressed={windowGroupingForRoot(nav, rootPath) === 'kind'}
        title={t(windowGroupingForRoot(nav, rootPath) === 'kind' ? 'workspace:sidebar.nav.showTogether' : 'workspace:sidebar.nav.groupWindowsByKind')}
        className={windowGroupingForRoot(nav, rootPath) === 'kind' ? '!bg-[var(--surface-hover-strong)] !text-primary' : ''}
        onClick={() => useNavStore.getState().setWindowGrouping(rootPath, windowGroupingForRoot(nav, rootPath) === 'kind' ? 'mixed' : 'kind')}
      ><ListDashes size={13} /></SidebarHeaderButton> : undefined}
      count={section === 'files' ? undefined : counts[section]}
      open={sections[section].open}
      height={sections[section].height}
      onToggle={() => useNavStore.getState().toggleSection(rootPath, section)}
      onHide={() => useNavStore.getState().setHidden(section, true)}
      canHide={visibleCount > 1}
      onResizeStart={onResizeStart}
      onResizeBy={onResizeBy}
      {...extra}
    >
      {body(section)}
    </NavSectionFrame>
  )
  // A divider between two regions that aren't sections (chats | stack).
  const columnDivider = (label: string, onPointerDown: (event: React.PointerEvent) => void, onNudge: (delta: number) => void) => (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      data-nav-column-grip
      className="relative z-10 -mx-[5px] w-[10px] flex-none cursor-col-resize touch-none focus:outline-none [&:hover>span]:opacity-100 [&:focus-visible>span]:opacity-100"
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); onNudge(-KEY_STEP) }
        if (event.key === 'ArrowRight') { event.preventDefault(); onNudge(KEY_STEP) }
      }}
    >
      <span className="pointer-events-none absolute bottom-0 left-[4px] top-0 w-px bg-[var(--border-strong)]" />
      <span className="pointer-events-none absolute left-[3px] top-1/2 h-[30px] w-[4px] -translate-y-1/2 rounded-[3px] bg-surface-5 opacity-0 transition-opacity" />
    </div>
  )

  const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties
  // Collapsed, Conversations keeps only its header (and Needs Input); the open sections below take the room.
  const oneColumnChats: React.CSSProperties = conversationsOpen ? { flex: '1 1 0', minHeight: NAV_CHATS_MIN_HEIGHT } : { flex: '0 1 auto' }
  const stackGrip = (section: NavSection): 'top' | 'none' => (openShown.indexOf(section) > 0 ? 'top' : 'none')

  let regions: React.ReactNode
  if (layout === 'two' && chatsShown && shown.length > 0) {
    const [chatsWeight, stackWeight] = sizes.two.columns ?? DEFAULT_TWO_COLUMNS
    const columns = ['chats', 'stack'] as const
    const columnDrag = (event: React.PointerEvent) => dragRegions(event, columns, 1, 'x', NAV_COLUMN_MIN, saveTwoColumns)
    const columnNudge = (delta: number) => nudgeRegions(columns, 1, 'x', delta, NAV_COLUMN_MIN, saveTwoColumns)
    const stackResize = (section: NavSection, event: React.PointerEvent) =>
      dragRegions(event, openShown, openShown.indexOf(section), 'y', NAV_SECTION_HEIGHT.min, saveTwoStack)
    const stackNudge = (section: NavSection, delta: number) =>
      nudgeRegions(openShown, openShown.indexOf(section), 'y', delta, NAV_SECTION_HEIGHT.min, saveTwoStack)
    regions = (
      <div data-nav-layout="two" className="flex min-h-0 flex-1 flex-row border-t border-strong">
        {chatsRegion({ flexGrow: chatsWeight, flexShrink: 1, flexBasis: 0, minWidth: NAV_COLUMN_MIN })}
        {columnDivider(
          t('workspace:sidebar.nav.resizeSection', { section: t('workspace:sidebar.nav.chats') }),
          columnDrag,
          columnNudge,
        )}
        <div data-nav-region="stack" className="flex min-h-0 min-w-0 flex-col [&>section:first-child]:border-t-0" style={{ flexGrow: stackWeight, flexShrink: 1, flexBasis: 0, minWidth: NAV_COLUMN_MIN }}>
          {shown.map(section => frame(section, {
            grow: sizes.two.stack[section] ?? NAV_SECTION_HEIGHT.default,
            grip: stackGrip(section),
            onResizeStart: stackResize,
            onResizeBy: stackNudge,
          }))}
        </div>
      </div>
    )
  } else if (layout === 'side') {
    const sideFrame = { open: true, collapsible: false } as const
    const sideGrip = (section: NavSection) => sideRegions.indexOf(section) === 0 ? 'none' : 'left'
    const sideResize = (section: NavSection, event: React.PointerEvent) =>
      dragRegions(event, sideRegions, sideRegions.indexOf(section), 'x', NAV_COLUMN_MIN, saveSide)
    const sideNudge = (section: NavSection, delta: number) =>
      nudgeRegions(sideRegions, sideRegions.indexOf(section), 'x', delta, NAV_COLUMN_MIN, saveSide)
    regions = (
      <div data-nav-layout="side" className="flex min-h-0 flex-1 flex-row border-t border-strong">
        {chatsShown && chatsRegion({ flexGrow: sizes.side.chats ?? DEFAULT_SIDE_WIDTH, flexShrink: 1, flexBasis: 0, minWidth: NAV_COLUMN_MIN })}
        {shown.map(section => frame(section, {
          ...sideFrame,
          grip: sideGrip(section),
          grow: sizes.side[section] ?? DEFAULT_SIDE_WIDTH,
          onResizeStart: sideResize,
          onResizeBy: sideNudge,
        }))}
      </div>
    )
  } else {
    regions = (
      <div ref={columnRef} data-nav-layout="one" className="flex min-h-0 flex-1 flex-col">
        {chatsShown && chatsRegion(oneColumnChats)}
        {shown.map(section => frame(section, chatsShown && conversationsOpen ? {} : { grow: sections[section].height ?? NAV_SECTION_HEIGHT.default, grip: stackGrip(section) }))}
      </div>
    )
  }

  return (
    <aside
      ref={asideRef}
      data-nav-sidebar
      data-testid="navigation-sidebar"
      data-nav-mode={mode}
      aria-label={t('workspace:sidebar.nav.label')}
      aria-hidden={hidden || undefined}
      className={`relative flex h-full flex-col overflow-hidden select-none ${inNavigator ? 'w-full flex-1' : 'flex-none border-r border-subtle'}`}
      style={{
        ...(inNavigator ? {} : { width: hidden ? 0 : nav.width, borderRightWidth: hidden ? 0 : undefined }),
        paddingTop: topInset,
        backgroundColor: 'var(--surface-1)',
      }}
    >
      {/* The strip at the top drags the window (beside the macOS traffic lights). */}
      <div
        className="absolute left-0 right-0 top-0 flex items-center justify-end gap-[6px] pr-[8px]"
        style={{ height: Math.max(topInset, 0), WebkitAppRegion: topInset ? 'drag' : undefined } as React.CSSProperties}
      >
        {followSwitch}
        {topInset > 0 && !inNavigator && hideButton('', noDrag)}
      </div>

      <WindowWorkspaces workspace={workspace} navigator={inNavigator} hidden={hidden}
        corner={!topInset && !inNavigator && hideButton('flex-none')} />
      <div className={`flex flex-none items-center px-[14px] ${wide ? 'gap-[10px] pb-[12px] pt-[6px]' : 'gap-[8px] pb-[8px] pt-[10px]'}`}>
        {searchField}
        {newChatButton}
        {newVoiceButton}
      </div>

      {searching && workspaceId ? (
        <SearchResults ref={resultsRef} workspaceId={workspaceId} rootPath={rootPath} query={query} />
      ) : <>{!chatsShown && <NeedsInputSection />}{regions}</>}

      <div className="flex flex-none items-center gap-[4px] border-t border-strong px-[12px] py-[8px]">
        <Tooltip placement="right" label={settingsGearLabel}>
          <button type="button" data-nav-settings-menu aria-haspopup="menu" aria-label={settingsGearLabel} className={`${iconButton} relative`}
            onClick={event => {
              const r = event.currentTarget.getBoundingClientRect()
              setMenu({ kind: 'settings', x: r.left, y: r.top - 8 })
            }}>
            <Gear size={16} />
            {attention && <SettingsAttentionDot spot="gear" />}
          </button>
        </Tooltip>
        <Tooltip placement="top" label={t('workspace:sidebar.nav.sectionsMenu')}>
          <button type="button" data-nav-sections-menu aria-haspopup="menu" aria-label={t('workspace:sidebar.nav.sectionsMenu')} className={`${iconButton} ml-auto`}
            onClick={(event) => { const r = event.currentTarget.getBoundingClientRect(); setMenu({ kind: 'sections', x: r.left, y: r.top - 8 }) }}>
            <SlidersHorizontal size={16} />
          </button>
        </Tooltip>
        {inNavigator ? (
          <Tooltip placement="top" label={t('workspace:sidebar.nav.dockBack')}>
            <button type="button" data-nav-dock-back aria-label={t('workspace:sidebar.nav.dockBack')} className={iconButton}
              onClick={() => useNavigatorStore.getState().dockBack(hostDoc.activeElement)}>
              <SidebarSimple size={16} />
            </button>
          </Tooltip>
        ) : (
          <Tooltip placement="top" label={t('workspace:sidebar.nav.popOut')}>
            <button type="button" data-nav-pop-out aria-label={t('workspace:sidebar.nav.popOut')} className={iconButton}
              onClick={() => useNavigatorStore.getState().popOut(hostDoc.activeElement)}>
              <ArrowSquareOut size={16} />
            </button>
          </Tooltip>
        )}
      </div>

      {!hidden && !inNavigator && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('workspace:sidebar.nav.resizeSidebar')}
          aria-valuemin={NAV_WIDTH.min}
          aria-valuemax={NAV_WIDTH.max}
          aria-valuenow={nav.width}
          tabIndex={0}
          data-nav-width-grip
          data-testid="navigation-width-grip"
          className="absolute bottom-0 right-0 top-0 z-20 w-[5px] cursor-col-resize touch-none hover:bg-[color-mix(in_srgb,var(--accent)_30%,transparent)] focus:outline-none focus-visible:bg-[color-mix(in_srgb,var(--accent)_30%,transparent)]"
          onPointerDown={onWidthStart}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') { event.preventDefault(); useNavStore.getState().setWidth(nav.width - KEY_STEP) }
            if (event.key === 'ArrowRight') { event.preventDefault(); useNavStore.getState().setWidth(nav.width + KEY_STEP) }
          }}
        />
      )}

      {menu?.kind === 'sections' && (
        <ContextMenu x={menu.x} y={menu.y} label={t('workspace:sidebar.nav.sectionsMenu')} onClose={() => setMenu(null)}>
          {NAV_VISIBILITY_SECTIONS.filter(section => section !== 'artifacts' || artifacts.length > 0).map(section => {
            const on = section === 'conversations' ? chatsShown : !nav.hidden.includes(section)
            const noRepo = section === 'changes' && !hasRepo
            const lastVisible = on && !noRepo && visibleCount === 1
            return (
              <button key={section} type="button" role="menuitemcheckbox" aria-checked={on && !noRepo} data-nav-sections-item={section}
                disabled={noRepo || lastVisible} aria-disabled={noRepo || lastVisible || undefined}
                onClick={() => useNavStore.getState().setHidden(section, on)}>
                <span>{t(section === 'conversations' ? 'workspace:sidebar.nav.conversations' : SECTION_META[section].titleKey)}</span>
                {noRepo ? <span className="ml-auto text-[11px] text-muted">{t('workspace:sidebar.nav.noRepo')}</span> : on && <Check size={13} />}
              </button>
            )
          })}
          <div className="my-[3px] h-px bg-[var(--border-subtle)]" role="separator" />
          <button type="button" role="menuitem" data-nav-reset-layout onClick={() => { useNavStore.getState().resetLayout(rootPath); setMenu(null) }}>
            {t('workspace:sidebar.nav.resetLayout')}
          </button>
        </ContextMenu>
      )}
      {menu?.kind === 'settings' && (
        <ContextMenu x={menu.x} y={menu.y} label={settingsLabel} onClose={() => setMenu(null)}>
          {attention && <button type="button" role="menuitem" onClick={() => {
            setMenu(null)
            openSettingsAttention(attention)
          }}>{t('externalTools:attention.menu')}</button>}
          <button
            type="button"
            role="menuitem"
            onClick={() => { setMenu(null); useUIStore.getState().openSettings() }}
          >
            {t('workspace:sidebar.nav.openSettings')}
            <kbd className="ml-auto text-[11px] text-muted">
              {platformKeyLabel(
                { key: ',', command: true, control: false, option: false, shift: false },
                detectShortcutPlatform(),
              )}
            </kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!workspaceId}
            onClick={() => {
              setMenu(null)
              if (workspaceId) useUIStore.getState().openSettings({ screen: 'workspace', workspaceId })
            }}
          >
            {t('workspace:workspaceMenu.configuration')}
            {workspaceId && configurationKey && <kbd className="ml-auto pl-[24px] text-[12px] text-secondary">{configurationKey}</kbd>}
          </button>
          <div role="separator" className="my-[3px] h-px bg-[var(--border-subtle)]" />
          <button
            type="button"
            role="menuitem"
            disabled={!workspaceId}
            onClick={() => { setMenu(null); useUIStore.getState().setShowLayoutsDialog(true) }}
          >
            {t('workspace:sidebar.nav.savedLayouts')}
          </button>
        </ContextMenu>
      )}
    </aside>
  )
}
