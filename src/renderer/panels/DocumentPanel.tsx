import { inlineImage } from './inlineImage'
import { subscribeDocumentPage } from '../lib/workspace/resourceOpen'
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PanelProps } from './types'
import { useAppStore } from '../stores/appStore'
import { useOptionalCanvasStoreApi } from '../stores/CanvasStoreContext'
import { ArrowClockwise, ArrowLeft, ArrowRight, ArrowSquareOut, ArrowsOut, Minus, Plus, SidebarSimple } from '@phosphor-icons/react'
import { errorMessage } from '../lib/errorMessage'
import { sameBytes, viewedArrayBuffer } from './documentBytes'
import { takeFileReadAhead } from '../lib/loading/readAheadStore'
import { trackLoad } from '../lib/loading/loadQueue'
import { convertDocxToHtml, docxLinkAction, type Mammoth } from './docxHtml'
import { useSettingsStore } from '../stores/settingsStore'
import { isStaleBuildError } from '../lib/staleBuild'
import { pathDisplayName } from '../lib/fs/displayPath'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { PanelTitleControls, PanelZoomBadge } from './panelChrome'
import { Tooltip } from '../ui/Tooltip'
import { createPortal } from 'react-dom'
import { documentPageReaders } from '../context/readers'
import { useT } from '../i18n'
import { DocumentErrorState, DocumentFailedState } from './documentStates'
import { HEADER_FOCUS_RING } from './MediaHeaderControls'
import { MediaDocument } from './MediaDocument'
import { isMediaDocumentType } from '../lib/fs/fileRouting'
import { mediaKindForPath, type MediaKind } from '../../shared/media/mediaTypes'
import { registerDocumentReloader } from '../document/documentHostMethods'
import { usePanelReload } from './panelReload'
import { useUIStateStore } from '../stores/uiStateStore'
import { PdfThumbnails } from './pdf/PdfThumbnails'
import { PdfStripDivider } from './pdf/PdfStripDivider'
import { fitScale } from './pdf/pdfFit'
import { PdfPagesWindowHost, type PagesSource, type PdfPagesWindowHandle } from './pdf/PdfPagesWindowHost'
import { createSettleTimer } from './pdf/thumbnailRenderQueue'
import { applyLastChoice, clampStripWidth, isStripNarrow, lastChoiceFrom, readPagesWindow, readThumbnailsState, readThumbnailsWidth, stripCardWidth, stripMaxWidth, stripSpacing, STRIP_DEFAULT_WIDTH, type PagesWindowState, type ThumbnailsState } from './pdf/stripLayout'

/** REQ-015 AC3: put a Word or image panel back where it was scrolled once the
 *  new content has painted (Word converts asynchronously). The browser clamps
 *  to the new content's size. */
function restoreScroll(body: React.RefObject<HTMLDivElement | null>, scroll: { top: number; left: number }): void {
  let frames = 0
  const step = () => {
    const scroller = body.current?.querySelector<HTMLElement>('.overflow-auto')
    if (scroller && (scroller.scrollHeight > scroller.clientHeight || frames > 30)) {
      scroller.scrollTop = scroll.top
      scroller.scrollLeft = scroll.left
      const target = Math.min(scroll.top, Math.max(0, scroller.scrollHeight - scroller.clientHeight))
      if (frames > 3 && Math.abs(scroller.scrollTop - target) <= 1) return
    }
    if (++frames < 60) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

// The compatibility worker polyfills Math.sumPrecise for embedded font decoding in Electron.
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

// ---------------------------------------------------------------------------
// Magic-byte file type detection
// ---------------------------------------------------------------------------

type DocumentType = 'pdf' | 'docx' | 'image' | 'video' | 'audio'

interface DetectedType {
  documentType: DocumentType
  mimeType: string
}

function detectTypeFromBytes(bytes: Uint8Array): DetectedType | null {
  if (bytes.length < 4) return null

  // PDF: starts with %PDF
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return { documentType: 'pdf', mimeType: 'application/pdf' }
  }

  // JPEG: starts with FF D8 FF
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return { documentType: 'image', mimeType: 'image/jpeg' }
  }

  // PNG: starts with 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
    return { documentType: 'image', mimeType: 'image/png' }
  }

  // GIF: starts with GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { documentType: 'image', mimeType: 'image/gif' }
  }

  // WebP: starts with RIFF....WEBP
  if (bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return { documentType: 'image', mimeType: 'image/webp' }
  }

  // BMP: starts with BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4D) {
    return { documentType: 'image', mimeType: 'image/bmp' }
  }

  // TIFF: starts with II (little-endian) or MM (big-endian)
  if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2A && bytes[3] === 0x00) ||
      (bytes[0] === 0x4D && bytes[1] === 0x4D && bytes[2] === 0x00 && bytes[3] === 0x2A)) {
    return { documentType: 'image', mimeType: 'image/tiff' }
  }

  // ICO: starts with 00 00 01 00
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return { documentType: 'image', mimeType: 'image/x-icon' }
  }

  // SVG: look for <?xml or <svg near the start
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 256))
  if (head.includes('<svg') || (head.includes('<?xml') && head.includes('<svg'))) {
    return { documentType: 'image', mimeType: 'image/svg+xml' }
  }

  // DOCX (ZIP with PK signature — check for word/ entry marker)
  if (bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const asText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 2000))
    if (asText.includes('word/')) {
      return { documentType: 'docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// Sub-viewers
// ---------------------------------------------------------------------------

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function ImageViewer({ data, mimeType, fileName }: { data: Uint8Array; mimeType: string; fileName: string }) {
  const dataUrl = useMemo(() => {
    const b64 = uint8ToBase64(data)
    return `data:${mimeType};base64,${b64}`
  }, [data, mimeType])

  return <Picture src={dataUrl} fileName={fileName} />
}

function Picture({src,fileName}:{src:string;fileName:string}) {
  return (
    <div data-image-viewer className="flex-1 flex items-center justify-center overflow-auto p-4 media-preview-backdrop">
      <img
        data-testid="document-image"
        src={src}
        alt={fileName}
        className="max-w-full max-h-full object-contain rounded"
        draggable={false}
      />
    </div>
  )
}

function PdfControl({ label, children, className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <Tooltip label={label}><button type="button" aria-label={label} {...props} className={`inline-flex h-[16px] w-[16px] items-center justify-center rounded-[4px] enabled:hover:bg-hover disabled:opacity-40 ${HEADER_FOCUS_RING} ${className}`}>{children}</button></Tooltip>
}

function safeMatches(el: Element, selector: string): boolean {
  try { return el.matches(selector) } catch { return false }
}

/** Build Spec C-1: a pressed thumbnails button, as a selected HeaderSegmented segment. */
const PRESSED = 'aria-pressed:bg-surface-4 aria-pressed:text-primary enabled:aria-pressed:hover:bg-surface-4'

/** REQ-005 AC5: a value once it has been still for `ms`. */
function useSettled<T>(value: T, ms = 150): T {
  const [settled, setSettled] = useState(value)
  const latest = useRef(value)
  latest.current = value
  const timer = useMemo(() => createSettleTimer(() => setSettled(latest.current), ms), [ms])
  useEffect(() => { timer.poke() }, [value, timer])
  useEffect(() => () => timer.cancel(), [timer])
  return settled
}

export type ThumbnailsPatch = { pdfThumbnails?: ThumbnailsState; pdfThumbnailsWidth?: number }

const MAX_WORKSPACE_ZOOM_PIXELS = 16_777_216
const MAX_WORKSPACE_ZOOM_EDGE = 8192

function PdfViewer({ panelId, nodeId, data, initialPage, pageAfterReload, onPageChange, controlsHost, thumbnails, thumbnailsWidth, onThumbnails, onFirstLoad, onPopOut, onPagesSource, onRetry }: { panelId: string; nodeId?: string; data: Uint8Array; initialPage?: number; pageAfterReload?: number; onPageChange?: (page: number) => void; controlsHost: HTMLSpanElement | null; thumbnails?: ThumbnailsState; thumbnailsWidth?: number; onThumbnails: (patch: ThumbnailsPatch) => void; onFirstLoad: () => void; onPopOut: () => void; onPagesSource: (source: PagesSource | null) => void; onRetry?: () => Promise<boolean> }) {
  const t = useT()
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasApi = useOptionalCanvasStoreApi()
  const zoomApi = nodeId ? canvasApi : null
  const [workspaceScale, setWorkspaceScale] = useState(() => Math.max(1, zoomApi?.getState().zoomLevel ?? 1))
  useEffect(() => {
    const update = () => setWorkspaceScale(Math.max(1, zoomApi?.getState().zoomLevel ?? 1))
    update()
    if (!zoomApi) return
    // Let the workspace scale the current bitmap during the zoom gesture.
    const timer = createSettleTimer(update)
    const unsubscribe = zoomApi.subscribe((state, prev) => {
      if (state.zoomLevel !== prev.zoomLevel) timer.poke()
    })
    return () => {
      unsubscribe()
      timer.cancel()
    }
  }, [zoomApi])

  const onFirstLoadRef = useRef(onFirstLoad)
  onFirstLoadRef.current = onFirstLoad
  // PDF Thumbnails INV-04: thumbnail renders are cancelled before their document is destroyed.
  const thumbnailCancellers = useRef(new Set<() => void>())
  const registerCanceller = useCallback((cancel: () => void) => {
    thumbnailCancellers.current.add(cancel)
    return () => { thumbnailCancellers.current.delete(cancel) }
  }, [])
  const [pdf, setPdf] = useState<pdfjsLib.PDFDocumentProxy | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  // Context Service REQ-016 AC1: the panel registers the page reader; the
  // viewer reports its current page (a PDF still loading reports 1).
  useEffect(() => { onPageChange?.(currentPage) }, [currentPage, onPageChange])
  const [numPages, setNumPages] = useState(0)
  useEffect(() => {
    if (!pdf || !numPages) return
    return subscribeDocumentPage(panelId, page => {
      // Same rule as a fresh open: a page that doesn't exist opens page 1.
      setCurrentPage(Number.isInteger(page) && page >= 1 && page <= numPages ? page : 1)
    })
  }, [panelId, pdf, numPages])
  const [error, setError] = useState<string | null>(null)
  const [scale, setScale] = useState(1.5)
  const [fit, setFit] = useState(true)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const measure = () => setSize({ width: container.clientWidth, height: container.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [error])
  const [reloadKey, setReloadKey] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null)

  useEffect(() => {
    let cancelled = false
    const cancellers = thumbnailCancellers.current
    setError(null)
    // pdf.js takes the bytes it is given (it transfers their buffer to its worker), so each load gets
    // its own copy: a retry or a second load of the same bytes would otherwise find them detached.
    const loadingTask = pdfjsLib.getDocument({ data: data.slice() })
    loadingTask.promise.then((doc) => {
      if (cancelled) return
      setPdf(doc)
      setNumPages(doc.numPages)
      // PDF Thumbnails REQ-008 AC3: a panel with no strip state takes the last choice, on its first good load only.
      onFirstLoadRef.current()
      // PPTX Presentations REQ-015 AC3: a reload keeps its page, or the last page if there are fewer now.
      if (pageAfterReload !== undefined) setCurrentPage(Math.max(1, Math.min(pageAfterReload, doc.numPages)))
      else setCurrentPage(Number.isInteger(initialPage) && initialPage! >= 1 && initialPage! <= doc.numPages ? initialPage! : 1)
    }).catch((err) => {
      if (!cancelled) setError(errorMessage(err, t('panels:document.pdf.openFailed')))
    })
    return () => {
      cancelled = true
      for (const cancel of cancellers) cancel()
      // destroy() rejects the in-flight promise (ERR: "Worker was destroyed"),
      // which surfaces as an unhandled rejection — once per open under
      // StrictMode's double-invoke. Swallow it: the task is being torn down.
      loadingTask.destroy().catch(() => {})
    }
  // pageAfterReload is read when new bytes arrive; it changes together with data.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, reloadKey, initialPage, t])

  useEffect(() => {
    if (!pdf || !canvasRef.current) return
    let cancelled = false

    if (renderTaskRef.current) {
      renderTaskRef.current.cancel()
      renderTaskRef.current = null
    }

    // A document destroyed mid-reload can throw here rather than reject: treat it as nothing to draw.
    Promise.resolve().then(() => pdf.getPage(currentPage)).then((page) => {
      if (cancelled || !canvasRef.current) return
      const base = page.getViewport({ scale: 1 })
      const fitted = fitScale(base, size, scale)
      const renderScale = fit ? fitted : scale
      if (fit && renderScale !== scale) setScale(renderScale)
      const viewport = page.getViewport({ scale: renderScale })
      const canvas = canvasRef.current
      const ctx = canvas.getContext('2d')!
      const dpr = window.devicePixelRatio || 1
      // Bound the extra pixels from workspace zoom, retaining the ordinary
      // PDF zoom resolution even if the page is already over the budget.
      const outputScale = Math.max(dpr, Math.min(
        dpr * workspaceScale,
        Math.sqrt(MAX_WORKSPACE_ZOOM_PIXELS / (viewport.width * viewport.height)),
        MAX_WORKSPACE_ZOOM_EDGE / Math.max(viewport.width, viewport.height),
      ))
      canvas.width = Math.floor(viewport.width * outputScale)
      canvas.height = Math.floor(viewport.height * outputScale)
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`

      const task = page.render({ canvasContext: ctx, viewport, canvas, transform: [outputScale, 0, 0, outputScale, 0, 0] })
      renderTaskRef.current = task
      task.promise.catch(() => {})
    }).catch((err) => {
      if (!cancelled) setError(errorMessage(err, t('panels:document.pdf.renderFailed')))
    })

    return () => { cancelled = true }
  }, [pdf, currentPage, scale, fit, size, workspaceScale, t])

  // PDF Thumbnails REQ-005, REQ-006: the body's width decides the strip's limits and whether it steps aside.
  const bodyRef = useRef<HTMLDivElement>(null)
  const [bodyWidth, setBodyWidth] = useState(0)
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = () => setBodyWidth(body.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [error])
  const [liveWidth, setLiveWidth] = useState<number | null>(null)
  const limit = bodyWidth > 0 ? bodyWidth : Number.POSITIVE_INFINITY
  const stripWidth = clampStripWidth(liveWidth ?? thumbnailsWidth ?? STRIP_DEFAULT_WIDTH, limit)
  const settledWidth = useSettled(stripWidth)
  const narrow = bodyWidth > 0 && isStripNarrow(bodyWidth)
  const stripShown = thumbnails === 'docked' && !narrow && !!pdf && numPages > 0
  const docked = thumbnails === 'docked'
  const commitWidth = (width: number) => { setLiveWidth(null); onThumbnails({ pdfThumbnailsWidth: width }) }
  const popped = thumbnails === 'popped'

  // PDF Thumbnails REQ-010, REQ-013: the page window shows this document and page, and shows a page
  // by the same state change as the strip. Nothing while the PDF has failed (Build Spec G-4).
  const onPagesSourceRef = useRef(onPagesSource)
  onPagesSourceRef.current = onPagesSource
  useEffect(() => {
    onPagesSourceRef.current(pdf && numPages && !error ? { pdf, numPages, currentPage, showPage: setCurrentPage, registerCanceller } : null)
  }, [pdf, numPages, currentPage, error, registerCanceller])
  useEffect(() => () => onPagesSourceRef.current(null), [])

  if (error) {
    return (
      <DocumentErrorState
        message={error}
        onRetry={() => {
          setPdf(null)
          setNumPages(0)
          // Try again reads the file again, so a file fixed on disk opens; without a file it re-parses the bytes it has.
          if (onRetry) void onRetry()
          else setReloadKey((k) => k + 1)
        }}
      />
    )
  }

  return (
    <div className="flex-1 flex flex-col min-h-0" onKeyDown={event => {
      const target = event.target as HTMLElement
      if (!containerRef.current?.contains(target) && !controlsHost?.contains(target)) return
      if (target.matches('input, textarea, select, [contenteditable="true"]') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 0
      if (!delta || !numPages) return
      event.preventDefault()
      event.stopPropagation()
      setCurrentPage(page => Math.max(1, Math.min(numPages, page + delta)))
    }}>
      {controlsHost && createPortal(<>
        {/* While the thumbnails are in their own window there is no strip here to show or hide, and
            closing that window docks them back (REQ-009 AC3), so the group is not shown. */}
        {pdf && !popped && (
          <div role="group" aria-label={t('panels:document.pdf.thumbnails')} className="inline-flex h-[22px] items-center gap-[2px] rounded-[6px] border border-subtle bg-surface-2 p-[2px] text-[11px] tabular-nums text-secondary">
            <PdfControl
              label={t(docked ? 'panels:document.pdf.hideThumbnails' : 'panels:document.pdf.showThumbnails')}
              aria-pressed={docked}
              data-pdf-thumbnails-toggle
              // REQ-001 AC5: Space presses it only when it was focused by keyboard (useShortcuts).
              onFocus={event => event.currentTarget.toggleAttribute('data-keyboard-focus', safeMatches(event.currentTarget, ':focus-visible'))}
              onBlur={event => event.currentTarget.removeAttribute('data-keyboard-focus')}
              className={PRESSED}
              onClick={() => onThumbnails({ pdfThumbnails: docked ? 'hidden' : 'docked' })}
            ><SidebarSimple size={13} /></PdfControl>
            {/* REQ-009: pop out to the page window. */}
            <PdfControl
              label={t('panels:document.pdf.popOut')}
              data-pdf-pages-popout
              // As the thumbnails button: Space presses it only when it was focused by keyboard (useShortcuts).
              onFocus={event => event.currentTarget.toggleAttribute('data-keyboard-focus', safeMatches(event.currentTarget, ':focus-visible'))}
              onBlur={event => event.currentTarget.removeAttribute('data-keyboard-focus')}
              onClick={onPopOut}
            ><ArrowSquareOut size={13} /></PdfControl>
          </div>
        )}
        <div data-testid="document-pdf-pages" role="group" aria-label={t('panels:document.pdf.pages')} className="inline-flex h-[22px] items-center gap-0 rounded-[6px] border border-subtle bg-surface-2 p-[2px] text-[11px] tabular-nums text-secondary">
          <PdfControl label={t('panels:document.pdf.previousPage')} disabled={currentPage <= 1 || !numPages} onClick={() => setCurrentPage(p => Math.max(1, p - 1))}><ArrowLeft size={13} /></PdfControl>
          <span className="px-1">{numPages ? t('panels:document.pdf.pageOf', { page: currentPage, total: numPages }) : t('panels:document.pdf.pageUnknown')}</span>
          <PdfControl label={t('panels:document.pdf.nextPage')} disabled={currentPage >= numPages || !numPages} onClick={() => setCurrentPage(p => Math.min(numPages, p + 1))}><ArrowRight size={13} /></PdfControl>
        </div>
        <div role="group" aria-label={t('panels:document.pdf.zoom')} className="inline-flex h-[22px] items-center gap-0 rounded-[6px] border border-subtle bg-surface-2 p-[2px] text-[11px] tabular-nums text-secondary">
          <PdfControl label={t('panels:document.pdf.zoomOut')} disabled={!fit && scale <= .5} onClick={() => { setFit(false); setScale(s => Math.max(.5, s - .25)) }}><Minus size={13} /></PdfControl>
          <PdfControl label={t('panels:document.pdf.fit')} aria-pressed={fit} onClick={() => setFit(true)}><ArrowsOut size={13} /></PdfControl>
          <span className="px-1">{t('panels:document.pdf.zoomPercent', { percent: Math.round(scale * 100) })}</span>
          <PdfControl label={t('panels:document.pdf.zoomIn')} disabled={!fit && scale >= 4} onClick={() => { setFit(false); setScale(s => Math.min(4, s + .25)) }}><Plus size={13} /></PdfControl>
        </div>
      </>, controlsHost)}
      <div ref={bodyRef} className="flex min-h-0 flex-1">
        {stripShown && pdf && (
          <>
            <div className="flex min-h-0 shrink-0 flex-col bg-surface-1" style={{ width: stripWidth }} data-pdf-strip>
              <PdfThumbnails
                pdf={pdf}
                numPages={numPages}
                currentPage={currentPage}
                onShowPage={setCurrentPage}
                layout="vertical"
                variant="strip"
                box={{ kind: 'width', value: stripCardWidth(stripWidth) }}
                spacing={stripSpacing(stripWidth)}
                renderBox={{ kind: 'width', value: stripCardWidth(settledWidth) }}
                registerCanceller={registerCanceller}
                className="flex-1"
              />
            </div>
            <PdfStripDivider width={stripWidth} max={stripMaxWidth(limit)} onChange={setLiveWidth} onCommit={commitWidth} />
          </>
        )}
        {/* A fitted page never needs scrolling, so while Fit is on the page area shows no scrollbars. At a
            fractional zoom a page that fills one side can overflow it by a hair; a scrollbar would then
            shrink the area, Fit would shrink the page, the scrollbar would go and the page would grow
            back, over and over (2026-11-18). */}
        <div ref={containerRef} data-pdf-viewer tabIndex={0} aria-label={t('panels:document.pdf.viewer')} onMouseDown={event => { if (event.target === event.currentTarget || event.target === canvasRef.current) event.currentTarget.focus() }} data-pdf-fit={fit || undefined} className={`flex-1 min-w-0 ${fit ? 'overflow-hidden' : 'overflow-auto'} flex justify-center p-4 bg-surface-0`}>
          {/* m-auto centres the page both ways while it is smaller than the area, and lets the top and left of a
              zoomed-in page stay reachable by scrolling. */}
          <canvas ref={canvasRef} className="shadow-lg m-auto" />
        </div>
      </div>
    </div>
  )
}

function DocxViewer({ data }: { data: Uint8Array }) {
  const t = useT()
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [staleBuildError, setStaleBuildError] = useState<Error | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  // Word documents read at the same size as the Markdown preview.
  const fontSize = useSettingsStore((state) => state.markdownPreviewFontSize)

  useEffect(() => {
    let cancelled = false
    setError(null)
    setHtml(null)
    import('mammoth').then((mammoth) => {
      return convertDocxToHtml(mammoth as unknown as Mammoth, viewedArrayBuffer(data)).then((converted) => {
        if (!cancelled) setHtml(converted)
      })
    }).catch((err) => {
      if (cancelled) return
      if (isStaleBuildError(err)) setStaleBuildError(err instanceof Error ? err : new Error(String(err)))
      else setError(errorMessage(err, t('panels:document.docx.renderFailed')))
    })
    return () => { cancelled = true }
  }, [data, reloadKey, t])

  // The app window can't follow a link, so handle each click here.
  const handleLinkClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const link = (event.target as Element).closest('a')
    if (!link || !event.currentTarget.contains(link)) return
    event.preventDefault()
    const action = docxLinkAction(link.getAttribute('href'))
    if (action.kind === 'external') window.electronAPI?.openExternalUrl(action.url)
    if (action.kind === 'anchor') {
      const target = [...event.currentTarget.querySelectorAll('[id]')].find((element) => element.id === action.id)
      target?.scrollIntoView({ block: 'center' })
    }
  }, [])

  // "Try again" can't recover from a deleted code file; the panel's error
  // boundary offers a window reload instead.
  if (staleBuildError) throw staleBuildError

  if (error) {
    return (
      <DocumentErrorState
        message={error}
        onRetry={() => setReloadKey((k) => k + 1)}
      />
    )
  }

  if (!html) {
    return (
      <div className="flex-1 flex items-center justify-center bg-surface-0 text-muted text-sm">
        {t('panels:document.docx.converting')}
      </div>
    )
  }

  return (
    <div data-docx-viewer className="flex-1 overflow-auto p-6 bg-surface-0">
      <div
        className="docx-content max-w-3xl mx-auto text-primary select-text"
        style={{ fontSize }}
        onClick={handleLinkClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function DocumentPanel(props: PanelProps) {
  const { panelId, workspaceId } = props
  const mediaKind = useAppStore((s): MediaKind | null => {
    const ws = s.workspaces.find((w) => w.id === workspaceId) ?? s.workspaces.find((w) => w.id === s.selectedWorkspaceId)
    const panel = ws?.panels[panelId]
    if (isMediaDocumentType(panel?.documentType)) return panel.documentType
    // A record without a type still plays when its extension is media.
    return !panel?.documentType && panel?.filePath ? mediaKindForPath(panel.filePath) : null
  })
  // Video Support REQ-003 AC3: media never reads its bytes (INV-02); it gets
  // its own viewer. Every other type keeps the byte-reading path (INV-10).
  return mediaKind ? <MediaDocument {...props} kind={mediaKind} /> : <FileDocument {...props} />
}

function FileDocument({ panelId, workspaceId, nodeId }: PanelProps) {
  const t = useT()
  const panelState = useAppStore((s) => {
    const ws = s.workspaces.find((w) => w.id === workspaceId) ?? s.workspaces.find((w) => w.id === s.selectedWorkspaceId)
    return ws?.panels[panelId]
  })

  // PDF Thumbnails REQ-007, REQ-008: this panel's strip, and the last choice every change writes.
  const setPanelPdfThumbnails = useAppStore(s => s.setPanelPdfThumbnails)
  const thumbnails = readThumbnailsState(panelState?.pdfThumbnails)
  const thumbnailsWidth = readThumbnailsWidth(panelState?.pdfThumbnailsWidth)
  const thumbnailsRef = useRef({ thumbnails, thumbnailsWidth })
  thumbnailsRef.current = { thumbnails, thumbnailsWidth }
  const changeThumbnails = useCallback((patch: ThumbnailsPatch) => {
    setPanelPdfThumbnails(workspaceId, panelId, patch)
    const cur = thumbnailsRef.current
    const state = patch.pdfThumbnails ?? cur.thumbnails ?? 'docked'
    const width = patch.pdfThumbnailsWidth ?? cur.thumbnailsWidth ?? STRIP_DEFAULT_WIDTH
    useUIStateStore.getState().setUIState('pdfThumbnailsLast', lastChoiceFrom(state, width))
  }, [setPanelPdfThumbnails, workspaceId, panelId])
  // PDF Thumbnails Phase B: the page window lives here, so it outlasts the viewer when a reload fails (REQ-013 AC5).
  const pagesWindow = readPagesWindow(panelState?.pdfPagesWindow)
  const pagesWindowRef = useRef(pagesWindow)
  pagesWindowRef.current = pagesWindow
  const pagesHost = useRef<PdfPagesWindowHandle>(null)
  const [pagesSource, setPagesSource] = useState<PagesSource | null>(null)
  const changePagesWindow = useCallback((patch: Partial<PagesWindowState>) => {
    setPanelPdfThumbnails(workspaceId, panelId, { pdfPagesWindow: { ...pagesWindowRef.current, ...patch } })
  }, [setPanelPdfThumbnails, workspaceId, panelId])
  const dockBack = useCallback(() => changeThumbnails({ pdfThumbnails: 'docked' }), [changeThumbnails])
  // REQ-009 AC7: only a window that opened makes the panel popped.
  const popOut = useCallback(() => { if (pagesHost.current?.popOut()) changeThumbnails({ pdfThumbnails: 'popped' }) }, [changeThumbnails])
  const applyLast = useCallback(() => {
    if (thumbnailsRef.current.thumbnails !== undefined) return
    const applied = applyLastChoice(useUIStateStore.getState().pdfThumbnailsLast)
    thumbnailsRef.current = { thumbnails: applied.pdfThumbnails, thumbnailsWidth: applied.pdfThumbnailsWidth }
    setPanelPdfThumbnails(workspaceId, panelId, applied)
  }, [setPanelPdfThumbnails, workspaceId, panelId])
  const [controlsHost, setControlsHost] = useState<HTMLSpanElement | null>(null)
  const filePath = panelState?.filePath
  const storeDocumentType = panelState?.documentType

  const [data, setData] = useState<Uint8Array | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const image = !filePath && inlineImage(panelId)
  const fileName = (filePath && pathDisplayName(filePath)) || (image && panelState?.title) || t('panels:document.fallbackName')

  const detected = useMemo(() => {
    if (!data) return null
    return detectTypeFromBytes(data)
  }, [data])

  const documentType = detected?.documentType ?? storeDocumentType
  const mimeType = detected?.mimeType ?? 'application/octet-stream'

  // Context Service REQ-016 (GAP-015): one reader per panel, reporting the type
  // the panel is rendering — detected from the bytes, the record only while
  // they load — and, for a PDF, the viewer's current page. The capture follows
  // what is on screen, whatever a missing or stale record says.
  const pageRef = useRef(1)
  const onPageChange = useCallback((page: number) => { pageRef.current = page }, [])
  useEffect(() => {
    if (!documentType) return
    documentPageReaders.register(panelId, () => ({ page: pageRef.current, documentType }))
    return () => documentPageReaders.unregister(panelId)
  }, [panelId, documentType])

  const openExternal = useCallback(() => {
    if (filePath) {
      window.electronAPI.shellShowInFolder(filePath, workspaceId)
    }
  }, [filePath, workspaceId])

  useEffect(() => {
    if (image) return
    if (!filePath) {
      setError(t('panels:document.noPath'))
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)
    setData(null)
    setError(null)
    pageRef.current = 1

    const ahead = takeFileReadAhead<Uint8Array>(panelId, filePath)
    if (ahead) { setData(ahead); setLoading(false) }
    const loadEnded = trackLoad()

    window.electronAPI.fsReadBinary(filePath, workspaceId).then((buffer) => {
      if (!cancelled) {
        const bytes = new Uint8Array(buffer)
        if (!ahead || !sameBytes(ahead, bytes)) setData(bytes)
        setLoading(false)
      }
    }).catch((err) => {
      if (!cancelled) {
        setData(null)
        setError(errorMessage(err, t('panels:document.loadFailed')))
        setLoading(false)
      }
    }).finally(loadEnded)

    return () => { cancelled = true; loadEnded() }
  }, [panelId, filePath, workspaceId, image, t])

  // PPTX Presentations REQ-015 / REQ-016: re-read the file and keep the user's
  // place. The old content stays on screen until the new bytes arrive.
  const [reloading, setReloading] = useState(false)
  const [pageAfterReload, setPageAfterReload] = useState<number | undefined>(undefined)
  const bodyRef = useRef<HTMLDivElement>(null)
  const reload = useCallback(async (page?: number): Promise<boolean> => {
    if (!filePath) return false
    const scroller = bodyRef.current?.querySelector<HTMLElement>('.overflow-auto')
    const scroll = scroller ? { top: scroller.scrollTop, left: scroller.scrollLeft } : null
    setReloading(true)
    try {
      const buffer = await window.electronAPI.fsReadBinary(filePath, workspaceId)
      setPageAfterReload(page ?? pageRef.current)
      setError(null)
      setData(new Uint8Array(buffer))
      if (scroll) restoreScroll(bodyRef, scroll)
      return true
    } catch (err) {
      setError(errorMessage(err, t('panels:document.loadFailed')))
      setData(null)
      return false
    } finally {
      setReloading(false)
    }
  }, [filePath, workspaceId, t])
  useEffect(() => registerDocumentReloader(panelId, reload, { workspaceId, filePath }), [panelId, reload, workspaceId, filePath])

  const hasViewSlot = documentType === 'pdf' || documentType === 'docx' || documentType === 'image'
  // Another reload in progress already does what was asked.
  usePanelReload(panelId, hasViewSlot && filePath ? async () => { if (!reloading) await reload() } : null)
  const reloadLabel = t('panels:document.reload')
  const view = hasViewSlot ? (
    <span className="inline-flex gap-[9px]" data-document-controls>
      {documentType === 'pdf' && <span ref={setControlsHost} className="inline-flex gap-[9px]" data-pdf-controls />}
      <span className="inline-flex h-[22px] items-center rounded-[6px] border border-subtle bg-surface-2 p-[2px] text-secondary">
        <PdfControl label={reloadLabel} disabled={reloading} onClick={() => { void reload() }} data-document-reload><ArrowClockwise size={13} /></PdfControl>
      </span>
    </span>
  ) : undefined
  const pagesWindowHost = documentType === 'pdf' || thumbnails === 'popped' ? (
    <PdfPagesWindowHost
      ref={pagesHost}
      panelId={panelId}
      fileName={fileName}
      popped={thumbnails === 'popped'}
      source={pagesSource}
      state={pagesWindow}
      onState={changePagesWindow}
      onDockBack={dockBack}
    />
  ) : null
  const header = documentType === 'pdf' ? (
    <div data-pdf-controls-trigger className="group absolute inset-x-0 top-0 z-10 h-3">
      <div data-pdf-controls-overlay className="pointer-events-none absolute right-1 top-1 flex max-w-[calc(100%-8px)] items-center gap-1 overflow-x-auto rounded-[6px] bg-surface-1 p-1 opacity-0 shadow-lg group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
        <PanelZoomBadge />{view}
      </div>
    </div>
  ) : <PanelTitleControls>{view}</PanelTitleControls>

  if (image) return <div className="relative w-full h-full flex flex-col bg-surface-4">
    {header}
    <Picture src={image} fileName={fileName} />
  </div>

  // The page window host sits first in every branch, so it stays mounted through loading and failures.
  if (loading) {
    return (
      <>{pagesWindowHost}<div className="relative w-full h-full flex flex-col bg-surface-4">{header}<div className="flex-1 flex items-center justify-center text-muted text-sm">{t('panels:document.loading', { name: fileName })}</div></div></>
    )
  }

  if (error || !data) {
    return (
      <>{pagesWindowHost}<div className="relative w-full h-full flex flex-col bg-surface-4">{header}<DocumentFailedState
        message={error ?? t('panels:document.loadFailed')}
        onRevealInFileManager={filePath && isLocalLocator(filePath) ? openExternal : undefined}
      /></div></>
    )
  }

  return (
    <>{pagesWindowHost}<div className="relative w-full h-full flex flex-col bg-surface-4">
      {header}
      <div ref={bodyRef} className="flex-1 flex flex-col min-h-0">
        {documentType === 'image' && <ImageViewer data={data} mimeType={mimeType} fileName={fileName} />}
        {documentType === 'pdf' && <PdfViewer panelId={panelId} nodeId={nodeId} data={data} initialPage={panelState?.initialPage} pageAfterReload={pageAfterReload} onPageChange={onPageChange} controlsHost={controlsHost} thumbnails={thumbnails} thumbnailsWidth={thumbnailsWidth} onThumbnails={changeThumbnails} onFirstLoad={applyLast} onPopOut={popOut} onPagesSource={setPagesSource} onRetry={reload} />}
        {documentType === 'docx' && <DocxViewer data={data} />}
        {!documentType && (
          <div className="flex-1 flex items-center justify-center text-muted text-sm">
            {t('panels:document.unsupported')}
          </div>
        )}
      </div>
    </div></>
  )
}
