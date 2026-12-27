// =============================================================================
// EditorPanel — Monaco Editor wrapper for CanvasIDE editor panels.
// Supports both regular editing and git diff viewing modes.
// =============================================================================

import { shareEditor } from '../lib/workspace/siblingViews'
import { editorFontOptions, followEditorFont } from '../lib/editorFont'
import { useEffect, useRef, useCallback, useState } from 'react'
import { EditorPanelHeader } from './EditorPanelHeader'
import { useRenderCount } from '../lib/perf/perfClient'
import log from '../lib/logger'
import { shownText, untaggedError } from '../../shared/i18n/messageError'
import { isMissingFileRead } from '../../shared/fileReadResult'
import * as monaco from 'monaco-editor'
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'
import type { EditorPanelProps } from './types'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import { mayAutofocusPanel, scheduleEditorFocus } from '../lib/editor/editorFocus'
import { ownsCanvasNodeFocus } from '../lib/activePanel'
import { useOptionalCanvasStoreApi, useOptionalCanvasStoreContext } from '../stores/CanvasStoreContext'
import { focusedNodeId } from '../stores/canvas/selectionModel'
import {
  registerEditorSave,
  unregisterEditorSave,
  markEditorActive,
  clearEditorActive,
  getActiveEditorPanelId,
} from '../lib/editor/editorSaveRegistry'
import { getActiveTheme, subscribeTheme } from '../lib/themeManager'
import type { Theme } from '../../shared/types'
import { takePendingReveal } from '../lib/editor/editorReveal'
import {
  getCachedModel,
  rememberModel,
  retainModel,
  releaseModel,
  resolveLoadedModel,
  markLoadFailed,
  clearLoadFailed,
} from '../lib/editor/modelCache'
import { takeFileReadAhead } from '../lib/loading/readAheadStore'
import { trackLoad } from '../lib/loading/loadQueue'
import { useFileSync } from '../lib/editor/useFileSync'
import EditorConflictBanner from './EditorConflictBanner'
import EditorUpdatingStrip from './EditorUpdatingStrip'
import EditorReloadControl from './EditorReloadControl'
import { MarkdownPreview, type PreviewFill } from './MarkdownPreview'
import { registerEditorWheelSurface } from '../lib/editor/editorWheelSurface'
import { useMarkdownPreviewLinks } from './useMarkdownPreviewLinks'
import { isLocalLocator, isRuntimeLocator } from '../../shared/runtimeLocator'
import { editorSelectionReaders, type EditorSelectionRead } from '../context/readers'
import { enclosingSymbols } from '../context/editorSymbols'
import {
  registerActiveEditor,
  unregisterActiveEditor,
  updateActiveEditorModel,
  updateActiveEditorPreview,
} from '../lib/editor/activeEditorRegistry'
import { parseDocumentHeadings, slugifyHeading } from '../lib/editor/parseDocumentHeadings'
import { EditorOutline } from './EditorOutline'
import { toggleEditorOutline } from '../lib/editor/toggleEditorOutline'
import {
  findPreviewHeading,
  headingAtPreviewTop,
  navigatePreviewHeading,
  previewHeadingElements,
  renderedHeadingOccurrence,
  renderedHeadingText,
  sourceLineForHeading,
} from '../lib/editor/previewHeadingNavigation'
import { createSourceLineHighlighter } from '../lib/editor/sourceLineHighlighter'
import { useT } from '../i18n'

// -----------------------------------------------------------------------------
// Editor font
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// Monaco worker setup for Electron (Vite bundler)
// -----------------------------------------------------------------------------

let monacoWorkersShuttingDown = false

if (typeof window !== 'undefined') {
  window.addEventListener(
    'beforeunload',
    () => {
      monacoWorkersShuttingDown = true
    },
    { once: true },
  )
}

// Vite bundles a worker only when it is referenced as a `?worker` import (or a
// relative `new URL()` into src/). The node_modules `new URL()` form used
// before copied Monaco's ESM worker files verbatim, leaving their internal
// `import "../../editor/editor.worker.js"` unresolved, so every language
// worker failed to start in the production build ("Could not create web
// worker(s)"): no TS/JSON/CSS/HTML language service, and no document symbols
// for the Context Service (REQ-012 AC6, [ASSUMPTION-04]).
type BundledWorkerConstructor = new (options?: { name?: string }) => Worker

function createMonacoWorker(WorkerConstructor: BundledWorkerConstructor, label: string): Worker {
  return new WorkerConstructor({ name: `monaco-${label || 'worker'}` })
}

function createBundledMonacoWorker(label: string): Worker {
  const normalizedLabel = label.toLowerCase()

  if (monacoWorkersShuttingDown) {
    return new Worker(new URL('../workers/noop.worker.ts', import.meta.url), {
      type: 'module',
      name: `monaco-${normalizedLabel || 'noop'}`,
    })
  }

  if (normalizedLabel === 'json' || normalizedLabel === 'jsonc') {
    return createMonacoWorker(JsonWorker, normalizedLabel)
  }

  if (normalizedLabel === 'css' || normalizedLabel === 'scss' || normalizedLabel === 'less') {
    return createMonacoWorker(CssWorker, normalizedLabel)
  }

  if (normalizedLabel === 'html' || normalizedLabel === 'handlebars' || normalizedLabel === 'razor') {
    return createMonacoWorker(HtmlWorker, normalizedLabel)
  }

  if (
    normalizedLabel === 'typescript'
    || normalizedLabel === 'javascript'
    || normalizedLabel === 'typescriptreact'
    || normalizedLabel === 'javascriptreact'
  ) {
    return createMonacoWorker(TsWorker, normalizedLabel)
  }

  return new Worker(new URL('../workers/editorService.worker.ts', import.meta.url), {
    type: 'module',
    name: `monaco-${normalizedLabel || 'worker'}`,
  })
}

const monacoGlobal = globalThis as typeof globalThis & {
  MonacoEnvironment?: Record<string, unknown> & {
    getWorker?: (moduleId: string, label: string) => Worker
  }
}

// MonacoEnvironment.getWorker is assigned once at module load. Monaco caches
// workers by label internally (one tsserver worker, one json worker, etc.) and
// reuses them across all editor instances — no per-panel worker spawn.
monacoGlobal.MonacoEnvironment = {
  ...(monacoGlobal.MonacoEnvironment ?? {}),
  getWorker: function (_: string, label: string) {
    try {
      return createBundledMonacoWorker(label)
    } catch (err) {
      log.error('[EditorPanel] Failed to create Monaco worker for label %s:', label, err)
      throw err
    }
  },
}

// -----------------------------------------------------------------------------
// Monaco theme — a single 'cate-active' theme built from the active unified
// Theme's `editor` block (base + syntax token rules + chrome colors).
// (Re)defining the same name and calling setTheme() re-themes every open editor.
// -----------------------------------------------------------------------------

const CATE_MONACO_THEME = 'cate-active'

function applyMonacoTheme(theme: Theme): void {
  monaco.editor.defineTheme(CATE_MONACO_THEME, {
    base: theme.editor.base,
    inherit: true,
    rules: theme.editor.tokens.map((t) => ({
      token: t.token,
      ...(t.foreground ? { foreground: t.foreground } : {}),
      ...(t.background ? { background: t.background } : {}),
      ...(t.fontStyle ? { fontStyle: t.fontStyle } : {}),
    })),
    colors: theme.editor.colors ?? {},
  })
}

// -----------------------------------------------------------------------------
// Language detection from file extension
// -----------------------------------------------------------------------------

function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase()
  if (!ext) return 'plaintext'

  const languages = monaco.languages.getLanguages()
  for (const lang of languages) {
    if (lang.extensions?.some((e) => e === `.${ext}` || e === ext)) {
      return lang.id
    }
  }

  const fallbackMap: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescriptreact',
    js: 'javascript',
    jsx: 'javascriptreact',
    json: 'json',
    md: 'markdown',
    py: 'python',
    rs: 'rust',
    go: 'go',
    rb: 'ruby',
    yml: 'yaml',
    yaml: 'yaml',
    toml: 'toml',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    css: 'css',
    scss: 'scss',
    less: 'less',
    html: 'html',
    htm: 'html',
    xml: 'xml',
    svg: 'xml',
    swift: 'swift',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    hpp: 'cpp',
    java: 'java',
    kt: 'kotlin',
    sql: 'sql',
    graphql: 'graphql',
    dockerfile: 'dockerfile',
    makefile: 'makefile',
  }

  return fallbackMap[ext] ?? 'plaintext'
}

// -----------------------------------------------------------------------------
// Helper: reconstruct original content from current content + unified diff
// -----------------------------------------------------------------------------

function reconstructOriginalFromDiff(currentContent: string, diff: string): string {
  if (!diff) return currentContent

  const currentLines = currentContent.split('\n')
  const diffLines = diff.split('\n')
  const originalLines: string[] = []

  let currentIdx = 0
  let i = 0

  // Skip diff headers (diff --git, index, ---, +++)
  while (i < diffLines.length && !diffLines[i].startsWith('@@')) {
    i++
  }

  while (i < diffLines.length) {
    const line = diffLines[i]

    if (line.startsWith('@@')) {
      const match = line.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
      if (match) {
        const newStart = parseInt(match[3], 10) - 1

        // Copy unchanged lines before this hunk
        while (currentIdx < newStart && currentIdx < currentLines.length) {
          originalLines.push(currentLines[currentIdx])
          currentIdx++
        }
      }
      i++
      continue
    }

    if (line.startsWith('-')) {
      // Line exists in original but was removed
      originalLines.push(line.slice(1))
      i++
    } else if (line.startsWith('+')) {
      // Line was added in modified — skip in original
      currentIdx++
      i++
    } else {
      // Context line
      originalLines.push(currentLines[currentIdx] ?? line.slice(1))
      currentIdx++
      i++
    }
  }

  // Copy remaining unchanged lines
  while (currentIdx < currentLines.length) {
    originalLines.push(currentLines[currentIdx])
    currentIdx++
  }

  return originalLines.join('\n')
}

// -----------------------------------------------------------------------------
// EditorPanel component
// -----------------------------------------------------------------------------

/** The load-error view's content for a file read that failed. */
function loadErrorFor(err: unknown, path: string, t: ReturnType<typeof useT>): { message: string; missing: boolean; unsupported?: boolean } {
  const missing = isMissingFileRead(err)
  const reason = (err as Error)?.message
  const unsupported = reason === 'CATE_BINARY_FILE' || reason === 'CATE_FILE_TOO_LARGE'
  if (!missing && !unsupported) log.error('[EditorPanel] Failed to read file:', path, untaggedError(err))
  return { missing, unsupported, message: missing ? t('panels:editor.loadError.missing') : unsupported ? t(reason === 'CATE_BINARY_FILE' ? 'panels:editor.loadError.binary' : 'panels:editor.loadError.tooLarge') : shownText(String(reason ?? err)) }
}

export default function EditorPanel({
  panelId,
  workspaceId,
  filePath,
  nodeId,
}: EditorPanelProps) {
  useRenderCount('EditorPanel')
  const t = useT()
  const containerRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const diffOverlayRef = useRef<HTMLDivElement>(null)
  const sourceLineHighlighterRef = useRef<ReturnType<typeof createSourceLineHighlighter> | null>(null)
  sourceLineHighlighterRef.current ??= createSourceLineHighlighter()
  const previewHeadingClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingPreviewHeadingRef = useRef<{ text: string; occurrence: number } | null>(null)

  const [markdownContent, setMarkdownContent] = useState('')
  const [loadError, setLoadError] = useState<{ message: string; missing: boolean; unsupported?: boolean } | null>(null)
  const [openExternalError, setOpenExternalError] = useState('')

  const workspaces = useAppStore((s) => s.workspaces)
  const ws = workspaces.find((w) => w.id === workspaceId)
  const diffMode = ws?.panels[panelId]?.diffMode
  // A panel someone (or the app) named shows that name in its header instead of the path.
  // Preview mode is kept per-panel in the store rather than as local state: a
  // single EditorPanel mount is reused across dock tabs (renderPanelComponent
  // creates the element without a key), so local state would leak the toggle
  // from one markdown file to the next. Keying it by panelId also keeps each
  // tab's choice independent across canvas switches.
  const markdownPreview = !!ws?.panels[panelId]?.markdownPreview
  const outlineOpen = !!ws?.panels[panelId]?.outlineOpen
  const setMarkdownPreview = useCallback(
    (next: boolean) =>
      useAppStore.getState().setPanelMarkdownPreview(workspaceId, panelId, next),
    [workspaceId, panelId],
  )

  // When this panel becomes the focused canvas node, move keyboard focus into
  // the editor so typing works without a second click — matching TerminalPanel
  // and BrowserPanel. (A panel with no CanvasStoreProvider — e.g. docked in a
  // detached window — reads as not-focused.) Retries across a few frames because
  // the Monaco instance is created asynchronously and may not exist yet when
  // focus first lands. Skipped in markdown-preview mode (no text surface).
  const canvasApi = useOptionalCanvasStoreApi()
  const focusEpoch = useOptionalCanvasStoreContext(s => s.focusEpoch, 0)
  const isFocused = useOptionalCanvasStoreContext((s) => focusedNodeId(s) === nodeId, false)
  useEffect(() => {
    if (!isFocused || markdownPreview) return
    return scheduleEditorFocus(
      canvasApi,
      () => editorRef.current ?? diffEditorRef.current,
      () => ownsCanvasNodeFocus(panelId, nodeId ? canvasApi?.getState().nodes[nodeId]?.dockLayout : null),
    )
  }, [isFocused, markdownPreview, canvasApi, focusEpoch, nodeId, panelId])
  const rootPath = ws?.rootPath
  const isMarkdown = !!filePath && /\.mdx?$/i.test(filePath)

  const highlightSourceLine = useCallback((lineNumber: number) => {
    const editor = editorRef.current
    if (editor) sourceLineHighlighterRef.current?.highlight(editor, lineNumber)
  }, [])

  const sourceHeadingLine = useCallback((text: string, occurrence = 0): number | null => {
    const model = editorRef.current?.getModel()
    return !model || model.isDisposed() ? null : sourceLineForHeading(model, text, occurrence)
  }, [])

  const previewHeadings = useCallback((): HTMLElement[] => {
    return previewHeadingElements(previewContainerRef.current)
  }, [])

  /** Act on a heading of the preview: now, or once a long document has filled in that far. */
  const withPreviewHeading = useCallback((text: string, occurrence: number, act: (heading: HTMLElement) => void) => {
    const find = () => findPreviewHeading(previewContainerRef.current, text, occurrence)
    const now = () => { const heading = find(); if (heading) act(heading) }
    if (previewFillRef.current?.filling()) previewFillRef.current.until(() => !!find(), now)
    else now()
  }, [])

  const scrollPreviewToHeading = useCallback((headingText: string, occurrenceIndex = 0) => withPreviewHeading(headingText, occurrenceIndex, () => {
    const editor = editorRef.current
    const model = editor?.getModel() ?? null
    const target = navigatePreviewHeading(previewContainerRef.current, model, editor, headingText, occurrenceIndex)
    if (!target) return
    if (previewHeadingClearTimerRef.current) clearTimeout(previewHeadingClearTimerRef.current)
    previewHeadings().forEach((heading) => heading.classList.remove('cate-preview-target-heading'))
    target.classList.add('cate-preview-target-heading')
    previewHeadingClearTimerRef.current = setTimeout(() => {
      target.classList.remove('cate-preview-target-heading')
      previewHeadingClearTimerRef.current = null
    }, 2200)
  }), [previewHeadings, withPreviewHeading])

  const toggleMarkdownPreview = useCallback(() => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!markdownPreview) {
      const cursorLine = editor?.getPosition()?.lineNumber ?? 1
      const headings = model && !model.isDisposed() ? parseDocumentHeadings(model, 6) : []
      const heading = headings.filter((candidate) => candidate.line <= cursorLine).at(-1)
      if (heading) {
        const occurrence = headings.filter((candidate) =>
          candidate.line < heading.line && slugifyHeading(candidate.text) === slugifyHeading(heading.text)
        ).length
        pendingPreviewHeadingRef.current = { text: heading.text, occurrence }
      }
      setMarkdownPreview(true)
      return
    }
    const target = headingAtPreviewTop(previewContainerRef.current)
    if (target) {
      const line = sourceHeadingLine(
        renderedHeadingText(target),
        renderedHeadingOccurrence(previewContainerRef.current, target),
      )
      if (line && editor) { editor.setPosition({ lineNumber: line, column: 1 }); editor.revealLineInCenter(line) }
    }
    setMarkdownPreview(false)
  }, [markdownPreview, setMarkdownPreview, sourceHeadingLine])

  const toggleOutline = useCallback(() => {
    toggleEditorOutline(workspaceId, panelId)
  }, [panelId, workspaceId])

  const markdownPreviewRef = useRef(markdownPreview)
  markdownPreviewRef.current = markdownPreview

  // Live accessor for our Monaco model, handed to the sync hook so it can read
  // and replace the buffer without owning the editor's lifecycle.
  const getModel = useCallback(() => editorRef.current?.getModel() ?? null, [])
  // Keep the markdown preview in step when the hook replaces the buffer from disk
  // (external reload / merge).
  const onExternalReplace = useCallback((content: string) => {
    if (markdownPreviewRef.current) setMarkdownContent(content)
  }, [])

  // The whole buffer↔disk lifecycle lives in this one hook: baseline tracking,
  // dirty state, external-change/delete conflicts, the guarded save, and the
  // reload / keep-mine / keep-both / restore resolutions.
  const sync = useFileSync({
    workspaceId,
    panelId,
    filePath,
    rootPath,
    diffMode,
    getModel,
    onExternalReplace,
    // A reopened copy that may be stale takes no keystroke until its file is read (REQ-017 AC2).
    onReadOnlyChange: (readOnly) => editorRef.current?.updateOptions(readOnly
      ? { readOnly: true, readOnlyMessage: { value: t('panels:editor.updating.readOnly') } }
      : { readOnly: false }),
  })
  const {
    conflict,
    showDiff,
    save,
    reload,
    keepMine,
    keepBoth,
    openDiff,
    closeDiff,
    saveToRestore,
    dismiss,
  } = sync

  // ---------------------------------------------------------------------------
  // Mount: create regular editor OR diff editor
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!containerRef.current) return

    applyMonacoTheme(getActiveTheme())
    monaco.editor.setTheme(CATE_MONACO_THEME)
    const { fontFamily, fontSize } = editorFontOptions(useSettingsStore.getState())

    // =======================================================================
    // DIFF MODE — Monaco diff editor
    // =======================================================================
    if (diffMode && filePath && rootPath) {
      const diffEditor = monaco.editor.createDiffEditor(containerRef.current, {
        theme: CATE_MONACO_THEME,
        fontFamily,
        fontSize,
        automaticLayout: false,
        readOnly: true,
        renderSideBySide: true,
        useInlineViewWhenSpaceIsLimited: false,
        scrollBeyondLastLine: false,
        minimap: { enabled: false },
        padding: { top: 8, bottom: 8 },
      })

      diffEditorRef.current = diffEditor
      const unregisterWheelSurface = registerEditorWheelSurface(
        containerRef.current, diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor(),
      )

      const layoutObserver = new ResizeObserver(() => {
        diffEditor.layout()
      })
      layoutObserver.observe(containerRef.current)

      const language = detectLanguage(filePath)
      const relativePath = filePath.startsWith(rootPath)
        ? filePath.slice(rootPath.length + 1)
        : filePath

      let cancelled = false

      const loadDiff = async () => {
        let modifiedContent = ''
        try {
          modifiedContent = await window.electronAPI.fsReadFile(filePath, workspaceId, true)
        } catch { /* empty */ }

        let originalContent = ''
        try {
          const diff = diffMode === 'staged'
            ? await window.electronAPI.gitDiffStaged(rootPath, relativePath, workspaceId)
            : await window.electronAPI.gitDiff(rootPath, relativePath, workspaceId)
          originalContent = reconstructOriginalFromDiff(modifiedContent, diff)
        } catch {
          originalContent = modifiedContent
        }

        if (cancelled) return

        const originalModel = monaco.editor.createModel(originalContent, language)
        const modifiedModel = monaco.editor.createModel(modifiedContent, language)

        diffEditor.setModel({
          original: originalModel,
          modified: modifiedModel,
        })
      }

      loadDiff()

      return () => {
        cancelled = true
        unregisterWheelSurface()
        layoutObserver.disconnect()
        const model = diffEditor.getModel()
        // Dispose the diff editor BEFORE its models — Monaco's DiffEditorWidget
        // still references them during teardown and throws "TextModel got disposed
        // before DiffEditorWidget model got reset" otherwise.
        diffEditor.dispose()
        model?.original?.dispose()
        model?.modified?.dispose()
        diffEditorRef.current = null
      }
    }

    // =======================================================================
    // REGULAR EDITOR
    // =======================================================================
    const editor = monaco.editor.create(containerRef.current, {
      theme: CATE_MONACO_THEME,
      fontFamily,
      fontSize,
      minimap: { enabled: false },
      automaticLayout: false,
      scrollBeyondLastLine: false,
      scrollbar: { useShadows: false },
      overviewRulerBorder: false,
      padding: { top: 8, bottom: 8 },
      lineNumbers: 'on',
      renderWhitespace: 'none',
      wordWrap: 'on',
    })

    const layoutObserver = new ResizeObserver(() => {
      editor.layout()
    })
    const unregisterWheelSurface = registerEditorWheelSurface(containerRef.current, editor)
    layoutObserver.observe(containerRef.current)

    editorRef.current = editor
    registerActiveEditor(workspaceId, panelId, editor)

    // Jump to a line/column requested by a terminal file-link click (one-shot).
    // Runs after the model is set so the reveal targets real content.
    const applyPendingReveal = () => {
      const reveal = takePendingReveal(panelId)
      if (!reveal) return
      try {
        editor.revealLineInCenter(reveal.line)
        editor.setPosition({ lineNumber: reveal.line, column: reveal.column ?? 1 })
        if (reveal.focus !== false && mayAutofocusPanel(canvasApi)) editor.focus()
      } catch { /* ignore reveal failures (e.g. line beyond EOF) */ }
    }

    let cancelled = false
    let createdModel: monaco.editor.ITextModel | null = null
    let modelRetained = false

    if (filePath) {
      // Reuse a warm model if our LRU has it, otherwise fall back to
      // monaco.editor.getModel(uri) in case Monaco itself still owns one
      // (e.g. across HMR boundaries). Models survive panel unmount in the
      // cache so reopening the same file is instant.
      // A remote/WSL file path is a `cate-runtime://<id>/<path>` locator;
      // monaco.Uri.file() would mangle it, so parse the URI directly. Bare
      // local paths keep using .file(). The LRU cache key is the raw filePath
      // string, which already distinguishes runtimes, so no cache change.
      const fileUri = isRuntimeLocator(filePath)
        ? monaco.Uri.parse(filePath)
        : monaco.Uri.file(filePath)
      let cached = getCachedModel(filePath) as monaco.editor.ITextModel | undefined
      if (!cached || cached.isDisposed()) {
        const byUri = monaco.editor.getModel(fileUri)
        if (byUri && !byUri.isDisposed()) {
          cached = byUri
          rememberModel(filePath, byUri)
        }
      }
      if (cached && !cached.isDisposed()) {
        retainModel(filePath)
        modelRetained = true
        editor.setModel(cached)
        updateActiveEditorModel(workspaceId, panelId)
        applyPendingReveal()
        // The warm model may be stale: nothing kept it current while this panel
        // was closed. Reconcile with disk — a clean buffer silently catches up, a
        // buffer with unsaved edits raises a conflict instead of being clobbered.
        // (resyncFromDisk recovers the real disk baseline from the model cache.)
        // A clean copy stays read-only until the read lands (REQ-017); a file
        // that can't be read shows the load-error view, as a first open does.
        const reopenedPath = filePath
        void sync.resyncFromDisk({ reopened: true }).then((result) => {
          if (cancelled || !result || result.ok) return
          setLoadError(loadErrorFor(result.error, reopenedPath, t))
          setOpenExternalError('')
        })
      } else {
        const language = detectLanguage(filePath)
        const targetPath = filePath
        const loadEnded = trackLoad()
        const read = () => window.electronAPI.fsReadFile(filePath, workspaceId, true)
        // Read before this panel was shown: used if the file is still there, then checked against it below.
        const ahead = takeFileReadAhead<string>(panelId, filePath)
        // Taken before the read, so a reopen can tell the file is unchanged (REQ-017).
        const statBefore = ahead === undefined ? sync.statDisk(filePath) : undefined
        const content = ahead === undefined ? read()
          : window.electronAPI.fsProbe(filePath, workspaceId).then(found => found.status === 'ok' && found.isFile ? ahead : read())
        content
          .then((content) => {
            if (cancelled) return
            clearLoadFailed(targetPath)
            setLoadError(null)
            // Pass the file URI so Monaco indexes the model by it; this enables
            // monaco.editor.getModel(uri) reuse on later opens. When two panels
            // open the same uncached file concurrently the URI is already taken,
            // so reuse that model instead of letting createModel() throw.
            const model = resolveLoadedModel(
              () => monaco.editor.getModel(fileUri),
              () => monaco.editor.createModel(content, language, fileUri),
            )
            createdModel = model
            rememberModel(targetPath, model)
            retainModel(targetPath)
            modelRetained = true
            editor.setModel(model)
            updateActiveEditorModel(workspaceId, panelId)
            // A detached/restored panel can start in preview mode before its
            // file loads. Replace the initial empty preview with the real model.
            if (markdownPreviewRef.current) setMarkdownContent(model.getValue())
            // Freshly read from disk — this is our sync point for the save guard.
            sync.noteLoaded(content, statBefore)
            if (ahead !== undefined) void sync.resyncFromDisk()
            applyPendingReveal()
          })
          .catch((err) => {
            if (cancelled) return
            // Do NOT cache a placeholder model under the real path or its URI —
            // a later open would hit the cache and show the file as empty, and a
            // Cmd+S from that empty buffer would overwrite the real file. Mark
            // the path as failed (blocks save) and surface a visible error.
            markLoadFailed(targetPath)
            setLoadError(loadErrorFor(err, targetPath, t))
            setOpenExternalError('')
          })
          .finally(loadEnded)
      }
    } else {
      const restored = useAppStore.getState().workspaces
        .find((w) => w.id === workspaceId)?.panels[panelId]?.unsavedContent ?? ''
      const model = monaco.editor.createModel(restored, 'plaintext')
      createdModel = model
      editor.setModel(model)
      updateActiveEditorModel(workspaceId, panelId)
      if (restored) {
        sync.noteUserEdit()
      }
    }

    // Track which editor most recently held text focus so the window-level
    // Cmd+S handler can route to the correct panel even after focus moves
    // off the textarea (e.g. clicking the markdown preview toggle).
    const focusDisposable = editor.onDidFocusEditorText(() => {
      markEditorActive(panelId)
    })

    const shared = shareEditor(editor, panelId, () => sync.resyncFromDisk())
    let unsavedSaveTimer: ReturnType<typeof setTimeout> | null = null
    const changeDisposable = editor.onDidChangeModelContent(() => {
      // A disk-driven reload/merge (in useFileSync) replaces the model value;
      // that isn't a user edit, so don't flip the panel to dirty.
      if (sync.isExternalReplace()) return
      sync.noteUserEdit()
      shared.changed()

      // Persist scratch-editor content to the store (debounced) so it
      // survives canvas/workspace switches and app restarts.
      if (!sync.filePathRef.current) {
        if (unsavedSaveTimer) clearTimeout(unsavedSaveTimer)
        unsavedSaveTimer = setTimeout(() => {
          const value = editor.getModel()?.getValue() ?? ''
          useAppStore.getState().setPanelUnsavedContent(workspaceId, panelId, value || undefined)
        }, 300)
      }
    })

    return () => {
      cancelled = true
      unregisterWheelSurface()
      layoutObserver.disconnect()
      shared.dispose()
      changeDisposable.dispose()
      focusDisposable.dispose()
      clearEditorActive(panelId)
      if (unsavedSaveTimer) {
        clearTimeout(unsavedSaveTimer)
        unsavedSaveTimer = null
      }
      if (!filePath) {
        const value = editor.getModel()?.getValue() ?? ''
        useAppStore.getState().setPanelUnsavedContent(workspaceId, panelId, value || undefined)
      }
      if (filePath && modelRetained) {
        releaseModel(filePath)
      } else if (!filePath && createdModel && !createdModel.isDisposed()) {
        createdModel.dispose()
      }
      // Drop any failed-load marker so a remount retries the read from disk
      // instead of staying permanently blocked.
      if (filePath) clearLoadFailed(filePath)
      unregisterActiveEditor(workspaceId, panelId)
      editor.dispose()
      editorRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, workspaceId, diffMode])

  // ---------------------------------------------------------------------------
  // Listen for save-file custom event
  // ---------------------------------------------------------------------------

  useEffect(() => {
    // Cmd+S / Ctrl+S broadcasts a window-wide `save-file` event. Without a
    // gate every mounted EditorPanel would react — and for an untitled
    // buffer that would open a Save-As picker for each scratch editor on
    // the canvas. We route the event to whichever editor most recently held
    // Monaco text focus (tracked in editorSaveRegistry). This survives the
    // user clicking off the textarea onto e.g. the markdown preview toggle,
    // which would defeat a raw `hasTextFocus()` check.
    const handler = () => {
      if (getActiveEditorPanelId() === panelId) save()
    }
    window.addEventListener('save-file', handler)
    registerEditorSave(panelId, save)
    return () => {
      window.removeEventListener('save-file', handler)
      unregisterEditorSave(panelId)
    }
  }, [save, panelId])

  // Context Service REQ-012 AC1: a selection reader keyed by panelId, registered
  // beside the save handler. It reads the live Monaco instance (the modified
  // editor in a diff view) at the key press and exposes the preview container
  // for preview-mode DOM selections (REQ-013).
  const previewContainerRef = useRef<HTMLDivElement>(null)
  const previewFillRef = useRef<PreviewFill>(null)

  const previewLinks = useMarkdownPreviewLinks({
    panelId,
    workspaceId,
    filePath,
    rootPath,
    editorRef,
    previewContainerRef,
    isPreviewShowing: () => markdownPreviewRef.current && isMarkdown,
    isPreviewFilling: () => !!previewFillRef.current?.filling(),
    scrollPreviewToHeading,
  })
  useEffect(() => {
    updateActiveEditorPreview(workspaceId, panelId, {
      markdownPreview: markdownPreview && isMarkdown,
      toggleMarkdownPreview,
      filePath,
      scrollPreviewToHeading,
      highlightSourceLine,
    })
  }, [filePath, highlightSourceLine, isMarkdown, markdownPreview, panelId, scrollPreviewToHeading, toggleMarkdownPreview, workspaceId])

  useEffect(() => () => {
    if (previewHeadingClearTimerRef.current) clearTimeout(previewHeadingClearTimerRef.current)
    sourceLineHighlighterRef.current?.dispose()
    sourceLineHighlighterRef.current = null
  }, [])
  useEffect(() => {
    editorSelectionReaders.register(panelId, (): EditorSelectionRead => {
      const editor = editorRef.current ?? diffEditorRef.current?.getModifiedEditor() ?? null
      const model = editor?.getModel() ?? null
      const position = editor?.getPosition() ?? null
      const selected = editor?.getSelection() ?? null
      const selection = selected && model && !selected.isEmpty()
        ? {
            range: {
              startLine: selected.getStartPosition().lineNumber,
              startColumn: selected.getStartPosition().column,
              endLine: selected.getEndPosition().lineNumber,
              endColumn: selected.getEndPosition().column,
            },
            text: model.getValueInRange(selected),
          }
        : null
      return {
        filePath: filePath ?? null,
        languageId: model?.getLanguageId() ?? 'plaintext',
        mode: markdownPreviewRef.current && isMarkdown ? 'preview' : 'source',
        cursor: position ? { line: position.lineNumber, column: position.column } : null,
        selection,
        lines: () => model?.getLinesContent() ?? [],
        previewContainer: previewContainerRef.current,
        enclosingSymbols: model ? (line, column) => enclosingSymbols(model, line, column) : null,
      }
    })
    return () => editorSelectionReaders.unregister(panelId)
  }, [panelId, filePath, isMarkdown])

  // ---------------------------------------------------------------------------
  // Watch settings changes: editor font size / family
  // ---------------------------------------------------------------------------

  useEffect(() => followEditorFont(
    () => [editorRef.current, diffEditorRef.current],
    () => monaco.editor.remeasureFonts(),
  ), [])

  // ---------------------------------------------------------------------------
  // Sync markdown content when preview is toggled on
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (markdownPreview && isMarkdown) {
      const model = editorRef.current?.getModel()
      if (model && !model.isDisposed()) {
        setMarkdownContent(model.getValue())
      } else if (filePath) {
        window.electronAPI.fsReadFile(filePath, workspaceId, true).then(setMarkdownContent).catch(() => {})
      }
    } else {
      // Re-layout Monaco after unhiding — dimensions may have changed while hidden
      editorRef.current?.layout()
      diffEditorRef.current?.layout()
    }
  }, [markdownPreview, isMarkdown, filePath, previewHeadings, withPreviewHeading, workspaceId])

  // The pending source→preview carry scroll must wait for the preview content:
  // scheduling it in the toggle effect would fire against an empty preview and —
  // for a sub-WHOLE_MAX document, whose single-shot now() registers no retry —
  // the scroll would be lost. Keying on markdownContent runs it once the
  // content is actually on screen.
  useEffect(() => {
    if (!markdownPreview || !markdownContent) return
    const pending = pendingPreviewHeadingRef.current
    if (!pending) return
    pendingPreviewHeadingRef.current = null
    requestAnimationFrame(() => withPreviewHeading(pending.text, pending.occurrence, target => target.scrollIntoView({ behavior: 'smooth', block: 'start' })))
  }, [markdownPreview, markdownContent, withPreviewHeading])

  // ---------------------------------------------------------------------------
  // Diff overlay — disk (original) ⇆ unsaved buffer (modified), read-only.
  // Mounted only while the user has the diff open on a `changed` conflict.
  // (The buffer↔disk watch, reload, and conflict logic all live in useFileSync.)
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!showDiff || conflict?.kind !== 'changed' || !diffOverlayRef.current) return

    const { fontFamily, fontSize } = editorFontOptions(useSettingsStore.getState())
    const language = filePath ? detectLanguage(filePath) : 'plaintext'
    const bufferValue = editorRef.current?.getModel()?.getValue() ?? ''

    const original = monaco.editor.createModel(conflict.diskContent ?? '', language)
    const modified = monaco.editor.createModel(bufferValue, language)
    const diff = monaco.editor.createDiffEditor(diffOverlayRef.current, {
      theme: CATE_MONACO_THEME,
      fontFamily,
      fontSize,
      readOnly: true,
      renderSideBySide: true,
      automaticLayout: false,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      renderOverviewRuler: false,
      overviewRulerLanes: 0,
      scrollbar: {
        verticalScrollbarSize: 8,
        horizontalScrollbarSize: 8,
        verticalSliderSize: 8,
        horizontalSliderSize: 8,
      },
      padding: { top: 8, bottom: 8 },
    })
    diff.setModel({ original, modified })
    const unregisterWheelSurface = registerEditorWheelSurface(
      diffOverlayRef.current, diff.getOriginalEditor(), diff.getModifiedEditor(),
    )

    const layoutObserver = new ResizeObserver(() => diff.layout())
    layoutObserver.observe(diffOverlayRef.current)

    return () => {
      unregisterWheelSurface()
      layoutObserver.disconnect()
      diff.dispose()
      original.dispose()
      modified.dispose()
    }
  }, [showDiff, conflict, filePath])

  // ---------------------------------------------------------------------------
  // Watch app theme changes and update Monaco theme
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const unsub = subscribeTheme((t) => {
      applyMonacoTheme(t)
      monaco.editor.setTheme(CATE_MONACO_THEME)
    })
    return unsub
  }, [])

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="flex h-full w-full min-w-0">
      <div className="flex min-w-0 flex-1 flex-col">
        {!diffMode && (
          <EditorPanelHeader outlineOpen={outlineOpen} toggleOutline={toggleOutline} isMarkdown={isMarkdown} markdownPreview={markdownPreview} toggleMarkdownPreview={toggleMarkdownPreview} reload={<EditorReloadControl panelId={panelId} filePath={filePath} diffMode={diffMode} onReload={sync.reloadFromDisk} isReloading={sync.isReloading} message={sync.reloadMessage} error={sync.reloadError} />} search={() => { editorRef.current?.focus(); void editorRef.current?.getAction('actions.find')?.run() }} />
        )}
        {conflict && !diffMode && (
          <EditorConflictBanner
            kind={conflict.kind}
            showDiff={showDiff}
            onReload={reload}
            onKeepMine={keepMine}
            onKeepBoth={keepBoth}
            onViewDiff={openDiff}
            onCloseDiff={closeDiff}
            onSaveToRestore={saveToRestore}
            onDismiss={dismiss}
          />
        )}
        {sync.updating === 'shown' && !diffMode && <EditorUpdatingStrip />}
        <div className="flex-1 min-h-0 relative">
          {showDiff && conflict?.kind === 'changed' && (
            <div className="absolute inset-0 z-30 bg-surface-1">
              <div ref={diffOverlayRef} data-editor-wheel-surface className="w-full h-full" />
            </div>
          )}
          {markdownPreview && isMarkdown && (
            <MarkdownPreview content={markdownContent} containerRef={previewContainerRef} fillRef={previewFillRef} onLinkClick={previewLinks.onLinkClick} missingLink={previewLinks.notice} />
          )}
          {loadError && !diffMode && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-1 bg-surface-1 px-6 text-center">
              <div className="text-[13px] font-medium text-primary">{t(loadError.missing ? 'panels:editor.loadError.missingTitle' : 'panels:editor.loadError.title')}</div>
              <div className="text-[12px] text-secondary break-all">{loadError.message}</div>
              {loadError.unsupported && filePath && (isLocalLocator(filePath) ? (
                <button className="text-xs text-secondary underline hover:text-primary" onClick={() => {
                  setOpenExternalError('')
                  void window.electronAPI.shellOpenPath(filePath, workspaceId, true).catch((error) => setOpenExternalError(String(error.message ?? error)))
                }}>{t('panels:editor.loadError.openExternal')}</button>
              ) : <div className="text-xs text-secondary">{t('panels:editor.loadError.remote')}</div>)}
              {openExternalError && <div className="text-xs text-secondary break-all">{openExternalError}</div>}
            </div>
          )}
          <div ref={containerRef} data-testid="editor-source" data-editor-wheel-surface className={`w-full h-full ${(markdownPreview && isMarkdown) || loadError ? 'hidden' : ''}`} style={sync.updating === 'shown' ? { opacity: 0.5 } : undefined} />
        </div>
      </div>
      {outlineOpen && !diffMode && <EditorOutline key={panelId} workspaceId={workspaceId} panelId={panelId}
        preferredWidth={ws?.panels[panelId]?.outlineWidth} />}
    </div>
  )
}
