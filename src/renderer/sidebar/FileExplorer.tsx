// =============================================================================
// FileExplorer — Git-aware file tree browser.
// Ported from FileExplorerView.swift + FileTreeModel.swift
// =============================================================================

import { fileManagerLabel } from '../lib/fileManagerLabel'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import log from '../lib/logger'
import { untaggedError } from '../../shared/i18n/messageError'
import { ArrowClockwise, CaretRight, Check, Clock, Eye, EyeSlash, FilePlus, Folder, FolderOpen, FolderPlus, MagnifyingGlass, PushPin, X } from '@phosphor-icons/react'
import type { FileTreeNode as FileTreeNodeType } from '../../shared/types'
import { ARTIFACT_FILE } from '../../shared/artifacts'
import { FileTreeNode, type FolderPinning, type ThingTreeHost } from './FileTreeNode'
import { UnfiledGroup } from './UnfiledGroup'
import { FileModifiedTimeTooltip } from './FileModifiedTimeTooltip'
import { useItemModifiedTimes, type ItemTimeRow } from './useItemModifiedTimes'
import { isFolderTool, thingPath, thingsByPlace, useWorkspaceFolderTools, useWorkspaceThings, type Thing } from '../nav/workspaceThings'
import { useThingActions } from '../nav/thingActions'
import { toggleCollapsed, unfiledKey, useIsCollapsed } from './treeCollapse'
import { CreateFileForm } from './CreateFileForm'
import { isNavKey, resolveTreeNavAction } from './treeKeyboardNav'
import { watchFsRoot } from '../lib/fs/fsWatchManager'
import { useGitTreeFor } from '../stores/gitStatusStore'
import { getClipboard, hasClipboard, setClipboard } from './fileClipboard'
import { workspaceConfigFor } from '../stores/workspaceConfigStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { openExplorerFiles } from './openExplorerFiles'
import type { OpenWhere } from '../lib/workspace/openPlacement'
import { pathDisplayName, workspaceDisplayName } from '../lib/fs/displayPath'
import { isLocalLocator, isLocatorUnderRoot, layoutFilePath, parseLocator } from '../../shared/runtimeLocator'
import { isJoinedRecord } from '../lib/workspace/joinedRecord'
import { isExternalFileDrag, importDroppedEntries } from '../lib/fs/importExternalEntries'
import { SidebarSectionHeader, SidebarHeaderButton } from './SidebarSectionHeader'
import { hasCateFileDrag, readCateFilePaths } from '../drag/fileDragPayload'
import { useT } from '../i18n'
import { showHostContextMenu, useHostWindow } from '../lib/hostWindow'
import { awaitWorkspaceSync } from '../lib/workspace/workspaceSync'
import { copyFileText } from './copyFileText'
import { useNavStore } from '../nav/navStore'
import { fileTreesForRoot } from '../../shared/navSidebar'
import {
  absoluteInRoot, pinFolder, pinName, pinParent, relativeToRoot, setPinOpen, setPinShown, setTreeExpanded,
  setWorkspaceTreeOpen, shownPins, unpinFolder, type FileTreesState,
} from '../../shared/filePins'
import ContextMenu from '../shared/ContextMenu'
import { normalizeActivityPath } from '../../shared/activityPath'

// Opening a workspace sets its root path optimistically in the renderer, but
// main only registers that path as an allowed root once the async workspace
// sync resolves. A read issued before then is rejected (it throws, rather than
// returning [] like a genuinely empty directory), so retry a few times to ride
// out that race instead of leaving the tree stuck empty until a manual reload.
const FS_READ_RETRIES = 5
const FS_READ_RETRY_DELAY_MS = 120

// -----------------------------------------------------------------------------
// Component
// -----------------------------------------------------------------------------

interface FileExplorerProps {
  rootPath: string
  activeFilePath?: string
  /** The workspace is a git repo: Unfiled says its things are not in git. */
  inRepo?: boolean
}

// One entry per on-screen row, top to bottom (root nodes + children of expanded
// folders). Backbone for keyboard navigation and shift-click range ordering.
interface FlatRow {
  path: string
  depth: number
  isDirectory: boolean
  opensResource?: boolean
  parentPath: string | null
  /** The tree the row is in: WORKSPACE_TREE, or a shown pin's folder path (Pinned Folders). */
  tree: string
}

/** The whole-workspace tree's key; a pinned folder's tree is keyed by the folder's path. */
const WORKSPACE_TREE = ''
const EMPTY_PATHS: Set<string> = new Set()
/** Keyboard navigation works on row keys, so a folder shown in two trees is two rows. */
const rowKey = (tree: string, path: string) => `${tree}\u0000${path}`
const splitRowKey = (key: string) => {
  const at = key.indexOf('\u0000')
  return { tree: key.slice(0, at), path: key.slice(at + 1) }
}

export const FileExplorer: React.FC<FileExplorerProps> = ({ rootPath, inRepo = false, activeFilePath }) => {
  const activeFileLocator = activeFilePath ? normalizeActivityPath(activeFilePath) : undefined
  const t = useT()
  const { win: hostWin } = useHostWindow()
  const showDotFiles = useSettingsStore((s) => s.fileExplorerShowDotFiles)
  const showModifiedTimes = useSettingsStore((s) => s.fileExplorerShowModifiedTimes)
  const setSetting = useSettingsStore((s) => s.setSetting)
  const isDotPath = useCallback((path: string) => {
    const root = rootPath.replace(/\/+$/, '')
    return path !== rootPath && path.slice(root.length + 1).split('/').some((part) => part.startsWith('.'))
  }, [rootPath])
  // Pinned folders, which are shown, and each tree's saved open state (Pinned Folders).
  const navLoaded = useNavStore((s) => s.loaded)
  const fileTrees = useNavStore((s) => fileTreesForRoot(s.nav, rootPath))
  const fileTreesRef = useRef(fileTrees)
  fileTreesRef.current = fileTrees
  const updateFileTrees = useCallback((fn: (state: FileTreesState) => FileTreesState) => {
    useNavStore.getState().updateFileTrees(rootPath, fn)
  }, [rootPath])
  const pinsShown = useMemo(() => shownPins(fileTrees).map((pin) => ({ ...pin, abs: absoluteInRoot(rootPath, pin.path) })), [fileTrees, rootPath])
  const pinsShownRef = useRef(pinsShown)
  pinsShownRef.current = pinsShown
  /** At least one pin on screen: pins on top, the workspace tree below them in the list. */
  const pinLayout = pinsShown.length > 0
  const [pinMenu, setPinMenu] = useState<{ x: number; y: number } | null>(null)
  const [pinDragOver, setPinDragOver] = useState<string | null>(null)
  // The workspace tree's own open state is saved with the workspace (REQ-010).
  const rootExpanded = fileTrees.workspace.open
  const setRootExpanded = useCallback((open: boolean) => {
    updateFileTrees((state) => setWorkspaceTreeOpen(state, open))
  }, [updateFileTrees])
  const [rootDragOver, setRootDragOver] = useState(false)
  const rootDragCounterRef = useRef(0)
  const [nodes, setNodes] = useState<FileTreeNodeType[]>([])
  const [isLoading, setIsLoading] = useState(false)
  // Expansion state is owned by the explorer (not each FileTreeNode) so this
  // component knows the tree's full visible structure — needed for keyboard
  // navigation (issue #268) and as the ordering source for shift-click ranges.
  //  - expandedByTree: per tree, the directory paths the user has expanded.
  //  - childrenCache: each loaded directory's children (one fsReadDir level),
  //    keyed by stable path so it survives root re-renders. Re-read on reload by
  //    refreshExpandedChildren so a move/create/delete reflects on-disk state
  //    instead of showing stale children (e.g. a moved file lingering as a copy).
  //  - loadingPaths: directories currently being read (drives the "…" spinner).
  // Each tree (the workspace tree, and each pin) has its own expanded set,
  // keyed by WORKSPACE_TREE or the pin's folder path.
  const [expandedByTree, setExpandedByTree] = useState<Map<string, Set<string>>>(new Map())
  const [childrenCache, setChildrenCache] = useState<Map<string, FileTreeNodeType[]>>(new Map())
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set())
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [rootCreating, setRootCreating] = useState<'file' | 'folder' | null>(null)
  const [rootCreateValue, setRootCreateValue] = useState('')
  const [createRequest, setCreateRequest] = useState<{ type: 'file' | 'folder'; targetDir: string; seq: number; tree: string } | null>(null)
  // Where the top-level create input is: the workspace folder, or a pin's folder.
  const [rootCreateDir, setRootCreateDir] = useState(rootPath)
  const [searchVisible, setSearchVisible] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const rootCreateInputRef = useRef<HTMLInputElement>(null)
  const lastSelectedPath = useRef<string | null>(null)
  const treeContainerRef = useRef<HTMLDivElement>(null)
  const [modifiedTimeTarget, setModifiedTimeTarget] = useState<HTMLElement | null>(null)
  const [modifiedTimeReload, setModifiedTimeReload] = useState(0)
  const cleanupRef = useRef<(() => void) | null>(null)
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rootPathRef = useRef(rootPath)
  const createSeqRef = useRef(0)
  const loadRetryTimerRef = useRef<number | null>(null)
  const loadSequenceRef = useRef(0)
  // Mirror of expandedByTree so the stable loadTree/refresh callbacks can read the
  // current set without taking it as a dependency (which would re-create the
  // fs-watch effect on every expand/collapse).
  // The authoritative expanded set, written SYNCHRONOUSLY by every expand /
  // collapse / prune below and mirrored into state through updateTreeExpanded.
  // A state mirror (effect- or render-time) lags React's batching: the
  // Explorer's initial load resolved while a "Reveal in file tree" expand was
  // still batched, read an empty set, and wiped the children the reveal had
  // just loaded (GAP-030, Phase 6 T-E-023). Readers that run between renders —
  // refreshExpandedChildren and its cache updaters — must use this ref.
  const expandedByTreeRef = useRef(expandedByTree)
  const treeExpanded = useCallback((tree: string) => expandedByTreeRef.current.get(tree) ?? EMPTY_PATHS, [])
  const updateTreeExpanded = useCallback((tree: string, next: Set<string>) => {
    const map = new Map(expandedByTreeRef.current).set(tree, next)
    expandedByTreeRef.current = map
    setExpandedByTree(map)
  }, [])
  // Every folder whose children must stay loaded: each tree's open folders, plus
  // the top of each shown, open pin.
  const liveDirs = useCallback(() => {
    const dirs = new Set<string>()
    for (const set of expandedByTreeRef.current.values()) for (const path of set) dirs.add(path)
    for (const pin of pinsShownRef.current) if (pin.open) dirs.add(pin.abs)
    return dirs
  }, [])
  // The tree the keyboard cursor and the last click are in.
  const cursorTreeRef = useRef(WORKSPACE_TREE)

  const selectedWorkspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const joined = useAppStore(s => isJoinedRecord(s.workspaces.find(workspace => workspace.id === s.selectedWorkspaceId)))
  const showFolderTools = !!rootPath && (isLocalLocator(rootPath) || joined)
  const workspaceGenerationRef = useRef(0)

  // Artifacts and extension items: one entry each, wherever their folder is.
  // Those not in a workspace folder yet are listed in Unfiled, above the tree.
  const { things, byPath: existingThingsByPath } = useWorkspaceThings(selectedWorkspaceId, rootPath)
  const registered = useWorkspaceFolderTools(selectedWorkspaceId, showFolderTools)
  const { unfiled, byPath: thingsByPath } = useMemo(() => {
    const native = thingsByPlace(rootPath, registered)
    const result = thingsByPlace(rootPath, [...things, ...native.unfiled])
    if (!showFolderTools) return result
    for (const entries of [nodes, ...childrenCache.values()]) {
      for (const node of entries) {
        if (!node.folderTool || result.byPath.has(node.path)) continue
        const folder = layoutFilePath(node.path, rootPath)
        const known = native.byPath.get(node.path) ?? native.byPath.get(thingPath(rootPath, folder))
        if (known && !known.filed) continue
        result.byPath.set(node.path, known?.kind === node.folderTool.kind ? known : {
          kind: node.folderTool.kind, name: node.folderTool.name ?? node.name,
          id: node.path, folder, filed: true, missing: false,
        })
      }
    }
    return result
  }, [rootPath, registered, things, showFolderTools, nodes, childrenCache])
  const thingActions = useThingActions(selectedWorkspaceId, rootPath)
  const unfiledOpen = !useIsCollapsed(unfiledKey(rootPath))

  useEffect(() => {
    workspaceGenerationRef.current++
    setNodes([])
    setLoadingPaths(new Set())
    setSelectedPaths(new Set())
    lastSelectedPath.current = null
    setRootCreating(null)
    setRootCreateDir(rootPath)
    setRootCreateValue('')
    setCreateRequest(null)
    setRootDragOver(false)
    rootDragCounterRef.current = 0
    cursorTreeRef.current = WORKSPACE_TREE
    // Open folders come back as they were saved (REQ-010).
    const saved = fileTreesForRoot(useNavStore.getState().nav, rootPath)
    const restored = new Map<string, Set<string>>([[WORKSPACE_TREE, new Set(saved.workspace.expanded.map((rel) => absoluteInRoot(rootPath, rel)))]])
    for (const pin of saved.pins) {
      restored.set(absoluteInRoot(rootPath, pin.path), new Set(pin.expanded.map((rel) => absoluteInRoot(rootPath, rel))))
    }
    expandedByTreeRef.current = restored
    setExpandedByTree(restored)
    setChildrenCache(new Map())
    setSearchQuery('')
  }, [rootPath, selectedWorkspaceId, navLoaded])

  // Save each tree's open folders with the workspace once the saved state has
  // loaded (saving earlier would overwrite it).
  useEffect(() => {
    if (!navLoaded || !rootPath) return
    updateFileTrees((state) => {
      const rel = (set: Set<string>) => [...set].map((path) => relativeToRoot(rootPath, path)).filter((path): path is string => path !== null)
      let next = setTreeExpanded(state, { kind: 'workspace' }, rel(expandedByTree.get(WORKSPACE_TREE) ?? EMPTY_PATHS))
      for (const pin of state.pins) {
        const set = expandedByTree.get(absoluteInRoot(rootPath, pin.path))
        if (set) next = setTreeExpanded(next, { kind: 'pin', path: pin.path }, rel(set))
      }
      return next
    })
  }, [expandedByTree, navLoaded, rootPath, updateFileTrees])


  // Git decorations come from the single per-workspace gitStatusStore (one
  // fsWatch + focus + branch-update loop shared with the Search view and Source
  // Control), not a per-Explorer fetch. The store owns the git tint snapshot so
  // the Explorer can no longer disagree with the other git surfaces.
  const gitTree = useGitTreeFor(rootPath)

  const createTerminal = useAppStore((s) => s.createTerminal)
  const removeWorkspace = useAppStore((s) => s.removeWorkspace)

  const openSearch = useCallback(() => {
    setSearchVisible(true)
    setTimeout(() => searchInputRef.current?.focus(), 0)
  }, [])

  // ---------------------------------------------------------------------------
  // Name filter (inline Explorer search) — see the comment on `filter` below.
  // ---------------------------------------------------------------------------
  const filterQuery = searchQuery.trim().toLowerCase()
  const isFiltering = filterQuery.length > 0

  // Name-only filter over the *already-loaded* model (childrenCache). VS Code
  // "filter on type": a node shows when its own name matches the query, when it
  // is an ancestor of a match, or when it is any descendant under a folder that
  // itself matches. We never eagerly read the whole tree — only loaded folders
  // can be filtered (matches inside unopened folders won't appear until opened).
  //
  // We compute two things in one walk:
  //  - `visible`: the set of paths to render (passed down as a predicate).
  //  - `forceExpand`: ancestors of matches, force-expanded while filtering so the
  //    matches are actually on screen even if the user hadn't opened them.
  const filter = useMemo(() => {
    if (!isFiltering && showDotFiles) return null
    const visible = new Set<string>()
    const forceExpand = new Set<string>()

    // Returns true if `node` (or any visible descendant) should be shown.
    // `underMatch` is true when an ancestor folder already matched — then every
    // descendant is shown wholesale.
    const walk = (node: FileTreeNodeType, underMatch: boolean): boolean => {
      if (!showDotFiles && node.name.startsWith('.')) return false
      const displayName = thingsByPath.get(node.path)?.name ?? node.name
      const selfMatch = isFiltering && (displayName.toLowerCase().includes(filterQuery) || node.name.toLowerCase().includes(filterQuery))
      const kids = node.isDirectory ? (childrenCache.get(node.path) ?? []) : []
      let descendantVisible = false
      const propagateMatch = underMatch || selfMatch
      for (const child of kids) {
        if (walk(child, propagateMatch)) descendantVisible = true
      }
      const show = !isFiltering || selfMatch || underMatch || descendantVisible
      if (show) {
        visible.add(node.path)
        // Force-expand a folder when one of its descendants matched (so the match
        // is reachable). A folder that only matches by its own name stays as the
        // user left it.
        if (isFiltering && node.isDirectory && (descendantVisible || underMatch)) forceExpand.add(node.path)
      }
      return show
    }

    for (const n of nodes) walk(n, false)
    // Filter Files filters every tree on screen (REQ-016): each pin from its own top.
    for (const pin of pinsShown) for (const n of childrenCache.get(pin.abs) ?? []) walk(n, false)
    return { visible, forceExpand }
  }, [isFiltering, filterQuery, nodes, childrenCache, showDotFiles, pinsShown, thingsByPath])

  // Effective expansion: while filtering, union the user's expansion with the
  // ancestors of matches so matches are visible without permanently mutating
  // expandedByTree (clearing the filter restores the user's own expansion).
  const effectiveByTree = useMemo(() => {
    const out = new Map<string, Set<string>>()
    for (const tree of [WORKSPACE_TREE, ...pinsShown.map((pin) => pin.abs)]) {
      const own = expandedByTree.get(tree) ?? EMPTY_PATHS
      if (!filter) { out.set(tree, own); continue }
      const merged = new Set(own)
      for (const p of filter.forceExpand) merged.add(p)
      out.set(tree, merged)
    }
    return out
  }, [filter, expandedByTree, pinsShown])
  const effectiveExpanded = effectiveByTree.get(WORKSPACE_TREE) ?? EMPTY_PATHS
  const pinOpenOf = useCallback((pinPath: string) => {
    const pin = pinsShown.find((item) => item.abs === pinPath)
    return !!pin && (pin.open || isFiltering)
  }, [pinsShown, isFiltering])

  const isPathVisible = useMemo(
    () => (filter ? (path: string) => filter.visible.has(path) : undefined),
    [filter],
  )

  // Unfiled, as tree nodes (each the folder of its thing, under .cooperate/), filtered by name like the tree.
  const unfiledNodes = useMemo<FileTreeNodeType[]>(() => unfiled
    .filter((thing) => !isFiltering || thing.name.toLowerCase().includes(filterQuery))
    .map((thing) => {
      const path = thingPath(rootPath, thing.folder)
      return { name: path.slice(path.lastIndexOf('/') + 1), path, isDirectory: true, isExpanded: false, children: [], fileExtension: '' }
    }), [unfiled, isFiltering, filterQuery, rootPath])
  // Inside a thing's shown contents, dot entries follow the Files setting.
  const isUnfiledPathVisible = useCallback((path: string) => thingsByPath.has(path) || showDotFiles || !path.slice(path.lastIndexOf('/') + 1).startsWith('.'), [thingsByPath, showDotFiles])

  useEffect(() => {
    if (showDotFiles) return
    setSelectedPaths((prev) => {
      const next = new Set([...prev].filter((path) => !isDotPath(path)))
      return next.size === prev.size ? prev : next
    })
    if (lastSelectedPath.current && isDotPath(lastSelectedPath.current)) lastSelectedPath.current = null
  }, [showDotFiles, isDotPath])

  // Flat, top-to-bottom list of every visible row: root nodes plus the children
  // of each expanded folder. Drives keyboard navigation and shift-click ranges.
  // Uses effectiveExpanded (filter-aware) and skips rows hidden by the filter so
  // keyboard nav matches exactly what's on screen.
  const effectiveRootExpanded = rootExpanded || isFiltering
  useEffect(() => {
    // Clearing a filter can restore a collapsed root after a descendant was
    // selected in the temporary filtered view. Never leave that hidden target
    // selected: creation and keyboard navigation should resume at root.
    if (effectiveRootExpanded || cursorTreeRef.current !== WORKSPACE_TREE) return
    setSelectedPaths((prev) => prev.size > 0 && !prev.has(rootPath) ? new Set([rootPath]) : prev)
    lastSelectedPath.current = rootPath
  }, [effectiveRootExpanded, rootPath])
  const flatRows = useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = []
    const walk = (list: FileTreeNodeType[], depth: number, parentPath: string | null, visible: (path: string) => boolean, tree: string) => {
      const expandedSet = effectiveByTree.get(tree) ?? EMPTY_PATHS
      for (const n of list) {
        if (!visible(n.path)) continue
        // A thing's folder is one entry (opened like a file) until its contents are shown.
        const expanded = n.isDirectory && expandedSet.has(n.path)
        const thing = thingsByPath.get(n.path)
        out.push({ path: n.path, depth, isDirectory: n.isDirectory && (!thing || expanded), opensResource: !!thing && isFolderTool(thing), parentPath, tree })
        if (expanded) {
          const kids = childrenCache.get(n.path)
          if (kids) walk(kids, depth + 1, n.path, visible, tree)
        }
      }
    }
    const inFilter = (path: string) => !filter || filter.visible.has(path)
    if (unfiledOpen) walk(unfiledNodes, 1, null, isUnfiledPathVisible, WORKSPACE_TREE)
    // Shown pins first, in pin order, then the workspace tree (REQ-003).
    for (const pin of pinsShown) {
      out.push({ path: pin.abs, depth: 0, isDirectory: true, parentPath: null, tree: pin.abs })
      if (pin.open || isFiltering) walk(childrenCache.get(pin.abs) ?? [], 1, pin.abs, inFilter, pin.abs)
    }
    out.push({ path: rootPath, depth: 0, isDirectory: true, parentPath: null, tree: WORKSPACE_TREE })
    if (effectiveRootExpanded) walk(nodes, 1, rootPath, inFilter, WORKSPACE_TREE)
    return out
  }, [nodes, effectiveByTree, childrenCache, filter, rootPath, effectiveRootExpanded, thingsByPath, unfiledOpen, unfiledNodes, isUnfiledPathVisible, pinsShown, isFiltering])

  const timestampRows = useMemo<ItemTimeRow[]>(() => {
    if (!showModifiedTimes) return []
    const rows = new Map<string, ItemTimeRow>()
    for (const { path } of flatRows) {
      const thing = thingsByPath.get(path)
      if (!thing || thing.missing || rows.has(path)) continue
      const targetPath = thing.artifact ? thingPath(path, ARTIFACT_FILE[thing.artifact.kind]) : path
      rows.set(path, { row: path, target: { path: targetPath, kind: thing.kind } })
    }
    return [...rows.values()]
  }, [showModifiedTimes, flatRows, thingsByPath])
  const itemModifiedTimes = useItemModifiedTimes(rootPath, selectedWorkspaceId, timestampRows, showModifiedTimes, modifiedTimeReload)

  // A path shown in two trees maps to its first row.
  const flatIndexByPath = useMemo(() => {
    const map = new Map<string, number>()
    flatRows.forEach((r, i) => { if (!map.has(r.path)) map.set(r.path, i) })
    return map
  }, [flatRows])

  // ---------------------------------------------------------------------------
  // Expansion controls (lifted out of FileTreeNode)
  // ---------------------------------------------------------------------------

  // Lazily read a directory's children into the cache (one fsReadDir level).
  const readingRef = useRef(new Set<string>())
  const ensureChildrenLoaded = useCallback(async (path: string) => {
    if (!window.electronAPI || childrenCache.has(path) || readingRef.current.has(path)) return
    const generation = workspaceGenerationRef.current
    readingRef.current.add(path)
    setLoadingPaths((s) => new Set(s).add(path))
    try {
      await awaitWorkspaceSync()
      if (generation !== workspaceGenerationRef.current) return
      const entries = await window.electronAPI.fsReadDir(path, selectedWorkspaceId, showFolderTools)
      if (generation !== workspaceGenerationRef.current) return
      setChildrenCache((prev) => prev.has(path) ? prev : new Map(prev).set(path, entries))
    } catch {
      if (generation !== workspaceGenerationRef.current) return
      // Cache an empty array so an unreadable folder doesn't retry-loop.
      setChildrenCache((prev) => prev.has(path) ? prev : new Map(prev).set(path, []))
    } finally {
      readingRef.current.delete(path)
      if (generation === workspaceGenerationRef.current) setLoadingPaths((s) => {
        const n = new Set(s)
        n.delete(path)
        return n
      })
    }
  }, [childrenCache, selectedWorkspaceId, showFolderTools])

  const setPinTreeOpen = useCallback((pinPath: string, open: boolean) => {
    const rel = relativeToRoot(rootPath, pinPath)
    if (rel) updateFileTrees((state) => setPinOpen(state, rel, open))
  }, [rootPath, updateFileTrees])

  const expand = useCallback(async (path: string, tree: string = WORKSPACE_TREE) => {
    if (tree === WORKSPACE_TREE && path === rootPath) {
      setRootExpanded(true)
      return
    }
    if (tree !== WORKSPACE_TREE && path === tree) {
      setPinTreeOpen(path, true)
      await ensureChildrenLoaded(path)
      return
    }
    const set = treeExpanded(tree)
    if (!set.has(path)) updateTreeExpanded(tree, new Set(set).add(path))
    await ensureChildrenLoaded(path)
  }, [ensureChildrenLoaded, updateTreeExpanded, treeExpanded, rootPath, setRootExpanded, setPinTreeOpen])

  const collapse = useCallback((path: string, tree: string = WORKSPACE_TREE) => {
    const top = tree === WORKSPACE_TREE ? path === rootPath : path === tree
    if (top) {
      if (tree === WORKSPACE_TREE) setRootExpanded(false)
      else setPinTreeOpen(path, false)
      setRootCreating(null)
      setCreateRequest(null)
      // A selection inside the closed tree moves to its top row.
      if (cursorTreeRef.current === tree) {
        setSelectedPaths((prev) => prev.size > 0 ? new Set([path]) : prev)
        lastSelectedPath.current = path
      }
      return
    }
    const set = treeExpanded(tree)
    if (!set.has(path)) return
    const n = new Set(set)
    n.delete(path)
    updateTreeExpanded(tree, n)
  }, [updateTreeExpanded, treeExpanded, rootPath, setRootExpanded, setPinTreeOpen])

  const isRowExpanded = useCallback((path: string, tree: string) => {
    if (tree === WORKSPACE_TREE && path === rootPath) return effectiveRootExpanded
    if (tree !== WORKSPACE_TREE && path === tree) return pinOpenOf(path)
    return (effectiveByTree.get(tree) ?? EMPTY_PATHS).has(path)
  }, [rootPath, effectiveRootExpanded, pinOpenOf, effectiveByTree])

  // A click toggles the tree's own expansion (a folder only opened by the filter opens for real).
  const toggleExpand = useCallback((path: string, tree: string = WORKSPACE_TREE) => {
    const top = tree === WORKSPACE_TREE ? path === rootPath : path === tree
    if (top ? isRowExpanded(path, tree) : treeExpanded(tree).has(path)) collapse(path, tree)
    else void expand(path, tree)
  }, [isRowExpanded, treeExpanded, expand, collapse, rootPath])

  // Re-read the children of every currently-expanded folder from disk and prune
  // any expanded paths that no longer exist. Called after a (re)load so reloads,
  // fs-watch events, and create/move/delete reflect on-disk state. Expansion
  // itself is preserved across reloads (only vanished paths are dropped). Reads
  // the expanded sets via a ref so this callback stays stable for loadTree.
  // GAP-030 (Phase 6 T-E-023): the Explorer mounts late when "Reveal in file
  // tree" shows it, so its initial `loadTree` is in flight while the reveal
  // expands `docs` and `docs/deep`. This refresh must never discard the
  // children of a folder that is expanded by the time its cache write lands —
  // otherwise the revealed rows vanish and the reveal is never retried. Both
  // cache updaters below read the live set (liveDirs) at updater time for that reason.
  const refreshExpandedChildren = useCallback(async (sequence: number) => {
    if (!window.electronAPI) return
    const generation = workspaceGenerationRef.current
    const paths = [...liveDirs()]
    await awaitWorkspaceSync()
    if (generation !== workspaceGenerationRef.current || sequence !== loadSequenceRef.current) return
    if (paths.length === 0) {
      // Nothing expanded → drop stale cache so a later expand reads fresh, but
      // keep any folder that became expanded while this ran.
      setChildrenCache((prev) => {
        if (prev.size === 0) return prev
        const keep = new Map<string, FileTreeNodeType[]>()
        for (const p of liveDirs()) {
          const kids = prev.get(p)
          if (kids) keep.set(p, kids)
        }
        return keep
      })
      return
    }
    const results = await Promise.all(
      paths.map(async (p) => {
        try {
          return [p, await window.electronAPI!.fsReadDir(p, selectedWorkspaceId, showFolderTools)] as const
        } catch {
          return [p, null] as const // null = path gone / unreadable
        }
      }),
    )
    if (generation !== workspaceGenerationRef.current || sequence !== loadSequenceRef.current) return
    // Rebuild the cache from the expanded set only; collapsed folders re-read on
    // next expand. Orphaned entries (parent pruned) are simply not walked. A
    // folder expanded (and loaded) while the reads were in flight keeps its
    // children rather than being dropped for not being in `results`.
    setChildrenCache((prev) => {
      const next = new Map<string, FileTreeNodeType[]>()
      for (const [p, kids] of results) {
        if (kids) next.set(p, kids)
      }
      for (const p of liveDirs()) {
        if (next.has(p)) continue
        const kids = prev.get(p)
        if (kids) next.set(p, kids)
      }
      return next
    })
    // Folders that vanished close in every tree. A pinned folder that vanished
    // keeps its pin (Pinned Folders REQ-012).
    const gone = new Set(results.filter(([, kids]) => kids === null).map(([p]) => p))
    if (gone.size > 0) {
      for (const [tree, set] of expandedByTreeRef.current) {
        if (![...set].some((p) => gone.has(p))) continue
        updateTreeExpanded(tree, new Set([...set].filter((p) => !gone.has(p))))
      }
    }
  }, [selectedWorkspaceId, updateTreeExpanded, liveDirs, showFolderTools])

  // ---------------------------------------------------------------------------
  // Load tree
  // ---------------------------------------------------------------------------

  const loadTree = useCallback(async (dirPath: string, attempt = 0) => {
    if (!window.electronAPI || dirPath !== rootPathRef.current) return
    const generation = workspaceGenerationRef.current
    const sequence = ++loadSequenceRef.current

    setIsLoading(true)
    try {
      await awaitWorkspaceSync()
      if (generation !== workspaceGenerationRef.current || sequence !== loadSequenceRef.current || dirPath !== rootPathRef.current) return
      const entries = await window.electronAPI.fsReadDir(dirPath, selectedWorkspaceId, showFolderTools)
      if (generation !== workspaceGenerationRef.current || sequence !== loadSequenceRef.current) return

      // Git decorations are owned by gitStatusStore (see useGitTreeFor above);
      // loadTree only refreshes the on-disk file structure now.
      setNodes(entries)
      // Re-read every expanded folder so the refreshed root read propagates the
      // whole way down the tree (and prune folders that vanished on disk).
      setIsLoading(false)
      await refreshExpandedChildren(sequence)
    } catch (err) {
      if (generation !== workspaceGenerationRef.current || sequence !== loadSequenceRef.current) return
      // The read was rejected (e.g. the root path isn't registered as an allowed
      // root in main yet — see FS_READ_RETRIES note). Retry a few times before
      // giving up, but bail if the root changed underneath us in the meantime.
      if (attempt < FS_READ_RETRIES && rootPathRef.current === dirPath) {
        loadRetryTimerRef.current = window.setTimeout(
          () => loadTree(dirPath, attempt + 1),
          FS_READ_RETRY_DELAY_MS,
        )
        return
      }
      log.warn('[file-explorer] Load tree failed:', untaggedError(err))
      setNodes([])
      setIsLoading(false)
    }
  }, [refreshExpandedChildren, selectedWorkspaceId, showFolderTools])

  // ---------------------------------------------------------------------------
  // Watch for filesystem changes
  // ---------------------------------------------------------------------------

  useEffect(() => {
    rootPathRef.current = rootPath

    // Clean up previous watcher
    if (cleanupRef.current) {
      cleanupRef.current()
      cleanupRef.current = null
    }

    // Cancel any in-flight load retry from a previous root.
    if (loadRetryTimerRef.current !== null) {
      window.clearTimeout(loadRetryTimerRef.current)
      loadRetryTimerRef.current = null
    }

    if (!rootPath || !window.electronAPI) return

    // Initial load
    loadTree(rootPath)

    // Watch via the shared refcounted manager (one underlying watcher per root,
    // multiplexed) so the Explorer and the Search view's git-tree watcher don't
    // tear down each other's subscription. Coalesce bursts (e.g. a build writing
    // many files) with a short trailing debounce.
    const scheduleReload = () => {
      if (rootPathRef.current !== rootPath) return
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current)
      reloadTimerRef.current = setTimeout(() => {
        reloadTimerRef.current = null
        if (rootPathRef.current === rootPath) loadTree(rootPath)
      }, 150)
    }
    const releaseWatch = watchFsRoot(rootPath, scheduleReload, selectedWorkspaceId)
    // Reconcile periodically as a fallback when the native watcher cannot start
    // or misses an event (including while it is still being established).
    let reconciling = false
    const reconcileTimer = window.setInterval(() => {
      if (reconciling || rootPathRef.current !== rootPath || hostWin.document.visibilityState === 'hidden') return
      reconciling = true
      void loadTree(rootPath).finally(() => { reconciling = false })
    }, 1000)

    // Reload when the exclusions list changes so hidden/shown folders update
    // without a relaunch.
    let exclusions = JSON.stringify(workspaceConfigFor(selectedWorkspaceId).files.excluded)
    const unsubscribeSettings = window.electronAPI.onWorkspaceConfigChanged(({ workspaceId, config }) => {
      if (workspaceId !== selectedWorkspaceId || rootPathRef.current !== rootPath) return
      const next = JSON.stringify(config.files.excluded)
      if (next === exclusions) return
      exclusions = next
      loadTree(rootPath)
    })

    cleanupRef.current = () => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current)
        reloadTimerRef.current = null
      }
      window.clearInterval(reconcileTimer)
      releaseWatch()
      unsubscribeSettings()
    }

    return () => {
      if (cleanupRef.current) {
        cleanupRef.current()
        cleanupRef.current = null
      }
      if (loadRetryTimerRef.current !== null) {
        window.clearTimeout(loadRetryTimerRef.current)
        loadRetryTimerRef.current = null
      }
    }
  }, [rootPath, loadTree, selectedWorkspaceId, hostWin, navLoaded])

  // A pin that appears (pinned here or in another window) gets its saved open
  // folders, and an open pin its contents.
  useEffect(() => {
    for (const pin of pinsShown) {
      if (!expandedByTreeRef.current.has(pin.abs)) {
        const saved = new Set(pin.expanded.map((rel) => absoluteInRoot(rootPath, rel)))
        updateTreeExpanded(pin.abs, saved)
        for (const dir of saved) void ensureChildrenLoaded(dir)
      }
      if (pin.open || isFiltering) void ensureChildrenLoaded(pin.abs)
    }
  }, [pinsShown, rootPath, isFiltering, updateTreeExpanded, ensureChildrenLoaded])

  // An item or an artifact moved by something other than this tree (Move…, a rename that
  // takes its folder along, the agent) may not stir the file watcher where it landed: when the
  // folders the things live in change, read the tree again.
  const thingFolders = useMemo(() => [...existingThingsByPath.keys(), ...registered.map(thing => thing.folder)].sort().join('\n'), [existingThingsByPath, registered])
  const seenThingFolders = useRef(thingFolders)
  useEffect(() => {
    if (seenThingFolders.current === thingFolders) return
    seenThingFolders.current = thingFolders
    if (rootPath) loadTree(rootPath)
  }, [thingFolders, rootPath, loadTree])

  useEffect(() => {
    const clearDrag = () => {
      rootDragCounterRef.current = 0
      setRootDragOver(false)
      setPinDragOver(null)
    }
    hostWin.addEventListener('dragend', clearDrag)
    hostWin.addEventListener('drop', clearDrag)
    return () => {
      hostWin.removeEventListener('dragend', clearDrag)
      hostWin.removeEventListener('drop', clearDrag)
    }
  }, [hostWin])

  // Inline Explorer search is a lightweight name-only tree filter ("filter on
  // type"). Full content search now lives in the dedicated Search view.

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------

  const handleSelect = useCallback(
    (path: string, meta: { shift?: boolean; cmd?: boolean }, tree: string = WORKSPACE_TREE) => {
      cursorTreeRef.current = tree
      // Shift-range needs the paths in their actual on-screen order. flatRows is
      // exactly that — every visible row, top to bottom, including the children
      // of expanded folders.
      const order = flatRows.filter((r) => r.path !== rootPath).map((r) => r.path)
      setSelectedPaths((prev) => {
        if (path === rootPath) {
          lastSelectedPath.current = rootPath
          return new Set([rootPath])
        }
        const entries = new Set([...prev].filter((p) => p !== rootPath))
        if (meta.cmd) {
          // Toggle individual selection
          const next = new Set(entries)
          if (next.has(path)) {
            next.delete(path)
          } else {
            next.add(path)
          }
          lastSelectedPath.current = path
          return next
        }
        if (meta.shift && lastSelectedPath.current) {
          // Range selection across the visible rows (anchor → clicked).
          const startIdx = order.indexOf(lastSelectedPath.current)
          const endIdx = order.indexOf(path)
          if (startIdx !== -1 && endIdx !== -1) {
            const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx]
            const next = new Set(entries)
            for (let i = lo; i <= hi; i++) {
              next.add(order[i])
            }
            // Keep the anchor where it was so a second shift-click re-ranges
            // from the same origin (matches Finder/VS Code behavior).
            return next
          }
        }
        // Plain click — select only this
        lastSelectedPath.current = path
        return new Set([path])
      })
      // Move keyboard focus into the tree so Delete/Backspace is handled here.
      // The rows are draggable <div>s, which don't reliably take focus on click,
      // so focus the (tabbable) scroll container explicitly. preventScroll keeps
      // the list from jumping when a row deep in the tree is clicked.
      treeContainerRef.current?.focus({ preventScroll: true })
    },
    [flatRows, rootPath],
  )

  // Move the keyboard cursor to a single row: select it and scroll it into view.
  const moveCursorTo = useCallback((path: string, tree: string = WORKSPACE_TREE, fromKeyboard = false) => {
    cursorTreeRef.current = tree
    setSelectedPaths(new Set([path]))
    lastSelectedPath.current = path
    requestAnimationFrame(() => {
      const container = treeContainerRef.current
      const selector = `[data-filepath="${CSS.escape(path)}"]`
      const treeSelector = tree === WORKSPACE_TREE ? '[data-explorer-workspace-tree]' : `[data-file-tree="${CSS.escape(tree)}"]`
      const row = container?.querySelector<HTMLElement>(`${treeSelector} ${selector}`) ?? container?.querySelector<HTMLElement>(selector)
      row?.scrollIntoView({ block: 'nearest' })
      if (showModifiedTimes) setModifiedTimeTarget(fromKeyboard && row?.hasAttribute('aria-description') ? row : null)
    })
  }, [showModifiedTimes])

  // Workspace search "Reveal in file tree": open each folder down to the file,
  // then select it. The request outlives a hidden sidebar, which mounts this late.
  const fileTreeReveal = useUIStore((s) => s.fileTreeReveal)
  useEffect(() => {
    const root = rootPath.replace(/[\\/]+$/, '')
    const path = fileTreeReveal?.path
    if (!path || !isLocatorUnderRoot(path, rootPath)) return
    const relative = path.slice(root.length).replace(/^[\\/]+/, '')
    if (!relative) {
      moveCursorTo(rootPath)
      useUIStore.getState().revealInFileTree(null)
      return
    }
    let cancelled = false
    void (async () => {
      // Reveal inside the deepest shown pin that holds the path, else in the workspace tree.
      const pin = pinsShownRef.current
        .filter((item) => isLocatorUnderRoot(path, item.abs) && path !== item.abs)
        .sort((a, b) => b.abs.length - a.abs.length)[0]
      const tree = pin ? pin.abs : WORKSPACE_TREE
      const top = pin ? pin.abs.replace(/[\\/]+$/, '') : root
      if (pin) await expand(pin.abs, pin.abs)
      else setRootExpanded(true)
      const parts = path.slice(top.length).replace(/^[\\/]+/, '').split(/[\\/]+/)
      if (relative.split(/[\\/]+/).some((part) => part.startsWith('.'))) {
        useSettingsStore.getState().setSetting('fileExplorerShowDotFiles', true)
      }
      let folder = top
      const separator = rootPath.includes('\\') ? '\\' : '/'
      for (const part of parts.slice(0, -1)) {
        folder = `${folder}${separator}${part}`
        await expand(folder, tree)
        if (cancelled) return
      }
      moveCursorTo(path, tree)
      useUIStore.getState().revealInFileTree(null)
    })()
    return () => { cancelled = true }
    // `expand` changes identity as folders load; the request alone drives this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileTreeReveal, rootPath])

  const handleFileOpen = useCallback(
    (filePaths: string[], mode?: OpenWhere | 'dock') => {
      const paths = [...new Set(filePaths)].filter(path => {
        const row = flatRows.find(candidate => candidate.path === path)
        return path !== rootPath && (!row?.isDirectory || row.opensResource)
      })
      // An artifact or an item opens itself; the rest are files.
      for (const path of paths) {
        const thing = thingsByPath.get(path)
        if (thing) thingActions.open(thing, mode === 'dock' ? 'tab' : mode ?? 'auto')
      }
      const files = paths.filter((path) => !thingsByPath.has(path))
      if (files.length === 0) return
      void openExplorerFiles(selectedWorkspaceId, files, mode)
    },
    [selectedWorkspaceId, flatRows, rootPath, thingsByPath, thingActions],
  )

  const handleReload = useCallback(() => {
    setModifiedTimeReload(value => value + 1)
    if (rootPath) loadTree(rootPath)
  }, [rootPath, loadTree])

  // Delete one or many paths in a single confirm (used by both the
  // Backspace / Delete keyboard shortcut and the right-click menu, so a
  // multi-selection is removed all at once rather than one file per action).
  const deletePaths = useCallback(async (paths: string[]) => {
    paths = paths.filter((p) => p !== rootPath)
    // An artifact or an item is deleted as itself, after its own confirmation, never as a raw
    // folder; one picked among other files is left alone.
    const things = paths.map((p) => thingsByPath.get(p)).filter((thing): thing is Thing => !!thing)
    if (things.length === 1 && paths.length === 1) { await thingActions.remove(things[0]); return }
    paths = paths.filter((p) => !thingsByPath.has(p))
    if (!window.electronAPI || paths.length === 0) return
    const message = paths.length === 1
      ? t('workspace:fileExplorer.delete.confirmOne', { name: pathDisplayName(paths[0]) })
      : t('workspace:fileExplorer.delete.confirmMany', { count: paths.length })
    if (!hostWin.confirm(message)) return
    for (const p of paths) {
      try {
        await window.electronAPI.fsDelete(p, selectedWorkspaceId)
      } catch (err) {
        console.error('[file-explorer] Failed to delete entry:', untaggedError(err))
      }
    }
    setSelectedPaths(new Set())
    handleReload()
  }, [handleReload, selectedWorkspaceId, rootPath, t, hostWin, thingsByPath, thingActions])

  // How the tree's rows reach the artifacts and items in it.
  const relativeOf = useCallback((dir: string) => {
    const root = rootPath.replace(/\/+$/, '')
    return dir === rootPath || dir === root ? '' : dir.slice(root.length + 1)
  }, [rootPath])
  const makeThingHost = useCallback((tree: string): ThingTreeHost => ({
    at: (path) => thingsByPath.get(path),
    open: (thing, where) => thingActions.open(thing, where),
    menu: (thing, path) => {
      void thingActions.menu(thing, {
        shown: treeExpanded(tree).has(path),
        show: () => { void expand(path, tree) },
        hide: () => collapse(path, tree),
        refreshFiles: handleReload,
      })
    },
    dropInto: async (paths, dir) => {
      const taken: string[] = []
      const names = (dir === rootPath ? nodes : childrenCache.get(dir) ?? []).map((node) => node.name)
      for (const path of paths) {
        const thing = thingsByPath.get(path)
        if (!thing || path === dir) continue
        taken.push(path)
        if (isFolderTool(thing)) continue
        if (await thingActions.moveInto(thing, relativeOf(dir), names)) names.push(path.slice(path.lastIndexOf('/') + 1))
      }
      if (taken.length) handleReload()
      return taken
    },
  }), [thingsByPath, thingActions, expand, collapse, treeExpanded, rootPath, nodes, childrenCache, relativeOf, handleReload])
  const thingHost = useMemo(() => makeThingHost(WORKSPACE_TREE), [makeThingHost])
  const pinThingHosts = useMemo(() => new Map(pinsShown.map((pin) => [pin.abs, makeThingHost(pin.abs)] as const)), [pinsShown, makeThingHost])

  const handleTreeKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    // Inline rename/create inputs handle their own keys.
    if (e.target instanceof HTMLInputElement) return
    // Unfiled is a disclosure, not a file. Do not apply Delete or Enter to
    // an old selection when the header has focus. ArrowDown enters the tree.
    if ((e.target as HTMLElement).hasAttribute('data-unfiled-header')) {
      if (e.key === 'ArrowDown' && flatRows.length) {
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        moveCursorTo(flatRows[0].path, flatRows[0].tree, true)
      }
      return
    }
    if (e.key === 'Escape' && modifiedTimeTarget) {
      setModifiedTimeTarget(null)
      return
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedPaths.size > 0) {
      e.preventDefault()
      // A pin's top row is not deleted from the pin (Pinned Folders REQ-007).
      const paths = [...selectedPaths].filter((path) => path !== cursorTreeRef.current)
      if (paths.length > 0) void deletePaths(paths)
      return
    }

    // VS Code-style tree navigation (issue #268). Only plain (unmodified) arrow/
    // Enter keys act here — Cmd+Arrow (canvas navigate) and Shift+Arrow (canvas
    // pan) are claimed by the global capture-phase handler before they reach us,
    // and bailing on any modifier keeps the explorer from ever stealing them.
    // Return opens a multi-selection; Option-Return opens as tabs.
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey && (selectedPaths.size > 1 || e.altKey) && selectedPaths.size > 0) {
      e.preventDefault()
      handleFileOpen([...selectedPaths], e.altKey ? 'tab' : 'auto')
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    if (!isNavKey(e.key)) return

    // Rows are keyed by tree, so a folder shown in a pin and in the workspace
    // tree is two rows; the cursor stays in the tree it is in.
    const navRows = flatRows.map((r) => ({
      path: rowKey(r.tree, r.path),
      depth: r.depth,
      isDirectory: r.isDirectory,
      opensResource: r.opensResource,
      parentPath: r.parentPath === null ? null : rowKey(r.tree, r.parentPath),
    }))
    const activePath = selectedPaths.size === 1 ? [...selectedPaths][0] : null
    const activeRow = activePath === null ? undefined
      : flatRows.find((r) => r.path === activePath && r.tree === cursorTreeRef.current) ?? flatRows.find((r) => r.path === activePath)
    const keyed = resolveTreeNavAction(e.key, navRows, activeRow ? rowKey(activeRow.tree, activeRow.path) : null, (k) => {
      const { tree, path } = splitRowKey(k)
      return isRowExpanded(path, tree)
    })
    const target = keyed ? splitRowKey(keyed.path) : null
    const action = keyed && target ? { ...keyed, path: target.path } : null
    if (!action || !target) {
      // Still swallow the key (e.g. Right on a file) so the scroll container
      // doesn't scroll instead.
      if (flatRows.length > 0) e.preventDefault()
      return
    }
    e.preventDefault()
    switch (action.type) {
      case 'move': moveCursorTo(action.path, target.tree, true); break
      case 'expand': void expand(action.path, target.tree); break
      case 'collapse': collapse(action.path, target.tree); break
      case 'toggle': toggleExpand(action.path, target.tree); break
      case 'open': handleFileOpen([action.path]); break
    }
  }, [
    selectedPaths, deletePaths, flatRows, isRowExpanded, modifiedTimeTarget,
    expand, collapse, toggleExpand, handleFileOpen, moveCursorTo,
  ])

  // Resolve the target directory for new file/folder creation based on selection
  const getSelectedDir = useCallback((): string | null => {
    if (selectedPaths.size !== 1) return null
    const selectedPath = [...selectedPaths][0]
    const row = flatRows[flatIndexByPath.get(selectedPath) ?? -1]
    if (row) {
      return row.isDirectory ? row.path : row.path.substring(0, row.path.lastIndexOf('/'))
    }
    // Selected row isn't currently visible — fall back to its parent dir.
    const slash = selectedPath.lastIndexOf('/')
    return slash > 0 ? selectedPath.substring(0, slash) : rootPath
  }, [selectedPaths, flatRows, flatIndexByPath, rootPath])

  const startRootCreate = useCallback((type: 'file' | 'folder', dir: string = rootPath) => {
    setCreateRequest(null)
    if (dir === rootPath) setRootExpanded(true)
    else void expand(dir, dir)
    setRootCreateDir(dir)
    setRootCreateValue('')
    setRootCreating(type)
    setTimeout(() => rootCreateInputRef.current?.focus(), 0)
  }, [rootPath, setRootExpanded, expand])

  const startSelectedCreate = useCallback((type: 'file' | 'folder') => {
    const targetDir = getSelectedDir()
    const tree = cursorTreeRef.current
    if (targetDir && tree !== WORKSPACE_TREE && targetDir === tree) {
      startRootCreate(type, targetDir)
    } else if (targetDir && targetDir !== rootPath) {
      setRootCreating(null)
      createSeqRef.current++
      setCreateRequest({ type, targetDir, seq: createSeqRef.current, tree })
    } else {
      startRootCreate(type)
    }
  }, [getSelectedDir, rootPath, startRootCreate])

  const commitRootCreate = useCallback(async () => {
    const type = rootCreating
    setRootCreating(null)
    const trimmed = rootCreateValue.trim()
    if (!trimmed || !window.electronAPI || !type) return
    const newPath = rootCreateDir.replace(/\/+$/, '') + '/' + trimmed
    try {
      if (type === 'folder') {
        await window.electronAPI.fsMkdir(newPath, selectedWorkspaceId)
      } else {
        await window.electronAPI.fsWriteFile(newPath, '', selectedWorkspaceId)
      }
      loadTree(rootPath)
    } catch (err) {
      console.error('[file-explorer] Failed to create entry:', untaggedError(err))
    }
  }, [rootCreating, rootCreateValue, rootCreateDir, rootPath, loadTree, selectedWorkspaceId])

  const folderName = workspaceDisplayName(rootPath) || t('workspace:fileExplorer.rootFallback')

  const handleRootContextMenu = useCallback(async (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget && !e.currentTarget.hasAttribute('data-explorer-root')) return
    e.preventDefault()
    e.stopPropagation()
    if (!window.electronAPI) return
    const id = await showHostContextMenu(hostWin, [
      { id: 'new-file', label: t('workspace:fileExplorer.rootMenu.newFile') },
      { id: 'new-folder', label: t('workspace:fileExplorer.rootMenu.newFolder') },
      { type: 'separator' },
      // Reveal opens the LOCAL Finder — omitted for a remote workspace root
      // instead of silently no-oping.
      ...(isLocalLocator(rootPath)
        ? [{ id: 'reveal', label: fileManagerLabel(t) }]
        : []),
      { id: 'open-terminal', label: t('workspace:fileExplorer.rootMenu.openInTerminal') },
      { type: 'separator' },
      { id: 'paste', label: t('workspace:fileExplorer.rootMenu.paste'), enabled: hasClipboard() },
      { type: 'separator' },
      { id: 'remove-workspace', label: t('workspace:fileExplorer.rootMenu.removeFolder') },
      { type: 'separator' },
      { id: 'find-in-folder', label: t('workspace:fileExplorer.rootMenu.findInFolder') },
      { type: 'separator' },
      { id: 'copy-path', label: t('workspace:fileExplorer.rootMenu.copyPath') },
      { id: 'copy-rel-path', label: t('workspace:fileExplorer.rootMenu.copyRelativePath') },
    ])
    switch (id) {
      case 'new-file': startRootCreate('file'); break
      case 'new-folder': startRootCreate('folder'); break
      case 'reveal': window.electronAPI.shellShowInFolder(rootPath, selectedWorkspaceId); break
      case 'open-terminal':
        createTerminal(selectedWorkspaceId, undefined, undefined, { target: 'dock', zone: 'bottom' })
        break
      case 'paste': {
        const sources = getClipboard().filter((path) => path !== rootPath)
        for (const src of sources) {
          try {
            await window.electronAPI.fsCopy(src, rootPath, selectedWorkspaceId)
          } catch (err) {
            console.error('[file-explorer] Paste failed:', untaggedError(err))
          }
        }
        handleReload()
        break
      }
      case 'remove-workspace':
        if (hostWin.confirm(t('workspace:fileExplorer.removeFolderConfirm', { name: folderName }))) {
          const { allowAttachedChatClose } = await import('../../agent/renderer/attachedChatLifetime')
          const { isJoinedWorkspace } = await import('../lib/closePanelWithConfirm')
          if (await allowAttachedChatClose([{ workspaceId: selectedWorkspaceId }])) removeWorkspace(selectedWorkspaceId, true, await isJoinedWorkspace(selectedWorkspaceId))
        }
        break
      case 'find-in-folder': openSearch(); break
      case 'copy-path': await copyFileText(rootPath, hostWin); break
      case 'copy-rel-path': await copyFileText(folderName, hostWin); break
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootPath, startRootCreate, createTerminal, selectedWorkspaceId, removeWorkspace, openSearch, folderName, handleReload, t, hostWin])

  const handleRootDragOver = useCallback((e: React.DragEvent) => {
    if (!isExternalFileDrag(e) && !hasCateFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = isExternalFileDrag(e) ? 'copy' : 'move'
    setRootDragOver(true)
  }, [])

  const handleRootDragEnter = useCallback((e: React.DragEvent) => {
    if (!isExternalFileDrag(e) && !hasCateFileDrag(e.dataTransfer)) return
    e.preventDefault()
    rootDragCounterRef.current++
    setRootDragOver(true)
  }, [])

  const handleRootDragLeave = useCallback(() => {
    rootDragCounterRef.current = Math.max(0, rootDragCounterRef.current - 1)
    if (rootDragCounterRef.current === 0) setRootDragOver(false)
  }, [])

  // Files dropped into a top-level folder: the workspace folder, or a pin's folder (REQ-017).
  const dropIntoDir = useCallback(async (e: React.DragEvent, dir: string, dirName: string) => {
    if (isExternalFileDrag(e)) {
      const ok = await importDroppedEntries(e.dataTransfer.files, dir, dirName, selectedWorkspaceId)
      if (ok) handleReload()
      return
    }
    if (!window.electronAPI) return
    const dragged = readCateFilePaths(e.dataTransfer)
    const filed = new Set(await thingHost.dropInto(dragged, dir))
    for (const srcPath of dragged.filter((path) => !filed.has(path))) {
      if (!srcPath || srcPath === dir || dir.startsWith(srcPath + '/')) continue
      const fileName = srcPath.substring(srcPath.lastIndexOf('/') + 1)
      const destPath = dir.replace(/\/+$/, '') + '/' + fileName
      if (srcPath === destPath) continue
      try {
        await window.electronAPI.fsRename(srcPath, destPath, selectedWorkspaceId)
      } catch (err) {
        console.error('[file-explorer] Failed to move file:', untaggedError(err))
      }
    }
    handleReload()
  }, [selectedWorkspaceId, handleReload, thingHost])

  const handleRootDrop = useCallback(async (e: React.DragEvent) => {
    if (!isExternalFileDrag(e) && !hasCateFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    rootDragCounterRef.current = 0
    setRootDragOver(false)
    setRootExpanded(true)
    await dropIntoDir(e, rootPath, folderName)
  }, [rootPath, folderName, setRootExpanded, dropIntoDir])

  // ---------------------------------------------------------------------------
  // Pinned folders (Pinned Folders, phase 1)
  // ---------------------------------------------------------------------------

  const pinning = useMemo<FolderPinning>(() => ({
    isPinned: (path) => {
      const rel = relativeToRoot(rootPath, path)
      return rel === null ? null : fileTreesRef.current.pins.some((pin) => pin.path === rel)
    },
    toggle: (path) => {
      const rel = relativeToRoot(rootPath, path)
      if (!rel) return
      updateFileTrees((state) => state.pins.some((pin) => pin.path === rel) ? unpinFolder(state, rel) : pinFolder(state, rel))
    },
  }), [rootPath, updateFileTrees])

  const setPinVisible = useCallback((rel: string, shown: boolean) => {
    updateFileTrees((state) => setPinShown(state, rel, shown))
  }, [updateFileTrees])

  const handlePinContextMenu = useCallback(async (e: React.MouseEvent, pinPath: string, rel: string) => {
    e.preventDefault()
    e.stopPropagation()
    if (!window.electronAPI) return
    handleSelect(pinPath, {}, pinPath)
    const id = await showHostContextMenu(hostWin, [
      { id: 'hide-pin', label: t('workspace:fileExplorer.menu.hidePin') },
      { id: 'unpin', label: t('workspace:fileExplorer.menu.unpinFolder') },
      { type: 'separator' },
      { id: 'new-file', label: t('workspace:fileExplorer.menu.newFile') },
      { id: 'new-folder', label: t('workspace:fileExplorer.menu.newFolder') },
      { type: 'separator' },
      ...(isLocalLocator(pinPath)
        ? [{ id: 'reveal', label: fileManagerLabel(t) }, { type: 'separator' as const }]
        : []),
      { id: 'copy', label: t('workspace:fileExplorer.menu.copy') },
      { id: 'paste', label: t('workspace:fileExplorer.menu.paste'), enabled: hasClipboard() },
      { type: 'separator' },
      { id: 'copy-path', label: t('workspace:fileExplorer.menu.copyPath') },
      { id: 'copy-rel-path', label: t('workspace:fileExplorer.menu.copyRelativePath') },
      { id: 'copy-name', label: t('workspace:fileExplorer.menu.copyName') },
    ])
    switch (id) {
      case 'hide-pin': setPinVisible(rel, false); break
      case 'unpin': updateFileTrees((state) => unpinFolder(state, rel)); break
      case 'new-file': startRootCreate('file', pinPath); break
      case 'new-folder': startRootCreate('folder', pinPath); break
      case 'reveal': window.electronAPI.shellShowInFolder(pinPath, selectedWorkspaceId); break
      case 'copy': setClipboard([pinPath]); break
      case 'paste': {
        for (const src of getClipboard().filter((path) => path !== pinPath && !pinPath.startsWith(path + '/'))) {
          try {
            await window.electronAPI.fsCopy(src, pinPath, selectedWorkspaceId)
          } catch (err) {
            console.error('[file-explorer] Paste failed:', untaggedError(err))
          }
        }
        void expand(pinPath, pinPath)
        handleReload()
        break
      }
      case 'copy-path': await copyFileText(parseLocator(pinPath).path, hostWin); break
      case 'copy-rel-path': await copyFileText(rel, hostWin); break
      case 'copy-name': await copyFileText(pinName(rel), hostWin); break
    }
  }, [hostWin, t, handleSelect, setPinVisible, updateFileTrees, startRootCreate, selectedWorkspaceId, expand, handleReload])

  const pinDropProps = (pinPath: string, rel: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!isExternalFileDrag(e) && !hasCateFileDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = isExternalFileDrag(e) ? 'copy' : 'move'
      setPinDragOver(pinPath)
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPinDragOver((current) => current === pinPath ? null : current)
    },
    onDrop: async (e: React.DragEvent) => {
      if (!isExternalFileDrag(e) && !hasCateFileDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      setPinDragOver(null)
      await dropIntoDir(e, pinPath, pinName(rel))
    },
  })

  const pinMenuClosedAt = useRef(0)
  const closePinMenu = useCallback(() => {
    pinMenuClosedAt.current = Date.now()
    setPinMenu(null)
  }, [])

  // The workspace tree's top row and its contents, placed by the layout below.
  const workspaceRootRow = (
    <div
      data-explorer-root
      data-filepath={rootPath}
      data-root-drop-active={rootDragOver}
      role="treeitem"
      aria-label={folderName}
      aria-level={1}
      aria-selected={selectedPaths.has(rootPath)}
      aria-expanded={effectiveRootExpanded}
      title={rootPath}
      className={`shrink-0 h-7 flex items-center gap-1.5 px-2 text-sm text-primary cursor-pointer mx-1.5 my-0.5 rounded-lg ${
        selectedPaths.has(rootPath) ? 'bg-surface-selected nav-row-selected' : 'hover:bg-hover'
      } ${rootDragOver ? 'ring-1 ring-blue-500/60 bg-blue-500/10' : ''}`}
      onClick={() => handleSelect(rootPath, {})}
      onContextMenu={handleRootContextMenu}
      onDragOver={handleRootDragOver}
      onDragEnter={handleRootDragEnter}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={effectiveRootExpanded ? t('workspace:fileExplorer.collapseFolder', { name: folderName }) : t('workspace:fileExplorer.expandFolder', { name: folderName })}
        className="shrink-0 text-muted"
        onClick={(e) => {
          e.stopPropagation()
          toggleExpand(rootPath)
          treeContainerRef.current?.focus({ preventScroll: true })
        }}
      >
        <CaretRight size={12} style={{ transform: effectiveRootExpanded ? 'rotate(90deg)' : undefined }} />
      </button>
      {effectiveRootExpanded ? <FolderOpen size={14} className="shrink-0 text-muted" /> : <Folder size={14} className="shrink-0 text-muted" />}
      <span data-root-name className="truncate min-w-0 font-medium">{folderName}</span>
    </div>
  )
  const workspaceChildren = (
    <>
        {rootCreating && rootCreateDir === rootPath && (
          <CreateFileForm
            ref={rootCreateInputRef}
            type={rootCreating}
            value={rootCreateValue}
            onChange={setRootCreateValue}
            onSubmit={commitRootCreate}
            onCancel={() => setRootCreating(null)}
            paddingLeft="24px"
          />
        )}
        {isLoading && nodes.length === 0 ? (
          <div className="flex items-center justify-center py-4 text-xs text-muted">{t('workspace:fileExplorer.loading')}</div>
        ) : !isFiltering && !nodes.some((node) => !isPathVisible || isPathVisible(node.path)) && !rootCreating ? (
          <div
            className="flex items-center justify-center p-4 text-xs text-muted"
            onContextMenu={handleRootContextMenu}
          >
            <span className="pointer-events-none">{t('workspace:fileExplorer.empty')}</span>
          </div>
        ) : isFiltering && flatRows.every((r) => r.depth === 0) ? (
          <div className="flex items-center justify-center py-4 text-xs text-muted">{t('workspace:fileExplorer.noMatches')}</div>
        ) : (
          nodes.map((node) => (
            <FileTreeNode
              showModifiedTimes={showModifiedTimes}
              itemModifiedTimes={itemModifiedTimes}
              key={node.path}
              node={node}
              depth={1}
              git={gitTree}
              selectedPaths={selectedPaths}
              activeFileLocator={activeFileLocator}
              expandedPaths={effectiveExpanded}
              childrenCache={childrenCache}
              loadingPaths={loadingPaths}
              onSelect={handleSelect}
              onFileOpen={handleFileOpen}
              onToggleExpand={toggleExpand}
              onExpand={expand}
              onDeletePaths={deletePaths}
              onTreeChanged={handleReload}
              rootPath={rootPath}
              workspaceId={selectedWorkspaceId}
              isPathVisible={isPathVisible}
              createRequest={createRequest?.tree === WORKSPACE_TREE ? createRequest : null}
              onCreateRequestHandled={() => setCreateRequest(null)}
              things={thingHost}
              pinning={pinning}
            />
          ))
        )}
    </>
  )

  // A shown pin: its top row, then its folder's contents (Pinned Folders REQ-005).
  const renderPinTree = (pin: typeof pinsShown[number], index: number) => {
    const open = pin.open || isFiltering
    const kids = childrenCache.get(pin.abs) ?? []
    const selected = selectedPaths.has(pin.abs)
    const name = pinName(pin.path)
    const creatingHere = rootCreating && rootCreateDir === pin.abs
    return (
      <div key={pin.path} data-file-tree={pin.abs} className={index > 0 ? 'mt-1.5' : ''}>
        <div
          data-explorer-pin={pin.path}
          data-filepath={pin.abs}
          role="treeitem"
          aria-label={name}
          aria-level={1}
          aria-selected={selected}
          aria-expanded={open}
          title={pin.path}
          className={`h-7 flex items-center gap-1.5 px-2 text-sm text-primary cursor-pointer mx-1.5 my-0.5 rounded-lg ${
            selected ? 'bg-surface-selected nav-row-selected' : 'hover:bg-hover'
          } ${pinDragOver === pin.abs ? 'ring-1 ring-blue-500/60 bg-blue-500/10' : ''}`}
          onClick={() => handleSelect(pin.abs, {}, pin.abs)}
          onContextMenu={(e) => { void handlePinContextMenu(e, pin.abs, pin.path) }}
          {...pinDropProps(pin.abs, pin.path)}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? t('workspace:fileExplorer.collapseFolder', { name }) : t('workspace:fileExplorer.expandFolder', { name })}
            className="shrink-0 text-muted"
            onClick={(e) => {
              e.stopPropagation()
              toggleExpand(pin.abs, pin.abs)
              treeContainerRef.current?.focus({ preventScroll: true })
            }}
          >
            <CaretRight size={12} style={{ transform: open ? 'rotate(90deg)' : undefined }} />
          </button>
          <PushPin size={14} className="shrink-0 text-accent" data-pin-icon />
          <span className="truncate min-w-0 font-medium">{name}</span>
        </div>
        {open && (
          <div role="group">
            {creatingHere && (
              <CreateFileForm
                ref={rootCreateInputRef}
                type={rootCreating}
                value={rootCreateValue}
                onChange={setRootCreateValue}
                onSubmit={commitRootCreate}
                onCancel={() => setRootCreating(null)}
                paddingLeft="24px"
              />
            )}
            {loadingPaths.has(pin.abs) && kids.length === 0 ? (
              <div className="py-1 pl-[24px] text-xs text-muted">{t('workspace:fileExplorer.loading')}</div>
            ) : kids.length === 0 && !isFiltering && !creatingHere ? (
              <div className="py-1 pl-[24px] text-xs text-muted">{t('workspace:fileExplorer.empty')}</div>
            ) : (
              kids.map((node) => (
                <FileTreeNode
                  showModifiedTimes={showModifiedTimes}
                  itemModifiedTimes={itemModifiedTimes}
                  key={node.path}
                  node={node}
                  depth={1}
                  git={gitTree}
                  selectedPaths={selectedPaths}
                  activeFileLocator={activeFileLocator}
                  expandedPaths={effectiveByTree.get(pin.abs) ?? EMPTY_PATHS}
                  childrenCache={childrenCache}
                  loadingPaths={loadingPaths}
                  onSelect={(path, meta) => handleSelect(path, meta, pin.abs)}
                  onFileOpen={handleFileOpen}
                  onToggleExpand={(path) => toggleExpand(path, pin.abs)}
                  onExpand={(path) => expand(path, pin.abs)}
                  onDeletePaths={deletePaths}
                  onTreeChanged={handleReload}
                  rootPath={rootPath}
                  workspaceId={selectedWorkspaceId}
                  isPathVisible={isPathVisible}
                  createRequest={createRequest?.tree === pin.abs ? createRequest : null}
                  onCreateRequestHandled={() => setCreateRequest(null)}
                  things={pinThingHosts.get(pin.abs)}
                  pinning={pinning}
                />
              ))
            )}
          </div>
        )}
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div
      className="flex flex-col min-h-0"
      // External drops on panel chrome import into root; folder rows handle
      // their own drops and stop propagation before reaching this fallback.
      onDragOver={(e) => { if (isExternalFileDrag(e)) handleRootDragOver(e) }}
      onDrop={(e) => { if (isExternalFileDrag(e)) void handleRootDrop(e) }}
    >
      <SidebarSectionHeader
        title={t('workspace:fileExplorer.title')}
        large
        actions={
          <>
            <SidebarHeaderButton
              onClick={(e) => {
                if (Date.now() - pinMenuClosedAt.current < 250) return
                const rect = e.currentTarget.getBoundingClientRect()
                setPinMenu({ x: rect.left, y: rect.bottom + 4 })
              }}
              title={t('workspace:fileExplorer.actions.pinnedFolders')}
              aria-pressed={!!pinMenu}
              aria-haspopup="menu"
              data-file-pins-button
              className={pinMenu ? 'bg-surface-selected !text-primary' : ''}
            >
              <PushPin size={13} />
            </SidebarHeaderButton>
            <SidebarHeaderButton onClick={() => startSelectedCreate('file')} title={t('workspace:fileExplorer.actions.newFile')}>
              <FilePlus size={13} />
            </SidebarHeaderButton>
            <SidebarHeaderButton onClick={() => startSelectedCreate('folder')} title={t('workspace:fileExplorer.actions.newFolder')}>
              <FolderPlus size={13} />
            </SidebarHeaderButton>
            <SidebarHeaderButton
              onClick={() => {
                setSearchVisible((v) => {
                  const next = !v
                  if (next) setTimeout(() => searchInputRef.current?.focus(), 0)
                  else setSearchQuery('')
                  return next
                })
              }}
              title={t('workspace:fileExplorer.actions.filter')}
            >
              <MagnifyingGlass size={13} />
            </SidebarHeaderButton>
            <SidebarHeaderButton
              onClick={() => setSetting('fileExplorerShowDotFiles', !showDotFiles)}
              title={t(showDotFiles ? 'workspace:fileExplorer.actions.hideDotFiles' : 'workspace:fileExplorer.actions.showDotFiles')}
              aria-pressed={showDotFiles}
              className={showDotFiles ? 'bg-surface-selected !text-primary' : ''}
            >
              {showDotFiles ? <Eye size={13} /> : <EyeSlash size={13} />}
            </SidebarHeaderButton>
            <SidebarHeaderButton
              onClick={() => {
                setModifiedTimeTarget(null)
                setSetting('fileExplorerShowModifiedTimes', !showModifiedTimes)
              }}
              title={t('workspace:fileExplorer.actions.showModifiedTimes')}
              aria-pressed={showModifiedTimes}
              className={showModifiedTimes ? 'bg-surface-selected !text-primary' : ''}
            >
              <Clock size={13} />
            </SidebarHeaderButton>
            <SidebarHeaderButton onClick={handleReload} title={t('workspace:fileExplorer.actions.reload')}>
              <ArrowClockwise size={12} />
            </SidebarHeaderButton>
          </>
        }
      />

      {searchVisible && (
        <div className="shrink-0 px-2 py-1.5 border-b border-subtle flex items-center gap-1">
          <div className="flex-1 relative">
            <MagnifyingGlass
              size={11}
              className="absolute left-2 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearchQuery('')
                  setSearchVisible(false)
                }
                e.stopPropagation()
              }}
              placeholder={t('workspace:fileExplorer.filter.placeholder')}
              className="w-full bg-surface-2 text-primary text-xs pl-7 pr-2 py-1 rounded-lg border border-subtle focus:border-focus outline-none"
            />
          </div>
          {searchQuery && (
            <SidebarHeaderButton
              onClick={() => setSearchQuery('')}
              title={t('workspace:fileExplorer.filter.clear')}
            >
              <X size={12} />
            </SidebarHeaderButton>
          )}
        </div>
      )}

      <FileModifiedTimeTooltip row={showModifiedTimes ? modifiedTimeTarget : null} />

      {/* The keyboard focus owner includes every tree: shown pins, then the workspace's. */}
      <div
        ref={treeContainerRef}
        className="flex flex-col min-h-0 outline-none nav-row-focus"
        tabIndex={0}
        role="tree"
        aria-label={t('workspace:fileExplorer.treeLabel')}
        data-sidebar-keynav
        data-testid="workspace-files-tree"
        onKeyDown={handleTreeKeyDown}
        onPointerOver={showModifiedTimes ? (e) => {
          const row = (e.target as Element).closest<HTMLElement>('[role="treeitem"]')
          setModifiedTimeTarget(row?.hasAttribute('aria-description') ? row : null)
        } : undefined}
        onPointerLeave={() => setModifiedTimeTarget(null)}
        onBlur={() => setModifiedTimeTarget(null)}
      >
        <UnfiledGroup things={unfiled} open={unfiledOpen} inRepo={inRepo} onToggle={() => toggleCollapsed(unfiledKey(rootPath))}>
          {unfiledNodes.map((node) => (
            <FileTreeNode
              showModifiedTimes={showModifiedTimes}
              itemModifiedTimes={itemModifiedTimes}
              key={node.path}
              node={node}
              depth={1}
              selectedPaths={selectedPaths}
              expandedPaths={effectiveExpanded}
              childrenCache={childrenCache}
              loadingPaths={loadingPaths}
              onSelect={handleSelect}
              onFileOpen={handleFileOpen}
              onToggleExpand={toggleExpand}
              onExpand={expand}
              onDeletePaths={deletePaths}
              onTreeChanged={handleReload}
              rootPath={rootPath}
              workspaceId={selectedWorkspaceId}
              isPathVisible={isUnfiledPathVisible}
              things={thingHost}
            />
          ))}
        </UnfiledGroup>
        {pinLayout ? (
          <div
              data-explorer-list
            className="min-h-0 overflow-y-auto py-1 outline-none"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setSelectedPaths(new Set())
                lastSelectedPath.current = null
              }
            }}
            onContextMenu={handleRootContextMenu}
            onDragOver={handleRootDragOver}
            onDragEnter={handleRootDragEnter}
            onDragLeave={handleRootDragLeave}
            onDrop={handleRootDrop}
        >
            {pinsShown.map((pin, index) => renderPinTree(pin, index))}
            <div data-explorer-workspace-tree className="mt-1.5 border-t border-subtle pt-1">
              {workspaceRootRow}
              {effectiveRootExpanded && workspaceChildren}
            </div>
          </div>
        ) : (
          <>
            {workspaceRootRow}
            <div
                  data-explorer-list
              className="min-h-0 overflow-y-auto py-1 outline-none"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  setSelectedPaths(new Set())
                  lastSelectedPath.current = null
                }
              }}
              onContextMenu={handleRootContextMenu}
              onDragOver={handleRootDragOver}
              onDragEnter={handleRootDragEnter}
              onDragLeave={handleRootDragLeave}
              onDrop={handleRootDrop}
        >
              {effectiveRootExpanded && workspaceChildren}
            </div>
          </>
        )}
      </div>
      {pinMenu && (
        <ContextMenu x={pinMenu.x} y={pinMenu.y} minWidth={224} label={t('workspace:fileExplorer.pins.menuLabel')} onClose={closePinMenu}>
          {fileTrees.pins.length === 0 ? (
            <div data-file-pins-empty className="max-w-[240px] px-[10px] py-[6px] text-[12px] leading-[1.4] text-muted">
              {t('workspace:fileExplorer.pins.empty')}
            </div>
          ) : (
            <div className="flex max-h-[360px] flex-col gap-px overflow-y-auto">
              {fileTrees.pins.map((pin) => (
                <button
                  key={pin.path}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={pin.shown}
                  data-file-pins-item={pin.path}
                  className="!h-auto gap-2 py-[5px]"
                  onClick={() => setPinVisible(pin.path, !pin.shown)}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{pinName(pin.path)}</span>
                    <span className="truncate text-[11px] text-muted">{pinParent(pin.path) || t('workspace:fileExplorer.pins.workspaceRoot')}</span>
                  </span>
                  <span className="flex w-[14px] flex-none justify-center">{pin.shown && <Check size={13} />}</span>
                </button>
              ))}
            </div>
          )}
        </ContextMenu>
      )}
      {thingActions.dialogs}
    </div>
  )
}
