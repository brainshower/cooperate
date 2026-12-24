// Video Support — the media viewer inside a document panel (Requirements
// REQ-004–006, Build Spec C-3, C-7, C-8).
//
// The element streams from cate-media: (REQ-002), so the file is never read
// into renderer memory (INV-02). Chromium draws the controls (`controls`,
// `controlsList="nodownload"`); nothing of ours covers the picture (INV-04).
// The viewer never autoplays. It restores the panel's saved position, paused,
// and writes the position back at most every 2 s and at once on pause, seek
// and unmount.
//
// With captions showing, the strip sits under the picture (REQ-008), and
// fullscreen takes the picture and the strip together (REQ-011, C-9).
import { useCallback, useEffect, useRef, useState } from 'react'
import { CaptionStrip, type CaptionStripProps } from './CaptionStrip'
import { mediaUrl, type MediaKind } from '../../shared/media/mediaTypes'
import { MediaPlayback, registerMediaPlayback } from '../media/mediaPlayback'
import { DocumentErrorState, DocumentFailedState } from './documentStates'
import { useT } from '../i18n'

export type MediaStatus = 'loading' | 'ready' | 'cantPlay' | 'loadFailed'

/** REQ-006 AC2: at most one position write per this many ms during playback. */
export const MEDIA_TIME_WRITE_MS = 2000

export interface MediaViewerProps {
  panelId: string
  workspaceId: string
  filePath: string
  kind: MediaKind
  /** The panel's saved position (REQ-006); invalid or past the end starts at 0. */
  initialTime?: number
  onStatusChange?: (status: MediaStatus) => void
  onTimeChange?: (seconds: number) => void
  onRevealInFileManager?: () => void
  onOpenVideoMenu?: (x: number, y: number) => void
  /** The duration once metadata loads (the transcript's coverage check needs it). */
  onDuration?: (seconds: number) => void
  /** Captions to show under the picture; null hides the strip (video only). */
  captions?: Omit<CaptionStripProps, 'element'> | null
}

/** A saved position the restore can use, or 0. */
export function restorableTime(saved: unknown, duration: number): number {
  if (typeof saved !== 'number' || !Number.isFinite(saved) || saved < 0) return 0
  if (Number.isFinite(duration) && saved > duration) return 0
  return saved
}

/** The protocol answers 404/503 for a missing file or a dropped runtime, which
 *  Chromium reports as a format error. Probe one byte to tell a file that is
 *  there but can't decode from one that couldn't be read. */
async function sourceIsReachable(src: string): Promise<boolean> {
  try {
    const res = await fetch(src, { headers: { Range: 'bytes=0-0' } })
    return res.ok
  } catch {
    return false
  }
}

export function MediaViewer({ panelId, workspaceId, filePath, kind, initialTime, onStatusChange, onTimeChange, onRevealInFileManager, onOpenVideoMenu, onDuration, captions }: MediaViewerProps) {
  const t = useT()
  const [status, setStatus] = useState<MediaStatus>('loading')
  const [loadKey, setLoadKey] = useState(0)
  const elementRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null)
  const [element, setElement] = useState<HTMLVideoElement | HTMLAudioElement | null>(null)
  const bindElement = useCallback((node: HTMLVideoElement | HTMLAudioElement | null) => {
    elementRef.current = node
    setElement(node)
  }, [])
  const containerRef = useRef<HTMLDivElement | null>(null)
  const onDurationRef = useRef(onDuration)
  onDurationRef.current = onDuration
  const initialTimeRef = useRef(initialTime)
  const onTimeChangeRef = useRef(onTimeChange)
  onTimeChangeRef.current = onTimeChange
  const src = mediaUrl(workspaceId, filePath)

  useEffect(() => { onStatusChange?.(status) }, [status, onStatusChange])

  // One controller per mounted element: registration for the app methods,
  // the restore, and the position writes.
  useEffect(() => {
    const element = elementRef.current
    if (!element) return
    const playback = new MediaPlayback({ panelId, workspaceId, filePath, kind, element })
    const unregister = registerMediaPlayback(playback)
    let lastWrite = 0
    let failed = false
    const write = () => {
      if (failed || !playback.hasMetadata) return
      lastWrite = Date.now()
      onTimeChangeRef.current?.(element.currentTime)
    }
    const onLoaded = () => {
      if (kind === 'video' && (element as HTMLVideoElement).videoWidth === 0) {
        failed = true
        setStatus('cantPlay')
        return
      }
      const time = restorableTime(initialTimeRef.current, element.duration)
      if (time > 0) playback.seek(time)
      if (Number.isFinite(element.duration)) onDurationRef.current?.(element.duration)
      setStatus('ready')
    }
    const onTime = () => { if (Date.now() - lastWrite >= MEDIA_TIME_WRITE_MS) write() }
    const onError = () => {
      const code = element.error?.code
      if (code === undefined || code === 1 /* MEDIA_ERR_ABORTED */) return
      failed = true
      if (code === 2 /* MEDIA_ERR_NETWORK */) {
        setStatus('loadFailed')
        return
      }
      void sourceIsReachable(element.currentSrc || element.src).then((reachable) => setStatus(reachable ? 'cantPlay' : 'loadFailed'))
    }
    // REQ-029 AC7: a click on Chromium's control bar leaves focus on a control
    // inside its closed shadow tree, which keeps key events to itself, so the
    // app's chords (⌃⌘C/E/X) never arrive. Only focus and input events cross
    // that boundary, so when a control takes focus from the pointer, focus
    // goes back to the media element itself once the interaction is over (a
    // timeline drag ends with `change`; a button sends nothing). The app's
    // video shortcuts can then reach the element. Focus that arrives by Tab
    // is left where the user put it.
    const doc = element.ownerDocument
    let lastTab = 0
    let pending: ReturnType<typeof setTimeout> | null = null
    let dragging = false
    let refocusing = false
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Tab') lastTab = Date.now() }
    const refocus = () => {
      if (pending) clearTimeout(pending)
      pending = null
      dragging = false
      if (doc.activeElement !== element) return
      refocusing = true
      // focus() alone is a no-op while a control inside counts as the element's focus.
      element.blur()
      element.focus({ preventScroll: true })
      refocusing = false
    }
    const onFocusIn = () => {
      if (refocusing || Date.now() - lastTab < 500) return
      if (pending) clearTimeout(pending)
      pending = setTimeout(() => { if (!dragging) refocus() }, 50)
    }
    const onInput = () => { if (pending || dragging) dragging = true }
    const onChange = () => { if (dragging) refocus() }
    doc.addEventListener('keydown', onKeyDown, true)
    element.addEventListener('focusin', onFocusIn)
    element.addEventListener('input', onInput)
    element.addEventListener('change', onChange)
    element.addEventListener('loadedmetadata', onLoaded)
    element.addEventListener('timeupdate', onTime)
    element.addEventListener('pause', write)
    element.addEventListener('seeked', write)
    element.addEventListener('error', onError)
    if (playback.hasMetadata) onLoaded()
    return () => {
      write()
      if (pending) clearTimeout(pending)
      doc.removeEventListener('keydown', onKeyDown, true)
      element.removeEventListener('focusin', onFocusIn)
      element.removeEventListener('input', onInput)
      element.removeEventListener('change', onChange)
      element.removeEventListener('loadedmetadata', onLoaded)
      element.removeEventListener('timeupdate', onTime)
      element.removeEventListener('pause', write)
      element.removeEventListener('seeked', write)
      element.removeEventListener('error', onError)
      unregister()
    }
  }, [panelId, workspaceId, filePath, kind, loadKey])

  // The container hosts the caption strip and contextual menu in fullscreen.
  // Chromium's own fullscreen button (and a double-click) fullscreens the
  // <video>. The container then asks for fullscreen on top (allowed without a
  // new gesture while the document is already fullscreen). That leaves the
  // video in the fullscreen stack and the top layer, laid out full-screen
  // under the container, so the video is re-inserted where it is: a node
  // removed from the document leaves the stack, and one re-inserted at once
  // keeps playing (the media element's removal steps wait for a stable state).
  // Only the container is then fullscreen, so one exit leaves.
  const captionsShowing = kind === 'video' && !!captions
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const doc = container.ownerDocument
    const onChange = () => {
      const current = doc.fullscreenElement
      const video = elementRef.current
      if (!current || !video) return
      if (current === video) {
        if (container.matches(':fullscreen')) {
          // Chromium's fullscreen control can fullscreen the video again while
          // the container is fullscreen. Treat that activation as an exit.
          void doc.exitFullscreen().then(() => {
            if (doc.fullscreenElement === container) return doc.exitFullscreen()
          }).catch(() => undefined)
          return
        }
        if (captionsShowing) void container.requestFullscreen().catch(() => undefined)
        return
      }
      if (current === container && video.matches(':fullscreen') && video.parentNode) {
        video.parentNode.insertBefore(video, video.nextSibling)
      }
    }
    doc.addEventListener('fullscreenchange', onChange)
    return () => doc.removeEventListener('fullscreenchange', onChange)
  }, [captionsShowing, element])

  const retry = useCallback(() => {
    // Try again resumes where the user was, not where the panel opened.
    const element = elementRef.current
    if (element && Number.isFinite(element.currentTime) && element.currentTime > 0) initialTimeRef.current = element.currentTime
    setStatus('loading')
    setLoadKey(k => k + 1)
  }, [])

  if (status === 'cantPlay') {
    return <DocumentFailedState message={t(kind === 'audio' ? 'panels:document.media.cantPlayAudio' : 'panels:document.media.cantPlay')} onRevealInFileManager={onRevealInFileManager} />
  }
  if (status === 'loadFailed') {
    return <DocumentErrorState message={t('panels:document.loadFailed')} onRetry={retry} />
  }

  if (kind === 'audio') {
    return (
      <div className="flex-1 flex items-center bg-surface-4 px-[18px] py-[26px]" data-media-audio>
        <audio
          key={loadKey}
          ref={bindElement}
          controls
          controlsList="nodownload"
          preload="metadata"
          crossOrigin="anonymous"
          src={src}
          className="w-full"
        />
      </div>
    )
  }

  const openVideoMenu = status === 'ready' ? onOpenVideoMenu : undefined
  return (
    <div ref={containerRef} className="flex-1 min-h-0 flex flex-col" data-media-player={panelId}>
      <div className="flex-1 min-h-0 media-preview-backdrop" data-media-stage>
        <video
          key={loadKey}
          ref={bindElement}
          controls
          controlsList="nodownload"
          preload="metadata"
          crossOrigin="anonymous"
          src={src}
          className="block h-full w-full object-contain"
          data-video-context-menu={openVideoMenu ? '' : undefined}
          onMouseDown={event => { if (event.button === 2 && openVideoMenu) event.stopPropagation() }}
          onContextMenu={openVideoMenu && (event => {
            event.preventDefault()
            event.stopPropagation()
            const { currentTarget: video, clientX, clientY } = event
            const container = containerRef.current
            if (container && video.ownerDocument.fullscreenElement === video) {
              // Use the right-click's activation to put the menu above Chromium's fullscreen video.
              void container.requestFullscreen().then(() => openVideoMenu(clientX, clientY)).catch(() => undefined)
            } else {
              openVideoMenu(clientX, clientY)
            }
          })}
        />
      </div>
      {captions && status === 'ready' && <CaptionStrip {...captions} element={element} />}
    </div>
  )
}
