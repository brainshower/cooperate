// Video Support — a video or audio file in the document panel: the header with
// its media controls, the player, the caption strip and the two caption menus
// (Requirements REQ-004–011, REQ-015, Build Spec C-2–C-6).
//
// The transcript is resolved here once the player knows its duration, and the
// header, the strip and the menus all read the same resolution.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PanelProps } from './types'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { PanelTitleControls } from './panelChrome'
import { titleControlAnchor } from '../panelHeader/titleControlAnchor'
import { useT } from '../i18n'
import { t as translate } from '../../shared/i18n'
import { DocumentFailedState } from './documentStates'
import { MediaViewer, type MediaStatus } from './MediaViewer'
import { MediaHeaderControls } from './MediaHeaderControls'
import { CaptionStripMenu, CaptionsMenu } from './CaptionMenus'
import type { MediaKind } from '../../shared/media/mediaTypes'
import type { TranscriptReason } from '../../shared/media/transcript'
import { usePanelTranscript } from '../media/usePanelTranscript'
import { chooseTranscript, clearChosenTranscript } from '../media/transcriptResolve'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'
import { mediaMomentReaders } from '../context/readers'
import { getMediaPlayback } from '../media/mediaPlayback'
import { toRelativePath } from '../../shared/pathUtils'
import { capture } from '../context/capture'
import { ensureCaptureBroadcastSubscribed } from '../context/captureStore'
import { liveReads } from '../context/liveReads'
import { copiedNotice, copyFailedNotice } from '../context/copyNotice'
import { setActivePanel } from '../lib/activePanel'
import { defaultFrameName, drawFrame } from '../media/frameCapture'

const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
const dirName = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')))

/** C-11: the frame was copied but couldn't be saved next to the video. */
function frameNotSavedNotice() {
  return { state: 'warning' as const, lead: translate('panels:document.media.frameNotSaved.lead'), text: translate('panels:document.media.frameNotSaved.text') }
}

/**
 * REQ-027: Capture frame. The visible player's current frame (decoded pixels
 * only) is saved next to the video and copied, with the moment context for the
 * same time, in one clipboard write. Playback goes on; no chat is touched
 * (INV-08). The panel is made the focused one first so the capture is this
 * video's moment.
 */
export async function captureVisibleFrame(panelId: string, workspaceId: string, filePath: string): Promise<void> {
  const element = getMediaPlayback(panelId)?.element
  if (!(element instanceof HTMLVideoElement)) return
  ensureCaptureBroadcastSubscribed()
  setActivePanel(panelId)
  // Both read the clock in this tick: the capture's read is synchronous before
  // its first await, and so is the draw.
  const time = element.currentTime
  const recorded = capture('copy', liveReads())
  let frame: Awaited<ReturnType<typeof drawFrame>>
  try {
    frame = await drawFrame(element)
  } catch {
    showTransientNotice(copyFailedNotice())
    return
  }
  const record = await recorded
  const saved = await window.electronAPI.mediaSaveFrame(workspaceId, dirName(filePath), defaultFrameName(filePath, time), frame.png)
    .catch(() => ({ error: 'write-failed' as const }))
  const path = 'path' in saved ? saved.path : null
  const copied = await window.electronAPI.contextCopyWithImage(record.envelope, frame.png, path).catch(() => ({ ok: false as const, error: 'failed' }))
  if (!copied.ok) showTransientNotice(copyFailedNotice())
  else if (!path) showTransientNotice(frameNotSavedNotice())
  else showTransientNotice(copiedNotice(record.envelope))
}

/** C-11: a transcript the user picked can't be used. */
export function showTranscriptRefused(reason: TranscriptReason): void {
  const lead = translate('panels:document.media.transcriptUnusable.lead')
  const why = translate(`panels:document.media.reason.${reason}`)
  showTransientNotice({ state: 'warning', lead, what: why, text: noticeText(lead, why) })
}

type OpenMenu = { kind: 'strip'; x: number; y: number } | { kind: 'captions'; x: number; y: number; anchorRight?: number } | null

export function MediaDocument({ panelId, workspaceId, kind }: PanelProps & { kind: MediaKind }) {
  const panelState = useAppStore((s) => {
    const ws = s.workspaces.find((w) => w.id === workspaceId) ?? s.workspaces.find((w) => w.id === s.selectedWorkspaceId)
    return ws?.panels[panelId]
  })
  const rootPath = useAppStore(s => s.workspaces.find(w => w.id === workspaceId)?.rootPath)
  const setPanelMedia = useAppStore(s => s.setPanelMedia)
  const captionSize = useSettingsStore(s => s.captionTextSize)
  const captionHighContrast = useSettingsStore(s => s.captionHighContrast)
  const setSetting = useSettingsStore(s => s.setSetting)
  const t = useT()
  const filePath = panelState?.filePath
  const [status, setStatus] = useState<MediaStatus>('loading')
  const [duration, setDuration] = useState<number | null>(null)
  const [menu, setMenu] = useState<OpenMenu>(null)

  // Audio resolves too: its moment context carries the transcript line (REQ-029); captions are video only.
  const transcript = usePanelTranscript(workspaceId, filePath, duration)
  const resolution = transcript.status === 'resolved' ? transcript.resolution : null
  const resolved = resolution?.ok ? resolution.transcript : null
  // REQ-009 AC4: a sparse transcript is still used for search and context, but not for captions.
  const usable = !!resolved && !resolved.sparse
  // REQ-009 AC1: captions show by default once a usable transcript exists.
  const captionsOn = panelState?.captionsOn ?? true
  const showing = kind === 'video' && usable && captionsOn
  const chosenPath = resolution ? (resolution.ok ? (resolution.transcript.chosen ? resolution.transcript.path : null) : resolution.chosen?.path ?? null) : null
  const transcriptName = resolved ? baseName(resolved.path) : null

  // REQ-029: the moment reader the context capture reads at the key press,
  // synchronously, from the live player and the latest transcript resolution.
  const momentRef = useRef({ resolution, rootPath, kind })
  momentRef.current = { resolution, rootPath, kind }
  useEffect(() => {
    mediaMomentReaders.register(panelId, () => {
      const { resolution: current, rootPath: root, kind: media } = momentRef.current
      const element = getMediaPlayback(panelId)?.element
      const time = element && Number.isFinite(element.currentTime) ? element.currentTime : 0
      const length = element && Number.isFinite(element.duration) ? element.duration : null
      const usableTranscript = current?.ok ? current.transcript : null
      return {
        media,
        time,
        playing: !!element && !element.paused && !element.ended,
        duration: length,
        transcript: usableTranscript ? { ...usableTranscript, relativePath: root ? toRelativePath(usableTranscript.path, root) : usableTranscript.path } : null,
        // `unusable`: a chosen file or files beside it were found but refused; `none`: nothing to try.
        ...(usableTranscript ? {} : { transcriptStatus: current && !current.ok && (current.chosen || current.candidates.length > 0) ? 'unusable' as const : 'none' as const }),
      }
    })
    return () => mediaMomentReaders.unregister(panelId)
  }, [panelId])

  const onTimeChange = useCallback((seconds: number) => {
    setPanelMedia(workspaceId, panelId, { mediaTime: seconds })
  }, [setPanelMedia, workspaceId, panelId])
  const revealInFileManager = useCallback(() => {
    if (filePath) window.electronAPI.shellShowInFolder(filePath, workspaceId)
  }, [filePath, workspaceId])
  const setCaptions = useCallback((on: boolean) => setPanelMedia(workspaceId, panelId, { captionsOn: on }), [setPanelMedia, workspaceId, panelId])

  const openCaptionsMenu = useCallback((anchor: HTMLElement) => {
    const group = titleControlAnchor(anchor.closest<HTMLElement>('[data-media-controls]') ?? anchor)
    const box = group.getBoundingClientRect()
    setMenu({ kind: 'captions', x: box.right, y: box.bottom + 4, anchorRight: box.right })
  }, [])
  const toggleCaptions = useCallback((anchor: HTMLElement) => {
    // REQ-009 AC3: with nothing to show, the button opens the captions menu.
    if (!usable) openCaptionsMenu(anchor)
    else setCaptions(!captionsOn)
  }, [usable, captionsOn, setCaptions, openCaptionsMenu])

  const chooseFile = useCallback(async () => {
    if (!filePath) return
    const picked = await window.electronAPI.openTranscriptDialog(workspaceId, dirName(filePath))
    if (!picked) return
    const result = await chooseTranscript(workspaceId, filePath, picked)
    if (!result.ok) {
      showTranscriptRefused(result.reason)
      return
    }
    setCaptions(true)
  }, [filePath, workspaceId, setCaptions])

  const onCapture = filePath ? () => { void captureVisibleFrame(panelId, workspaceId, filePath) } : undefined
  const view = kind === 'video' && status === 'ready'
    ? <MediaHeaderControls
        onCapture={onCapture}
        captionsOn={showing}
        captionsAvailable={usable}
        onToggleCaptions={toggleCaptions}
        onOpenCaptionsMenu={openCaptionsMenu}
        menuOpen={menu?.kind === 'captions' && menu.anchorRight !== undefined}
      />
    : undefined

  return (
    <div className="w-full h-full flex flex-col bg-surface-4">
      <PanelTitleControls>{view}</PanelTitleControls>
      {filePath
        ? <MediaViewer
            panelId={panelId}
            workspaceId={workspaceId}
            filePath={filePath}
            kind={kind}
            initialTime={panelState?.mediaTime}
            onStatusChange={setStatus}
            onTimeChange={onTimeChange}
            onDuration={setDuration}
            onRevealInFileManager={isLocalLocator(filePath) ? revealInFileManager : undefined}
            onOpenVideoMenu={(x, y) => setMenu({ kind: 'captions', x, y })}
            captions={showing && resolved ? {
              cues: resolved.cues,
              size: captionSize,
              highContrast: captionHighContrast,
              onOpenMenu: (x, y) => setMenu({ kind: 'strip', x, y }),
            } : null}
          />
        : <DocumentFailedState message={t('panels:document.noPath')} />}
      {menu?.kind === 'strip' && (
        <CaptionStripMenu
          x={menu.x}
          y={menu.y}
          size={captionSize}
          highContrast={captionHighContrast}
          onSize={size => setSetting('captionTextSize', size)}
          onHighContrast={on => setSetting('captionHighContrast', on)}
          onHide={() => setCaptions(false)}
          onClose={() => setMenu(null)}
        />
      )}
      {menu?.kind === 'captions' && status === 'ready' && onCapture && (
        <CaptionsMenu
          x={menu.x}
          y={menu.y}
          anchorRight={menu.anchorRight}
          captionsOn={captionsOn}
          usable={usable}
          transcriptName={transcriptName}
          chosen={!!chosenPath}
          onToggleCaptions={() => setCaptions(!captionsOn)}
          onChooseTranscript={() => { void chooseFile() }}
          onUseAutomatic={() => { if (filePath) clearChosenTranscript(workspaceId, filePath) }}
          onCapture={onCapture}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
