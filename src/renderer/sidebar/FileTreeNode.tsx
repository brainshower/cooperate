// =============================================================================
// FileTreeNode — Recursive tree node for the file explorer.
// Ported from FileTreeNodeView in FileExplorerView.swift + FileTreeNode.swift
// =============================================================================

import { fileManagerLabel } from '../lib/fileManagerLabel'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  CaretRight,
  Folder,
  FolderOpen,
  File,
  FileCsv,
  FileCode,
  FileDoc,
  FilePdf,
  FilePpt,
  Code,
  FileText,
  FileXls,
  BookOpen,
  BracketsCurly,
  Globe,
  PaintBrush,
  Image as ImageIcon,
} from '@phosphor-icons/react'
import { isExternalFileDrag, importDroppedEntries } from '../lib/fs/importExternalEntries'
import type { FileTreeNode as FileTreeNodeType } from '../../shared/types'
import { folderColorClass, lookupNodeDecoration, type GitTree } from './gitStatusDecoration'
import { getClipboard, hasClipboard, setClipboard } from './fileClipboard'
import { parseLocator, isLocalLocator } from '../../shared/runtimeLocator'
import { normalizeActivityPath } from '../../shared/activityPath'
import { relativeDisplayPath } from '../lib/fs/displayPath'
import { InlineEditInput } from './InlineEditInput'
import { CreateFileForm } from './CreateFileForm'
import { hasCateFileDrag, readCateFilePaths, writeCateFileDrag, writeThingDrag } from '../drag/fileDragPayload'
import type { OpenWhere } from '../lib/workspace/openPlacement'
import { isFolderTool, type Thing } from '../nav/workspaceThings'
import { ThingIcon } from './ThingIcon'
import { useT } from '../i18n'
import { getPreferredWorkspaceCanvasPanelId } from '../lib/workspace/canvasAccess'
import { useAppStore } from '../stores/appStore'
import { untaggedError } from '../../shared/i18n/messageError'
import { showHostContextMenu, useHostWindow } from '../lib/hostWindow'
import { copyFileText } from './copyFileText'
import { downloadToThisComputer } from '../lib/download'
import { openExplorerFileInBrowser, openExplorerFileInDefaultApp, opensInDefaultApp } from './openExplorerFiles'
import './fileTree.css'

const modifiedTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

// -----------------------------------------------------------------------------
// Icon mapping — extension to inline SVG icons with colors
// Mirrors the Swift sfSymbolName mapping from FileTreeNode.swift
// -----------------------------------------------------------------------------

export interface IconDef {
  icon: React.ReactNode
  color: string
}

export function getFileIcon(extension: string, isDirectory: boolean, isExpanded: boolean): IconDef {
  if (isDirectory) {
    return isExpanded ? ICON_FOLDER_OPEN : ICON_FOLDER
  }

  switch (extension.toLowerCase()) {
    case 'swift':
      return ICON_SWIFT
    case 'js':
    case 'jsx':
    case 'ts':
    case 'tsx':
      return ICON_JS
    case 'py':
      return ICON_PY
    case 'json':
      return ICON_JSON
    case 'pdf':
      return ICON_PDF
    case 'docx':
    case 'odt':
      return ICON_DOC
    case 'xlsx':
    case 'ods':
      return ICON_XLS
    case 'pptx':
    case 'odp':
      return ICON_PPT
    case 'csv':
      return ICON_CSV
    case 'epub':
      return ICON_EPUB
    case 'rtf':
      return ICON_TEXT
    case 'md':
    case 'markdown':
      return ICON_MD
    case 'html':
    case 'htm':
      return ICON_HTML
    case 'css':
    case 'scss':
      return ICON_CSS
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'svg':
      return ICON_IMAGE
    default:
      return ICON_DEFAULT
  }
}

// -----------------------------------------------------------------------------
// Pre-created phosphor icon elements (sized 14)
// -----------------------------------------------------------------------------

const ICON_PROPS = { size: 14 } as const

const ICON_FOLDER_OPEN: IconDef = { icon: <FolderOpen {...ICON_PROPS} />, color: '#E2B855' }
const ICON_FOLDER: IconDef = { icon: <Folder {...ICON_PROPS} />, color: '#E2B855' }
const ICON_SWIFT: IconDef = { icon: <Code {...ICON_PROPS} />, color: '#F97316' }
const ICON_JS: IconDef = { icon: <FileCode {...ICON_PROPS} />, color: '#EAB308' }
const ICON_PY: IconDef = { icon: <FileCode {...ICON_PROPS} />, color: '#3B82F6' }
const ICON_JSON: IconDef = { icon: <BracketsCurly {...ICON_PROPS} />, color: '#A78BFA' }
const ICON_PDF: IconDef = { icon: <FilePdf {...ICON_PROPS} />, color: '#e5484d' }
const ICON_DOC: IconDef = { icon: <FileDoc {...ICON_PROPS} />, color: '#4c7ef3' }
const ICON_XLS: IconDef = { icon: <FileXls {...ICON_PROPS} />, color: '#30a46c' }
const ICON_PPT: IconDef = { icon: <FilePpt {...ICON_PROPS} />, color: '#e5811e' }
const ICON_CSV: IconDef = { icon: <FileCsv {...ICON_PROPS} />, color: '#30a46c' }
const ICON_EPUB: IconDef = { icon: <BookOpen {...ICON_PROPS} />, color: '#bf5af2' }
const ICON_TEXT: IconDef = { icon: <FileText {...ICON_PROPS} />, color: '#9ca3af' }
const ICON_MD: IconDef = { icon: <FileText {...ICON_PROPS} />, color: '#9CA3AF' }
const ICON_HTML: IconDef = { icon: <Globe {...ICON_PROPS} />, color: '#3B82F6' }
const ICON_CSS: IconDef = { icon: <PaintBrush {...ICON_PROPS} />, color: '#A855F7' }
const ICON_IMAGE: IconDef = { icon: <ImageIcon {...ICON_PROPS} />, color: '#14B8A6' }
const ICON_DEFAULT: IconDef = { icon: <File {...ICON_PROPS} />, color: '#9CA3AF' }

// -----------------------------------------------------------------------------
// FileTreeNode component
// -----------------------------------------------------------------------------

interface CreateRequest {
  type: 'file' | 'folder'
  targetDir: string
  seq: number
}

/** What the tree knows about the artifacts and extension items in it: a folder
 *  that holds one shows as one entry, opened by a click like a file. */
export interface ThingTreeHost {
  at: (path: string) => Thing | undefined
  open: (thing: Thing, where: OpenWhere) => void
  menu: (thing: Thing, path: string) => void
  /** Files or moves the dragged things among `paths` into `dir`; resolves the paths it took. */
  dropInto: (paths: string[], dir: string) => Promise<string[]>
}

interface FileTreeNodeProps {
  node: FileTreeNodeType
  depth: number
  showModifiedTimes?: boolean
  itemModifiedTimes?: ReadonlyMap<string, number>
  /** Git decorations for the whole tree (undefined outside a git repo). */
  git?: GitTree
  selectedPaths: Set<string>
  activeFileLocator?: string
  /** Explorer-owned expansion state (see FileExplorer). */
  expandedPaths: Set<string>
  /** Explorer-owned cache of each loaded directory's children, keyed by path. */
  childrenCache: Map<string, FileTreeNodeType[]>
  /** Directories currently being read (drives the "…" spinner). */
  loadingPaths: Set<string>
  onSelect: (path: string, meta: { shift?: boolean; cmd?: boolean }) => void
  onFileOpen: (paths: string[], mode?: 'auto' | 'tab' | 'canvas' | 'dock') => void
  /** Toggle a directory's expansion (lazy-loads children on expand). */
  onToggleExpand: (path: string) => void
  /** Force-expand a directory (used before showing an inline create input / paste). */
  onExpand: (path: string) => Promise<void> | void
  /** Delete the given paths (confirms + reloads + clears selection in the explorer). */
  onDeletePaths?: (paths: string[]) => void
  onTreeChanged?: () => void
  /** Workspace root path — used to compute relative paths for "Copy Relative Path". */
  rootPath: string
  /** Owning workspace id — scopes filesystem path validation to that workspace's roots. */
  workspaceId?: string
  /** Name-filter predicate (owned by the explorer). When provided, a node only
   *  renders if this returns true; undefined means "no filter, show everything". */
  isPathVisible?: (path: string) => boolean
  /** External request to create a file/folder in a specific directory */
  createRequest?: CreateRequest | null
  /** Called when this node has handled the createRequest */
  onCreateRequestHandled?: () => void
  things?: ThingTreeHost
  /** Pin Folder / Unpin Folder on folder rows (Pinned Folders REQ-001); absent where folders cannot be pinned. */
  pinning?: FolderPinning
}

/** How folder rows pin and unpin themselves. */
export interface FolderPinning {
  /** Null: this folder cannot be pinned (outside the workspace folder). */
  isPinned: (path: string) => boolean | null
  toggle: (path: string) => void
}

export const FileTreeNode: React.FC<FileTreeNodeProps> = ({
  node,
  depth,
  showModifiedTimes,
  itemModifiedTimes,
  git,
  selectedPaths,
  activeFileLocator,
  expandedPaths,
  childrenCache,
  loadingPaths,
  onSelect,
  onFileOpen,
  onToggleExpand,
  onExpand,
  onDeletePaths,
  onTreeChanged,
  rootPath,
  workspaceId,
  isPathVisible,
  createRequest,
  onCreateRequestHandled,
  things,
  pinning,
}) => {
  const t = useT()
  const { win: hostWin } = useHostWindow()
  // Expansion/children state is owned by the explorer; derive this node's slice.
  const isExpanded = expandedPaths.has(node.path)
  // An artifact's or an item's folder: one entry, its contents shown only when asked for.
  const thing = node.isDirectory ? things?.at(node.path) : undefined
  const children = childrenCache.get(node.path) ?? []
  const isLoading = loadingPaths.has(node.path)
  const [isRenaming, setIsRenaming] = useState(false)
  const mtimeMs = thing ? itemModifiedTimes?.get(node.path) : node.isDirectory ? undefined : node.mtimeMs
  const modifiedTime = showModifiedTimes && !isRenaming && !thing?.missing && typeof mtimeMs === 'number'
    ? new Date(mtimeMs)
    : null
  const modifiedLabel = modifiedTime && Number.isFinite(modifiedTime.getTime())
    ? modifiedTimeFormat.format(modifiedTime)
    : undefined
  const [isCreating, setIsCreating] = useState<'file' | 'folder' | null>(null)
  const [renameValue, setRenameValue] = useState(node.name)
  const [createValue, setCreateValue] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const createInputRef = useRef<HTMLInputElement>(null)
  const dragCounterRef = useRef(0)

  // Git decorations (VS Code-style). Files get a colored name + status badge;
  // folders that contain changes get a name tint; git-ignored files are dimmed.
  // Path lookups are posix-normalized inside lookupNodeDecoration (Windows).
  const { decoration, folderKind, isIgnored } = lookupNodeDecoration(git, node.path, node.isDirectory)
  const gitBadge = decoration && !isRenaming && (
    <span
      className={`ml-auto w-4 shrink-0 text-center font-mono text-[11px] ${decoration.colorClass}`}
      title={t('workspace:fileExplorer.gitBadge', { status: t(decoration.titleKey) })}
    >
      {decoration.letter}
    </span>
  )
  const nameColorClass = decoration
    ? decoration.colorClass
    : folderKind
      ? folderColorClass(folderKind)
      : ''

  const isSelected = selectedPaths.has(node.path)
  const isCurrent = !node.isDirectory && !!activeFileLocator
    && normalizeActivityPath(node.path) === activeFileLocator
  const iconDef = getFileIcon(node.fileExtension, node.isDirectory, isExpanded)

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  const parentDir = node.isDirectory ? node.path : node.path.substring(0, node.path.lastIndexOf('/'))

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------

  const handleClick = useCallback((e: React.MouseEvent) => {
    const meta = { shift: e.shiftKey, cmd: e.metaKey || e.ctrlKey }
    onSelect(node.path, meta)
    // ⌘ and ⇧ only adjust the selection. A plain click toggles a folder and
    // opens a file (⌥ opens it as a tab). The second click of a double-click
    // does nothing more.
    if (meta.shift || meta.cmd || e.detail > 1) return
    if (thing && things) things.open(thing, e.altKey ? 'tab' : 'auto')
    else if (node.isDirectory) onToggleExpand(node.path)
    else onFileOpen([node.path], e.altKey ? 'tab' : 'auto')
  }, [node.path, node.isDirectory, onSelect, onToggleExpand, onFileOpen, thing, things])

  // Forward declarations are filled in below; handleContextMenu uses them via refs
  // through closure on the latest functions defined later in render.
  const handleContextMenu = useCallback(async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!window.electronAPI) return
    if (thing && things) { things.menu(thing, node.path); return }

    const selectedFiles = [...selectedPaths]
    const pathsToOpen = selectedPaths.has(node.path) && selectedFiles.length > 0
      ? selectedFiles
      : [node.path]

    const relPath = relativeDisplayPath(node.path, rootPath)
    const owningWorkspaceId = workspaceId ?? useAppStore.getState().selectedWorkspaceId
    const isLocal = isLocalLocator(node.path)

    const items: import('../../shared/electron-api').NativeContextMenuItem[] = []
    if (!node.isDirectory) {
      const canOpenOnCanvas = !!getPreferredWorkspaceCanvasPanelId(owningWorkspaceId)
      if (isLocal && pathsToOpen.length === 1 && /^html?$/i.test(node.fileExtension)) {
        const onCanvas = t('workspace:fileExplorer.menu.onCanvas')
        const asTab = t('workspace:fileExplorer.menu.asTab')
        items.push(
          { label: t('workspace:fileExplorer.menu.openInBrowser'), submenu: [
            { id: 'open-browser-on-canvas', label: onCanvas, enabled: canOpenOnCanvas },
            { id: 'open-browser-as-tab', label: asTab },
          ] },
          { label: t('workspace:fileExplorer.menu.openInEditor'), submenu: [
            { id: 'open', label: onCanvas, enabled: canOpenOnCanvas },
            { id: 'open-as-tab', label: asTab },
          ] },
        )
      } else {
        items.push({
          id: 'open',
          label: pathsToOpen.length > 1 ? t('workspace:fileExplorer.menu.openManyOnCanvas', { count: pathsToOpen.length }) : t('workspace:fileExplorer.menu.openOnCanvas'),
          enabled: canOpenOnCanvas,
        })
        items.push({
          id: 'open-as-tab',
          label: pathsToOpen.length > 1 ? t('workspace:fileExplorer.menu.openManyAsTabs', { count: pathsToOpen.length }) : t('workspace:fileExplorer.menu.openAsTab'),
        })
      }
      if (isLocal && pathsToOpen.length === 1 && opensInDefaultApp(node.fileExtension)) {
        items.push({ id: 'open-in-default-app', label: t('workspace:fileExplorer.menu.openInDefaultApp') })
      }
      items.push({ type: 'separator' })
    }
    const pinned = node.isDirectory ? pinning?.isPinned(node.path) ?? null : null
    items.push(
      { id: 'new-file', label: t('workspace:fileExplorer.menu.newFile') },
      { id: 'new-folder', label: t('workspace:fileExplorer.menu.newFolder') },
      { type: 'separator' },
      ...(pinned === null
        ? []
        : ([
            { id: 'pin', label: t(pinned ? 'workspace:fileExplorer.menu.unpinFolder' : 'workspace:fileExplorer.menu.pinFolder') },
            { type: 'separator' },
          ] as import('../../shared/electron-api').NativeContextMenuItem[])),
      // Reveal opens the LOCAL Finder; a remote file has nothing to reveal
      // here, so the item is omitted instead of silently no-oping.
      ...(isLocal
        ? ([
            { id: 'reveal', label: fileManagerLabel(t) },
            { type: 'separator' },
          ] as import('../../shared/electron-api').NativeContextMenuItem[])
        // A file on another computer can be saved to this one instead (REQ-041).
        : node.isDirectory
          ? []
          : ([
              { id: 'download', label: t('workspace:fileExplorer.menu.download') },
              { type: 'separator' },
            ] as import('../../shared/electron-api').NativeContextMenuItem[])),
      { id: 'copy', label: pathsToOpen.length > 1 ? t('workspace:fileExplorer.menu.copyMany', { count: pathsToOpen.length }) : t('workspace:fileExplorer.menu.copy') },
      { id: 'paste', label: t('workspace:fileExplorer.menu.paste'), enabled: hasClipboard() },
      { type: 'separator' },
      { id: 'rename', label: t('workspace:fileExplorer.menu.rename') },
      { id: 'copy-path', label: t('workspace:fileExplorer.menu.copyPath') },
      { id: 'copy-rel-path', label: t('workspace:fileExplorer.menu.copyRelativePath') },
      { id: 'copy-name', label: t('workspace:fileExplorer.menu.copyName') },
      { type: 'separator' },
      { id: 'delete', label: pathsToOpen.length > 1 ? t('workspace:fileExplorer.menu.deleteMany', { count: pathsToOpen.length }) : t('workspace:fileExplorer.menu.delete'), accelerator: 'Delete' },
    )

    const id = await showHostContextMenu(hostWin, items)
    switch (id) {
      case 'open': onFileOpen(pathsToOpen, 'canvas'); break
      case 'open-as-tab': onFileOpen(pathsToOpen, 'tab'); break
      case 'open-in-default-app': await openExplorerFileInDefaultApp(owningWorkspaceId, node.path); break
      case 'open-browser-on-canvas': await openExplorerFileInBrowser(owningWorkspaceId, node.path, 'canvas'); break
      case 'open-browser-as-tab': await openExplorerFileInBrowser(owningWorkspaceId, node.path, 'tab'); break
      case 'new-file': startCreate('file'); break
      case 'new-folder': startCreate('folder'); break
      case 'reveal': window.electronAPI.shellShowInFolder(node.path, workspaceId); break
      case 'download': await downloadToThisComputer(node.path, owningWorkspaceId ?? undefined); break
      case 'pin': pinning?.toggle(node.path); break
      case 'copy': setClipboard(pathsToOpen); break
      case 'paste': await handlePaste(); break
      case 'rename': startRename(); break
      case 'copy-path': await copyFileText(parseLocator(node.path).path, hostWin); break
      case 'copy-rel-path': await copyFileText(relPath, hostWin); break
      case 'copy-name': await copyFileText(node.name, hostWin); break
      case 'delete':
        // Delete the whole multi-selection in one go when this node is part of
        // it; otherwise just this node. Falls back to the local single-node
        // delete if no explorer-level handler was provided.
        if (onDeletePaths) onDeletePaths(pathsToOpen)
        else handleDelete()
        break
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node, rootPath, selectedPaths, onFileOpen, onDeletePaths, t, hostWin, thing, things, pinning, workspaceId])

  // --- Rename ---
  const startRename = useCallback(() => {
    setRenameValue(node.name)
    setIsRenaming(true)
    setTimeout(() => {
      const input = renameInputRef.current
      if (input) {
        input.focus()
        const dotIndex = node.name.lastIndexOf('.')
        input.setSelectionRange(0, dotIndex > 0 && !node.isDirectory ? dotIndex : node.name.length)
      }
    }, 0)
  }, [node.name, node.isDirectory])

  const commitRename = useCallback(async () => {
    setIsRenaming(false)
    const trimmed = renameValue.trim()
    if (!trimmed || trimmed === node.name || !window.electronAPI) return
    const newPath = node.path.substring(0, node.path.lastIndexOf('/') + 1) + trimmed
    try {
      await window.electronAPI.fsRename(node.path, newPath, workspaceId)
      onTreeChanged?.()
    } catch {
      /* ignore */
    }
  }, [renameValue, node.name, node.path, onTreeChanged, workspaceId])

  // --- Create new file/folder ---
  const startCreate = useCallback((type: 'file' | 'folder') => {
    if (node.isDirectory) {
      void onExpand(node.path)
    }
    setCreateValue('')
    setIsCreating(type)
    setTimeout(() => createInputRef.current?.focus(), 0)
  }, [node.isDirectory, node.path, onExpand])

  // Handle external create requests (from header buttons targeting a selected folder)
  const lastHandledSeqRef = useRef(0)
  useEffect(() => {
    if (
      createRequest &&
      node.isDirectory &&
      createRequest.targetDir === node.path &&
      createRequest.seq !== lastHandledSeqRef.current
    ) {
      lastHandledSeqRef.current = createRequest.seq
      startCreate(createRequest.type)
      onCreateRequestHandled?.()
    }
  }, [createRequest, node.isDirectory, node.path, startCreate, onCreateRequestHandled])

  const commitCreate = useCallback(async () => {
    const type = isCreating
    setIsCreating(null)
    const trimmed = createValue.trim()
    if (!trimmed || !window.electronAPI || !type) return
    const dir = node.isDirectory ? node.path : parentDir
    const newPath = dir + '/' + trimmed
    try {
      if (type === 'folder') {
        await window.electronAPI.fsMkdir(newPath, workspaceId)
      } else {
        await window.electronAPI.fsWriteFile(newPath, '', workspaceId)
      }
      // onTreeChanged → loadTree → refreshExpandedChildren re-reads this folder.
      onTreeChanged?.()
    } catch (err) {
      console.error('[file-tree] Failed to create entry:', untaggedError(err))
    }
  }, [isCreating, createValue, node.isDirectory, node.path, parentDir, onTreeChanged, workspaceId])

  // --- Paste (copy from clipboard) ---
  const handlePaste = useCallback(async () => {
    if (!window.electronAPI) return
    const sources = getClipboard()
    if (sources.length === 0) return
    const destDir = node.isDirectory ? node.path : parentDir
    if (node.isDirectory) void onExpand(node.path)
    for (const src of sources) {
      try {
        await window.electronAPI.fsCopy(src, destDir, workspaceId)
      } catch (err) {
        console.error('[file-tree] Paste failed:', untaggedError(err))
      }
    }
    onTreeChanged?.()
  }, [node.isDirectory, node.path, parentDir, onExpand, onTreeChanged, workspaceId])

  // --- Delete ---
  const handleDelete = useCallback(async () => {
    if (!window.electronAPI) return
    const confirmed = hostWin.confirm(node.isDirectory
      ? t('workspace:fileExplorer.delete.confirmFolder', { name: node.name })
      : t('workspace:fileExplorer.delete.confirmFile', { name: node.name }))
    if (!confirmed) return
    try {
      await window.electronAPI.fsDelete(node.path, workspaceId)
      onTreeChanged?.()
    } catch (err) {
      console.error('[file-tree] Failed to delete entry:', untaggedError(err))
    }
  }, [node.name, node.path, node.isDirectory, onTreeChanged, workspaceId, t, hostWin])

  // --- Drag-and-drop move ---
  const dropTargetDir = node.isDirectory ? node.path : parentDir

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (isExternalFileDrag(e)) {
      e.preventDefault()
      // Stop the bubble to the app-root handler (which forces dropEffect='none')
      // so the browser keeps our 'copy' and allows the drop.
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
      return
    }
    if (!hasCateFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
  }, [])

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (!isExternalFileDrag(e) && !hasCateFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current++
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.stopPropagation()
    dragCounterRef.current--
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0
      setIsDragOver(false)
    }
  }, [])

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    // External (OS) file/folder drop onto a folder → import into that folder.
    // stopPropagation keeps it from also triggering the panel-root import.
    if (isExternalFileDrag(e)) {
      e.preventDefault()
      e.stopPropagation()
      dragCounterRef.current = 0
      setIsDragOver(false)
      const files = e.dataTransfer.files
      const ok = await importDroppedEntries(files, dropTargetDir, node.name, workspaceId)
      if (ok) onTreeChanged?.()
      return
    }

    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current = 0
    setIsDragOver(false)
    if (!window.electronAPI) return

    const dragged = readCateFilePaths(e.dataTransfer)
    if (dragged.length === 0) return
    // An artifact or an item is filed or moved as itself, keeping its id; the rest move as files.
    const taken = new Set(things ? await things.dropInto(dragged, dropTargetDir) : [])
    const sourcePaths = dragged.filter((path) => !taken.has(path))

    for (const srcPath of sourcePaths) {
      const fileName = srcPath.substring(srcPath.lastIndexOf('/') + 1)
      const destPath = dropTargetDir + '/' + fileName
      // Don't move onto itself or into the same directory
      if (srcPath === destPath) continue
      // Don't move a directory into itself
      if (node.isDirectory && destPath.startsWith(srcPath + '/')) continue
      try {
        await window.electronAPI.fsRename(srcPath, destPath, workspaceId)
      } catch (err) {
        console.error('[file-tree] Failed to move file:', untaggedError(err))
      }
    }
    onTreeChanged?.()
  }, [dropTargetDir, node.isDirectory, node.name, onTreeChanged, workspaceId, things])

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  // Name filter: when the explorer supplies a predicate, hide rows that don't
  // pass it (the explorer pre-computes which paths match / are ancestors of a
  // match). undefined predicate = filter inactive = render everything.
  if (isPathVisible && !isPathVisible(node.path)) return null

  return (
    <div>
      {/* Node row */}
      <div
        data-filepath={node.path}
        data-testid="files-tree-row"
        data-thing={thing?.kind}
        data-thing-id={thing?.id}
        data-missing={thing?.missing || undefined}
        role="treeitem"
        aria-label={thing ? thing.name : node.name}
        aria-description={modifiedLabel ? t('workspace:fileExplorer.lastUpdated', { date: modifiedLabel }) : undefined}
        aria-level={depth + 1}
        aria-selected={isSelected}
        aria-current={isCurrent ? 'true' : undefined}
        aria-expanded={thing ? (isExpanded || undefined) : node.isDirectory ? isExpanded : undefined}
        title={thing ? relativeDisplayPath(node.path, rootPath) : undefined}
        className={`h-7 flex items-center gap-1.5 px-2 text-sm text-primary cursor-pointer mx-1.5 my-0.5 rounded-lg ${
          isSelected || isCurrent ? 'bg-surface-selected nav-row-selected text-primary' : 'hover:bg-hover'
        } ${isIgnored ? 'opacity-40' : ''} ${isDragOver && node.isDirectory ? 'ring-1 ring-blue-500/60 bg-blue-500/10' : ''}`}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        draggable={!thing || !isFolderTool(thing)}
        onDragStart={(e: React.DragEvent) => {
          // If this node is selected and there are multiple selections, drag all
          const dragPaths = isSelected && selectedPaths.size > 1
            ? [...selectedPaths].filter(path => {
                const entry = things?.at(path)
                return !entry || !isFolderTool(entry)
              })
            : [node.path]
          writeCateFileDrag(e.dataTransfer, dragPaths)
          if ((thing?.kind === 'item' || thing?.kind === 'artifact') && dragPaths.length === 1) {
            writeThingDrag(e.dataTransfer, { kind: thing.kind, id: thing.id, name: thing.name, extensionId: thing.extensionId })
          }
          e.dataTransfer.effectAllowed = 'copyMove'
        }}
        onDragOver={node.isDirectory && !thing ? handleDragOver : undefined}
        onDragEnter={node.isDirectory && !thing ? handleDragEnter : undefined}
        onDragLeave={node.isDirectory && !thing ? handleDragLeave : undefined}
        onDrop={node.isDirectory && !thing ? handleDrop : undefined}
      >
        {thing ? (
          <>
            {/* Its contents are shown: the chevron folds them away again. */}
            {isExpanded ? (
              <span
                data-thing-collapse
                data-testid="thing-collapse"
                className="flex-shrink-0 text-muted"
                style={{ transform: 'rotate(90deg)' }}
                onClick={(e) => { e.stopPropagation(); onToggleExpand(node.path) }}
              >
                <CaretRight size={12} />
              </span>
            ) : <span className="flex-shrink-0 w-3" />}
            <ThingIcon thing={thing} />
          </>
        ) : node.isDirectory ? (
          <span
            className="flex-shrink-0 text-muted transition-transform duration-150"
            style={{ transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)' }}
          >
            <CaretRight size={12} />
          </span>
        ) : (
          <span className="flex-shrink-0 w-3" />
        )}

        {/* File icon (folders show only the chevron) */}
        {!node.isDirectory && !thing && (
          <span className="flex-shrink-0" style={{ color: iconDef.color }}>
            {iconDef.icon}
          </span>
        )}

        {/* Name or rename input */}
        {!thing && isRenaming ? (
          <InlineEditInput
            ref={renameInputRef}
            className="flex-1 min-w-0 bg-surface-5 text-primary text-sm px-1 rounded border border-focus outline-none"
            value={renameValue}
            onChange={setRenameValue}
            onSubmit={commitRename}
            onCancel={() => setIsRenaming(false)}
            stopKeyPropagation
          />
        ) : modifiedLabel && modifiedTime ? (
          <div className="file-tree-dated-content min-w-0 flex-1">
            <div className="file-tree-date-layout">
              <span data-thing-name={thing ? '' : undefined} className={`truncate ${thing?.missing ? 'text-muted' : nameColorClass} ${decoration?.strike ? 'line-through' : ''}`}>{thing?.name ?? node.name}</span>
              <time className="text-muted" data-file-modified-time dateTime={modifiedTime.toISOString()}>{modifiedLabel}</time>
              {gitBadge}
            </div>
          </div>
        ) : (
          <span data-thing-name={thing ? '' : undefined} className={`truncate min-w-0 ${thing?.missing ? 'text-muted' : nameColorClass} ${decoration?.strike ? 'line-through' : ''}`}>
            {thing?.name ?? node.name}
          </span>
        )}

        {!modifiedLabel && gitBadge}

        {/* Loading indicator for lazy-loaded directories */}
        {isLoading && (
          <span className="text-xs text-muted ml-auto">...</span>
        )}
      </div>

      {/* Inline create input (shows as first child for directories, or sibling for files) */}
      {isCreating && (node.isDirectory ? isExpanded : true) && (
        <CreateFileForm
          ref={createInputRef}
          type={isCreating}
          value={createValue}
          onChange={setCreateValue}
          onSubmit={commitCreate}
          onCancel={() => setIsCreating(null)}
          paddingLeft={`${(node.isDirectory ? depth + 1 : depth) * 16 + 8}px`}
          iconSize={ICON_PROPS.size}
        />
      )}

      {/* Expanded children */}
      {node.isDirectory && isExpanded && (
        <div className="relative">
          <div
            className="absolute top-0 bottom-0 w-px bg-surface-5 pointer-events-none"
            style={{ left: `${depth * 16 + 8 + 5}px` }}
          />
          {children.map((child) => (
            <FileTreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              showModifiedTimes={showModifiedTimes}
              itemModifiedTimes={itemModifiedTimes}
              git={git}
              selectedPaths={selectedPaths}
              activeFileLocator={activeFileLocator}
              expandedPaths={expandedPaths}
              childrenCache={childrenCache}
              loadingPaths={loadingPaths}
              onSelect={onSelect}
              onFileOpen={onFileOpen}
              onToggleExpand={onToggleExpand}
              onExpand={onExpand}
              onDeletePaths={onDeletePaths}
              onTreeChanged={onTreeChanged}
              rootPath={rootPath}
              workspaceId={workspaceId}
              isPathVisible={isPathVisible}
              createRequest={createRequest}
              onCreateRequestHandled={onCreateRequestHandled}
              things={things}
              pinning={pinning}
            />
          ))}
        </div>
      )}

    </div>
  )
}
