// Video Support — the renderer side of the cate.media.* app methods
// (Requirements REQ-017–REQ-019, Spec §7.3). The agent extension and the
// `cate media` CLI both reach here through the reverse API; main has already
// checked the `media` scope and routed a panel-addressed call to the window
// that owns the panel.
//
// Media is read-only data available to every first-party agent (INV-09), so
// these methods take no claims. Paths are confined to the workspace exactly as
// cate.editor.openFile confines them.
import { useAppStore } from '../stores/appStore'
import { findFilePanel } from '../lib/fs/filePanelLookup'
import { getDocumentType, isMediaDocumentType, openFileAsPanel } from '../lib/fs/fileRouting'
import { resolveWorkspacePath } from '../lib/workspace/workspacePath'
import { placementForBackgroundPanel, resolvePanelLocation } from '../lib/workspace/canvasAccess'
import { revealPanel } from '../lib/workspace/panelReveal'
import { mediaUrl, type MediaKind } from '../../shared/media/mediaTypes'
import { clampMediaTime, formatMediaTime, parseMediaTime } from '../../shared/media/time'
import { cueAt, cueOut, type TranscriptHit } from '../../shared/media/transcript'
import { chooseTranscript, resolveTranscript, type TranscriptResolution } from './transcriptResolve'
import { captureFrames, frameTarget, MAX_FRAMES, type FrameOutcome } from './frameCapture'
import { useChatsStore } from '../stores/chatsStore'
import { nativeActorId } from '../../shared/nativeActorId'
import { getMediaPlayback, waitForMediaPlayback, type MediaPlayback, type MediaRange } from './mediaPlayback'

export type MediaMethodOutcome = { ok: true; result: unknown } | { ok: false; error: string }

export type MediaErrorCode =
  | 'outside-workspace' | 'not-media' | 'not-media-panel' | 'file-not-found' | 'path-required'
  | 'bad-time' | 'bad-times' | 'bad-speed' | 'bad-range' | 'bad-action' | 'bad-value' | 'bad-cursor' | 'media-not-ready' | 'no-picture' | 'unsupported'

export interface OpenMediaState {
  panelId: string
  path: string
  media: MediaKind
  open: true
  time: number
  timeLabel: string
  duration: number
  durationLabel: string
  playing: boolean
  speed: number
  volume: number
  muted: boolean
  size: { width: number; height: number } | null
  range: MediaRange | null
  /** The transcript in use (REQ-013–015); `usable: false` for a chosen file that no longer parses. */
  transcript: TranscriptInfo | null
}

export interface TranscriptInfo { path: string; chosen: boolean; usable: boolean; sparse: boolean }

export interface ClosedMediaState {
  path: string
  media: MediaKind
  open: false
  duration: number | null
  durationLabel: string | null
  transcript: OpenMediaState['transcript']
}

export interface MediaHostDeps {
  /** Duration of a file with no open panel (REQ-019 AC2). */
  loadDuration(workspaceId: string, filePath: string): Promise<number | null>
  fileExists(workspaceId: string, filePath: string): Promise<boolean>
  /** Whether a panel record is on a canvas or in a dock (not left behind). */
  isPlaced(workspaceId: string, panelId: string): boolean
  /** How long to wait for a panel's player to mount, and then for its metadata.
   *  Both together stay inside main's 30 s media forward timeout. */
  readyTimeoutMs: number
  /** Transcript resolution, choice and search; tests replace them. */
  transcripts?: MediaTranscriptDeps
  /** Frame capture and saving; tests replace them. */
  frames?: MediaFrameDeps
}

export interface MediaFrameDeps {
  capture(workspaceId: string, mediaPath: string, times: number[]): Promise<FrameOutcome[]>
  save(workspaceId: string, dir: string, name: string, png: Uint8Array): Promise<{ path: string } | { error: string }>
  isDirectory(workspaceId: string, path: string): Promise<boolean>
}

const defaultFrameDeps: MediaFrameDeps = {
  capture: (workspaceId, mediaPath, times) => captureFrames(workspaceId, mediaPath, times),
  save: (workspaceId, dir, name, png) => window.electronAPI.mediaSaveFrame(workspaceId, dir, name, png),
  isDirectory: async (workspaceId, path) => {
    try { return (await window.electronAPI.fsStat(path, workspaceId)).isDirectory } catch { return false }
  },
}

export interface MediaTranscriptDeps {
  resolve: typeof resolveTranscript
  choose: typeof chooseTranscript
  search(request: Parameters<typeof window.electronAPI.mediaTranscriptSearch>[0]): Promise<TranscriptHit[]>
}

const defaultTranscriptDeps: MediaTranscriptDeps = {
  resolve: (workspaceId, mediaPath, duration) => resolveTranscript(workspaceId, mediaPath, duration),
  choose: (workspaceId, mediaPath, transcriptPath) => chooseTranscript(workspaceId, mediaPath, transcriptPath),
  search: request => window.electronAPI.mediaTranscriptSearch(request),
}
const transcriptsOf = (deps: MediaHostDeps) => deps.transcripts ?? defaultTranscriptDeps

const fail = (error: MediaErrorCode): MediaMethodOutcome => ({ ok: false, error })
const ok = (result: unknown): MediaMethodOutcome => ({ ok: true, result })

// --- Defaults ------------------------------------------------------------------

/** A detached <video preload=metadata> on the same cate-media: URL reads the
 *  duration without a panel and without reading the file. */
function loadDurationHidden(workspaceId: string, filePath: string, timeoutMs = 15_000): Promise<number | null> {
  return new Promise((resolve) => {
    const element = document.createElement('video')
    let settled = false
    const finish = (value: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      element.removeAttribute('src')
      element.load()
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    element.preload = 'metadata'
    element.muted = true
    element.crossOrigin = 'anonymous'
    element.addEventListener('loadedmetadata', () => finish(Number.isFinite(element.duration) ? element.duration : null))
    element.addEventListener('error', () => finish(null))
    element.src = mediaUrl(workspaceId, filePath)
  })
}

const defaultDeps: MediaHostDeps = {
  loadDuration: (workspaceId, filePath) => loadDurationHidden(workspaceId, filePath),
  fileExists: async (workspaceId, filePath) => {
    try {
      const stat = await window.electronAPI.fsStat(filePath, workspaceId)
      return stat.isFile
    } catch {
      return false
    }
  },
  isPlaced: (workspaceId, panelId) => resolvePanelLocation(workspaceId, panelId) !== null,
  readyTimeoutMs: 12_000,
}

// --- State ---------------------------------------------------------------------

export function openState(playback: MediaPlayback): OpenMediaState {
  const el = playback.element
  const duration = Number.isFinite(el.duration) ? el.duration : 0
  const video = playback.kind === 'video' ? (el as HTMLVideoElement) : null
  return {
    panelId: playback.panelId,
    path: playback.filePath,
    media: playback.kind,
    open: true,
    time: el.currentTime,
    timeLabel: formatMediaTime(el.currentTime, duration),
    duration,
    durationLabel: formatMediaTime(duration, duration),
    playing: !el.paused && !el.ended,
    speed: el.playbackRate,
    volume: el.volume,
    muted: el.muted,
    size: video && video.videoWidth > 0 ? { width: video.videoWidth, height: video.videoHeight } : null,
    range: playback.currentRange,
    transcript: null,
  }
}

// --- Target resolution ---------------------------------------------------------

interface ResolvedPath { path: string; media: MediaKind }

function resolveMediaPath(workspaceId: string, raw: unknown): ResolvedPath | MediaErrorCode {
  if (typeof raw !== 'string' || !raw.trim()) return 'path-required'
  const resolved = resolveWorkspacePath(workspaceId, raw.trim())
  if (!resolved) return 'outside-workspace'
  const type = getDocumentType(resolved)
  if (!isMediaDocumentType(type)) return 'not-media'
  return { path: resolved, media: type }
}

function mediaPanel(workspaceId: string, panelId: string): { filePath: string; media: MediaKind; mediaTime?: number } | null {
  const panel = useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.panels[panelId]
  if (!panel || panel.type !== 'document' || !panel.filePath || !isMediaDocumentType(panel.documentType)) return null
  return { filePath: panel.filePath, media: panel.documentType, mediaTime: panel.mediaTime }
}

/** REQ-019 AC4: the state of an open panel whose player is not mounted, from
 *  its saved position and a hidden duration load. Never reveals the panel. */
async function savedState(workspaceId: string, panelId: string, deps: MediaHostDeps): Promise<OpenMediaState | MediaErrorCode> {
  const panel = mediaPanel(workspaceId, panelId)
  if (!panel) return 'not-media-panel'
  const duration = await deps.loadDuration(workspaceId, panel.filePath)
  if (duration === null) return 'media-not-ready'
  const saved = panel.mediaTime
  const time = typeof saved === 'number' && Number.isFinite(saved) && saved >= 0 && saved <= duration ? saved : 0
  return {
    panelId,
    path: panel.filePath,
    media: panel.media,
    open: true,
    time,
    timeLabel: formatMediaTime(time, duration),
    duration,
    durationLabel: formatMediaTime(duration, duration),
    playing: false,
    speed: 1,
    volume: 1,
    muted: false,
    size: null,
    range: null,
    transcript: null,
  }
}

/** The player for a panel, mounting it if needed (a just-opened panel, or one
 *  whose tab never rendered). */
async function playbackFor(workspaceId: string, panelId: string, deps: MediaHostDeps): Promise<MediaPlayback | null> {
  const existing = getMediaPlayback(panelId)
  if (existing) return existing
  try {
    return await waitForMediaPlayback(panelId, Math.min(deps.readyTimeoutMs, 1500))
  } catch {
    // Not rendered: bring it on screen, then wait for it to mount.
    await revealPanel(workspaceId, panelId, { retry: true }).catch(() => false)
    try {
      return await waitForMediaPlayback(panelId, Math.min(deps.readyTimeoutMs, 8_000))
    } catch {
      return null
    }
  }
}

async function readyPlayback(workspaceId: string, panelId: string, deps: MediaHostDeps): Promise<MediaPlayback | MediaErrorCode> {
  const playback = await playbackFor(workspaceId, panelId, deps)
  if (!playback) return 'media-not-ready'
  try {
    await playback.whenMetadata(deps.readyTimeoutMs)
  } catch {
    return 'media-not-ready'
  }
  return playback
}

/** A panel id for `{ panelId }` or `{ path }`; opens a panel only when `open`. */
async function targetPanel(
  workspaceId: string,
  args: Record<string, unknown>,
  options: { open: boolean; deps: MediaHostDeps },
): Promise<{ panelId: string; created: boolean } | { closed: ResolvedPath } | { redirectPanelId: string } | MediaErrorCode> {
  if (typeof args.panelId === 'string' && args.panelId) {
    return mediaPanel(workspaceId, args.panelId) ? { panelId: args.panelId, created: false } : 'not-media-panel'
  }
  const target = resolveMediaPath(workspaceId, args.path)
  if (typeof target === 'string') return target
  // A placed panel in this window wins: the cross-window list can still hold a
  // panel that was just closed. A record placed nowhere (left behind by a
  // closed canvas) has no player to drive; the file opens afresh instead.
  const panels = useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.panels ?? {}
  const here = Object.keys(panels).find(id => panels[id].filePath === target.path && mediaPanel(workspaceId, id) && options.deps.isPlaced(workspaceId, id))
  if (here) return { panelId: here, created: false }
  const existingId = findFilePanel(workspaceId, target.path)
  // Open in another window: main re-sends the call there with this panel id.
  // `noRedirect` is main's answer when that window no longer has it.
  if (existingId && !panels[existingId] && args.noRedirect !== true) return { redirectPanelId: existingId }
  if (!(await options.deps.fileExists(workspaceId, target.path))) return 'file-not-found'
  if (!options.open) return { closed: target }
  const panelId = openFileAsPanel(workspaceId, target.path, undefined, placementForBackgroundPanel(workspaceId))
  const creatorActorId = typeof args.creatorActorId === 'string' ? args.creatorActorId : undefined
  if (creatorActorId) useAppStore.getState().initializePanelCreatorActorId(workspaceId, panelId, creatorActorId)
  return { panelId, created: true }
}

/** Parse and clamp a time argument against the player's duration. */
function timeArg(value: unknown, duration: number): { time: number; clamped: boolean } | null {
  const seconds = parseMediaTime(value)
  return seconds === null ? null : clampMediaTime(seconds, duration)
}

// --- Methods -------------------------------------------------------------------

// --- Transcripts (REQ-013–016) -----------------------------------------------------

export function transcriptInfo(resolution: TranscriptResolution): TranscriptInfo | null {
  if (resolution.ok) {
    const { path, chosen, sparse } = resolution.transcript
    return { path, chosen, usable: true, sparse }
  }
  return resolution.chosen ? { path: resolution.chosen.path, chosen: true, usable: false, sparse: false } : null
}

/** The media file a call addresses, before any panel opens; null leaves the
 *  error to the method's own target check. */
function addressedMedia(workspaceId: string, args: Record<string, unknown>): string | null {
  if (typeof args.panelId === 'string' && args.panelId) return mediaPanel(workspaceId, args.panelId)?.filePath ?? null
  const target = resolveMediaPath(workspaceId, args.path)
  return typeof target === 'string' ? null : target.path
}

/** Apply a call's `transcriptPath` (REQ-015 AC5, AC8): a usable file becomes
 *  the choice for this media file. Returns the refusal, or null to go on. */
async function applyTranscriptPath(workspaceId: string, args: Record<string, unknown>, deps: MediaHostDeps): Promise<MediaMethodOutcome | null> {
  if (args.transcriptPath === undefined || args.transcriptPath === null || args.transcriptPath === '') return null
  if (typeof args.transcriptPath !== 'string') return ok({ error: 'transcript-unusable', reason: 'not-transcript' })
  const media = addressedMedia(workspaceId, args)
  if (!media) return null
  const chosen = await transcriptsOf(deps).choose(workspaceId, media, args.transcriptPath)
  if (chosen.ok) return null
  if (chosen.reason === 'outside-workspace') return fail('outside-workspace')
  return ok({ error: 'transcript-unusable', reason: chosen.reason })
}

/** `state` with the transcript in use filled in. */
async function withTranscript<T extends { path: string; transcript: TranscriptInfo | null }>(workspaceId: string, state: T, duration: number | null, deps: MediaHostDeps): Promise<T> {
  try {
    return { ...state, transcript: transcriptInfo(await transcriptsOf(deps).resolve(workspaceId, state.path, duration)) }
  } catch {
    return state
  }
}

const durationOf = (playback: MediaPlayback) => Number.isFinite(playback.element.duration) ? playback.element.duration : null


async function open(workspaceId: string, args: Record<string, unknown>, deps: MediaHostDeps): Promise<MediaMethodOutcome> {
  if (args.at !== undefined && parseMediaTime(args.at) === null) return fail('bad-time')
  const refusal = await applyTranscriptPath(workspaceId, args, deps)
  if (refusal) return refusal
  const target = await targetPanel(workspaceId, args, { open: true, deps })
  if (typeof target === 'string') return fail(target)
  if ('redirectPanelId' in target) return ok(target)
  if (!('panelId' in target)) return fail('media-not-ready')
  const playback = await readyPlayback(workspaceId, target.panelId, deps)
  if (typeof playback === 'string') return fail(playback)
  let clamped = false
  if (args.at !== undefined) {
    const at = timeArg(args.at, playback.element.duration)!
    playback.endRange()
    playback.seek(at.time)
    clamped = at.clamped
  }
  return ok({ panelId: target.panelId, created: target.created, state: await withTranscript(workspaceId, openState(playback), durationOf(playback), deps), ...(clamped ? { clamped } : {}) })
}

async function control(workspaceId: string, args: Record<string, unknown>, deps: MediaHostDeps): Promise<MediaMethodOutcome> {
  const action = args.action
  if (!['play', 'pause', 'seek', 'speed', 'volume', 'mute'].includes(action as string)) return fail('bad-action')
  if (action === 'seek' && parseMediaTime(args.value) === null) return fail('bad-time')
  if (action === 'speed') {
    const rate = Number(args.value)
    if (args.value === undefined || args.value === null || args.value === '' || !Number.isFinite(rate) || rate < 0.25 || rate > 4) return fail('bad-speed')
  }
  if (action === 'volume' && (args.value === undefined || !Number.isFinite(Number(args.value)))) return fail('bad-value')
  const refusal = await applyTranscriptPath(workspaceId, args, deps)
  if (refusal) return refusal
  const target = await targetPanel(workspaceId, args, { open: true, deps })
  if (typeof target === 'string') return fail(target)
  if ('redirectPanelId' in target) return ok(target)
  if (!('panelId' in target)) return fail('media-not-ready')
  const playback = await readyPlayback(workspaceId, target.panelId, deps)
  if (typeof playback === 'string') return fail(playback)
  // Any control call replaces a playing range (REQ-018 AC6).
  playback.endRange()
  let clamped = false
  switch (action) {
    case 'play':
      try {
        await playback.play()
      } catch {
        return fail('media-not-ready')
      }
      break
    case 'pause':
      playback.pause()
      break
    case 'seek': {
      const at = timeArg(args.value, playback.element.duration)!
      playback.seek(at.time)
      clamped = at.clamped
      break
    }
    case 'speed':
      playback.setSpeed(Number(args.value))
      break
    case 'volume':
      playback.setVolume(Math.min(1, Math.max(0, Number(args.value))))
      break
    case 'mute':
      playback.setMuted(args.value === undefined ? true : args.value === true || args.value === 'true')
      break
  }
  return ok({ panelId: target.panelId, created: target.created, state: await withTranscript(workspaceId, openState(playback), durationOf(playback), deps), ...(clamped ? { clamped } : {}) })
}

async function playRange(workspaceId: string, args: Record<string, unknown>, deps: MediaHostDeps): Promise<MediaMethodOutcome> {
  const fromSeconds = parseMediaTime(args.from)
  const toSeconds = parseMediaTime(args.to)
  if (fromSeconds === null || toSeconds === null) return fail('bad-time')
  if (toSeconds <= fromSeconds) return fail('bad-range')
  const refusal = await applyTranscriptPath(workspaceId, args, deps)
  if (refusal) return refusal
  const target = await targetPanel(workspaceId, args, { open: true, deps })
  if (typeof target === 'string') return fail(target)
  if ('redirectPanelId' in target) return ok(target)
  if (!('panelId' in target)) return fail('media-not-ready')
  const playback = await readyPlayback(workspaceId, target.panelId, deps)
  if (typeof playback === 'string') return fail(playback)
  const duration = playback.element.duration
  const from = clampMediaTime(fromSeconds, duration)
  const to = clampMediaTime(toSeconds, duration)
  if (to.time <= from.time) return fail('bad-range')
  try {
    const rangeId = await playback.playRange(from.time, to.time, args.loop === true)
    return ok({ panelId: target.panelId, created: target.created, state: await withTranscript(workspaceId, openState(playback), durationOf(playback), deps), rangeId, ...(from.clamped || to.clamped ? { clamped: true } : {}) })
  } catch {
    playback.endRange()
    return fail('media-not-ready')
  }
}

async function state(workspaceId: string, args: Record<string, unknown>, deps: MediaHostDeps): Promise<MediaMethodOutcome> {
  const refusal = await applyTranscriptPath(workspaceId, args, deps)
  if (refusal) return refusal
  const target = await targetPanel(workspaceId, args, { open: false, deps })
  if (typeof target === 'string') return fail(target)
  if ('redirectPanelId' in target) return ok(target)
  if ('closed' in target) {
    const duration = await deps.loadDuration(workspaceId, target.closed.path)
    const closed: ClosedMediaState = {
      path: target.closed.path,
      media: target.closed.media,
      open: false,
      duration,
      durationLabel: duration === null ? null : formatMediaTime(duration, duration),
      transcript: null,
    }
    return ok(await withTranscript(workspaceId, closed, duration, deps))
  }
  // Asking about a player never shows it (REQ-019 AC4): wait briefly for one
  // that is mounting, then answer from the saved position.
  const playback = getMediaPlayback(target.panelId)
    ?? await waitForMediaPlayback(target.panelId, Math.min(deps.readyTimeoutMs, 1500)).catch(() => null)
  if (!playback) {
    const saved = await savedState(workspaceId, target.panelId, deps)
    return typeof saved === 'string' ? fail(saved) : ok(await withTranscript(workspaceId, saved, saved.duration, deps))
  }
  try {
    await playback.whenMetadata(deps.readyTimeoutMs)
  } catch {
    return fail('media-not-ready')
  }
  return ok(await withTranscript(workspaceId, openState(playback), durationOf(playback), deps))
}

/** The chat a call came from, for `.cooperate/frames/<chatId>/` (REQ-023 AC2); none for the CLI. */
export function chatIdForActor(workspaceId: string, actorId: unknown): string | undefined {
  if (typeof actorId !== 'string' || !actorId) return undefined
  const root = useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.rootPath
  if (!root) return undefined
  return useChatsStore.getState().getChats(root).find(chat => nativeActorId(workspaceId, chat) === actorId)?.id
}

/** `cate.media.frame`: capture 1–10 frames on a hidden element, save each,
 *  and give each the cue spoken at its time (REQ-022–024). Never opens a panel
 *  and never touches the visible player. */
async function frame(workspaceId: string, args: Record<string, unknown>, deps: MediaHostDeps): Promise<MediaMethodOutcome> {
  const frames = deps.frames ?? defaultFrameDeps
  let mediaPath: string
  let media: MediaKind
  if (typeof args.panelId === 'string' && args.panelId) {
    const panel = mediaPanel(workspaceId, args.panelId)
    if (!panel) return fail('not-media-panel')
    mediaPath = panel.filePath
    media = panel.media
  } else {
    const target = resolveMediaPath(workspaceId, args.path)
    if (typeof target === 'string') return fail(target)
    if (!(await deps.fileExists(workspaceId, target.path))) return fail('file-not-found')
    mediaPath = target.path
    media = target.media
  }
  const rawTimes = Array.isArray(args.at) ? args.at : args.at === undefined ? [] : [args.at]
  if (rawTimes.length === 0 || rawTimes.length > MAX_FRAMES) return fail('bad-times')
  const times = rawTimes.map(parseMediaTime)
  if (times.some(time => time === null)) return fail('bad-time')
  if (media === 'audio') return fail('no-picture')

  const root = useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.rootPath ?? ''
  let savePath: string | undefined
  if (typeof args.savePath === 'string' && args.savePath.trim()) {
    const resolved = resolveWorkspacePath(workspaceId, args.savePath.trim())
    if (!resolved) return fail('outside-workspace')
    savePath = /[\\/]$/.test(args.savePath.trim()) ? `${resolved}/` : resolved
  }
  const refusal = await applyTranscriptPath(workspaceId, args, deps)
  if (refusal) return refusal
  const target = frameTarget({
    mediaPath, root, savePath, count: times.length,
    savePathIsDirectory: savePath ? await frames.isDirectory(workspaceId, savePath.replace(/[\\/]+$/, '')) : false,
    chatId: chatIdForActor(workspaceId, args.callerActorId),
  })

  let captured: FrameOutcome[]
  try {
    captured = await frames.capture(workspaceId, mediaPath, (times as number[]).slice().sort((a, b) => a - b))
  } catch (error) {
    return fail(error instanceof Error && error.message === 'no-picture' ? 'no-picture' : 'media-not-ready')
  }
  const playback = getMediaPlayback(findFilePanel(workspaceId, mediaPath) ?? '')
  const duration = playback ? durationOf(playback) : await deps.loadDuration(workspaceId, mediaPath)
  const resolution = await transcriptsOf(deps).resolve(workspaceId, mediaPath, duration).catch(() => null)
  const cues = resolution?.ok ? resolution.transcript.cues : []
  const labelDuration = duration ?? Math.max(...captured.map(c => ('time' in c ? c.time : 0)))
  const out: unknown[] = []
  const failed: Array<{ requested: number; error: string }> = []
  for (const item of captured) {
    if (!('time' in item)) { failed.push(item); continue }
    const saved = await frames.save(workspaceId, target.dir, target.name(item.time), item.png)
    if (!('path' in saved)) { failed.push({ requested: item.requested, error: saved.error }); continue }
    const cue = cueAt(cues, item.time)
    out.push({
      time: item.time, timeLabel: formatMediaTime(item.time, labelDuration), requested: item.requested,
      path: saved.path, width: item.width, height: item.height,
      cue: cue ? { index: cue.index, speaker: cue.speaker ?? null, text: cue.text, ...(cue.line !== undefined ? { line: cue.line } : {}) } : null,
    })
  }
  return ok({ path: mediaPath, frames: out, ...(failed.length ? { failed } : {}), transcriptPath: resolution?.ok ? resolution.transcript.path : null })
}

/** Cues per page when reading a transcript (REQ-016 AC1). */
export const TRANSCRIPT_PAGE = 200

/** `cate.media.transcript`: read the resolved transcript by page or time
 *  window, or search it (REQ-016). Never opens a panel. */
async function transcript(workspaceId: string, args: Record<string, unknown>, deps: MediaHostDeps): Promise<MediaMethodOutcome> {
  let mediaPath: string
  let playback: MediaPlayback | null = null
  if (typeof args.panelId === 'string' && args.panelId) {
    const panel = mediaPanel(workspaceId, args.panelId)
    if (!panel) return fail('not-media-panel')
    mediaPath = panel.filePath
    playback = getMediaPlayback(args.panelId)
  } else {
    const target = resolveMediaPath(workspaceId, args.path)
    if (typeof target === 'string') return fail(target)
    if (!(await deps.fileExists(workspaceId, target.path))) return fail('file-not-found')
    mediaPath = target.path
    const open = findFilePanel(workspaceId, mediaPath)
    playback = open ? getMediaPlayback(open) : null
  }
  const from = args.from === undefined ? null : parseMediaTime(args.from)
  const to = args.to === undefined ? null : parseMediaTime(args.to)
  if ((args.from !== undefined && from === null) || (args.to !== undefined && to === null)) return fail('bad-time')
  const offset = args.cursor === undefined ? 0 : Number(args.cursor)
  if (!Number.isInteger(offset) || offset < 0) return fail('bad-cursor')
  const refusal = await applyTranscriptPath(workspaceId, args, deps)
  if (refusal) return refusal

  const duration = playback && durationOf(playback) !== null ? durationOf(playback) : await deps.loadDuration(workspaceId, mediaPath)
  const resolution = await transcriptsOf(deps).resolve(workspaceId, mediaPath, duration)
  if (!resolution.ok) {
    return ok({ transcriptPath: null, candidates: resolution.candidates, ...(resolution.chosen ? { chosen: resolution.chosen } : {}) })
  }
  const { transcript: resolved, signature } = resolution
  const { cues } = resolved
  const labelDuration = duration ?? cues[cues.length - 1]?.end ?? cues[cues.length - 1]?.start ?? 0
  const speaker = typeof args.speaker === 'string' && args.speaker.trim() ? args.speaker.trim() : undefined
  const head = { transcriptPath: resolved.path, format: resolved.format, totalCues: cues.length }

  if (typeof args.query === 'string' && args.query.trim()) {
    const hits = await transcriptsOf(deps).search({
      path: resolved.path, ...signature, cues, query: args.query, ...(speaker ? { speaker } : {}),
      ...(args.limit !== undefined ? { limit: Number(args.limit) } : {}),
      ...(duration !== null ? { duration } : {}),
    })
    return ok({ ...head, query: args.query, hits })
  }

  const lower = speaker?.toLowerCase()
  const selected = cues.filter(cue => (from === null || cue.start >= from) && (to === null || cue.start <= to)
    && (!lower || cue.speaker?.toLowerCase() === lower))
  const size = Math.min(TRANSCRIPT_PAGE, Math.max(1, Math.floor(Number(args.limit) || TRANSCRIPT_PAGE)))
  const page = selected.slice(offset, offset + size)
  const next = offset + page.length
  return ok({
    ...head,
    cues: page.map(cue => cueOut(cue, labelDuration)),
    ...(next < selected.length ? { nextCursor: String(next) } : {}),
  })
}

/** Run one cate.media.* method in this window. */
export async function handleMediaMethod(
  workspaceId: string,
  method: string,
  args: Record<string, unknown>,
  deps: MediaHostDeps = defaultDeps,
): Promise<MediaMethodOutcome> {
  switch (method) {
    case 'cate.media.open': return open(workspaceId, args, deps)
    case 'cate.media.control': return control(workspaceId, args, deps)
    case 'cate.media.playRange': return playRange(workspaceId, args, deps)
    case 'cate.media.state': return state(workspaceId, args, deps)
    case 'cate.media.transcript': return transcript(workspaceId, args, deps)
    case 'cate.media.frame': return frame(workspaceId, args, deps)
    default: return fail('unsupported')
  }
}
