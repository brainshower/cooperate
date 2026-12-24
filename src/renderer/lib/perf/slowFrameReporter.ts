// A window's slow frames, for the optimization journal (REQ-072 AC1): Chromium's long-animation-
// frame reports of 200 ms or more, each with its length, the time spent in forced style and layout,
// the five scripts that ran longest (address, function and character position, which main turns
// into a source file) and the panel types on screen. Frames are sent to main in batches, at most
// one send a second, never one call per frame.
//
// On only while capture records (installSlowFrameReporting): with capture off there is no
// observer and no timer. Unrelated to the CATE_PERF developer counters in perfClient.ts.

/** A frame this long is reported. */
export const REPORTED_FRAME_MS = 200
/** Frames are sent at most this often. */
export const BATCH_MS = 1000
/** The most frames one send carries (main admits no more). */
export const FRAMES_PER_BATCH = 20
/** The most frames waiting to be sent; older ones are dropped. */
const MOST_PENDING = 60
const SCRIPTS_PER_FRAME = 5
/** A script's invoker names it when it has no function name: an event listener or callback
 *  (`DIV.onclick`, `Window.requestAnimationFrame`), never a script's address. */
const NAMED_INVOKERS = new Set(['event-listener', 'user-callback'])
const INVOKER = /^[A-Za-z0-9_$#.[\]:-]{1,80}$/

/** The fields of a long-animation-frame report and its scripts that are read here. */
export interface LoafScript {
  duration: number; sourceURL?: string; sourceFunctionName?: string; sourceCharPosition?: number
  invoker?: string; invokerType?: string; forcedStyleAndLayoutDuration?: number
}
export interface LoafEntry { startTime: number; duration: number; scripts?: LoafScript[] }
export interface ReportedFrame { at: number; ms: number; layoutMs?: number; scripts: Array<{ url: string; fn: string; char?: number; ms: number }>; panels?: Record<string, number> }

export interface SlowFrameReporterOptions {
  send: (frames: ReportedFrame[]) => void
  /** Starts observing long frames; undefined where they aren't reported. */
  observe?: (onEntries: (entries: LoafEntry[]) => void) => { disconnect(): void } | undefined
  /** The panel types on screen, by count. */
  panels?: () => Record<string, number>
  timeOrigin?: number
}

/** Chromium's long-animation-frame observer, where this window has one. */
function observeLongFrames(onEntries: (entries: LoafEntry[]) => void): { disconnect(): void } | undefined {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) return undefined
  try {
    const observer = new PerformanceObserver(list => onEntries(list.getEntries() as unknown as LoafEntry[]))
    observer.observe({ type: 'long-animation-frame', buffered: false })
    return observer
  } catch { return undefined }
}

/** The panel types this window shows, by count: panels hidden behind another tab aren't counted. */
function panelsOnScreen(): Record<string, number> {
  const counts: Record<string, number> = {}
  if (typeof document === 'undefined') return counts
  for (const element of document.querySelectorAll<HTMLElement>('[data-panel-type]')) {
    const visible = typeof element.checkVisibility === 'function' ? element.checkVisibility() : element.offsetParent !== null
    const type = element.dataset.panelType
    if (visible && type) counts[type] = (counts[type] ?? 0) + 1
  }
  return counts
}

const functionName = (script: LoafScript) =>
  script.sourceFunctionName || (script.invokerType && NAMED_INVOKERS.has(script.invokerType) && script.invoker && INVOKER.test(script.invoker) ? script.invoker : '')

export function createSlowFrameReporter(options: SlowFrameReporterOptions) {
  const observe = options.observe ?? observeLongFrames
  const panels = options.panels ?? panelsOnScreen
  let observer: { disconnect(): void } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: ReportedFrame[] = []

  function flush(): void {
    timer = undefined
    const batch = pending.splice(0, FRAMES_PER_BATCH)
    if (batch.length) { try { options.send(batch) } catch { /* the window keeps running whatever main does */ } }
    if (pending.length && observer) timer = setTimeout(flush, BATCH_MS)
  }

  function onEntries(entries: LoafEntry[]): void {
    const origin = options.timeOrigin ?? performance.timeOrigin
    let onScreen: Record<string, number> | undefined
    for (const entry of entries) {
      if (!(entry.duration >= REPORTED_FRAME_MS)) continue
      const scripts = [...(entry.scripts ?? [])]
      const layoutMs = scripts.reduce((sum, script) => sum + (script.forcedStyleAndLayoutDuration ?? 0), 0)
      onScreen ??= panels()
      pending.push({
        at: Math.round(origin + entry.startTime), ms: Math.round(entry.duration), ...(layoutMs > 0 ? { layoutMs: Math.round(layoutMs) } : {}),
        scripts: scripts.sort((a, b) => b.duration - a.duration).slice(0, SCRIPTS_PER_FRAME).map(script => ({
          url: script.sourceURL ?? '', fn: functionName(script),
          ...(typeof script.sourceCharPosition === 'number' && script.sourceCharPosition >= 0 ? { char: script.sourceCharPosition } : {}),
          ms: Math.round(script.duration),
        })),
        ...(Object.keys(onScreen).length ? { panels: onScreen } : {}),
      })
    }
    if (pending.length > MOST_PENDING) pending = pending.slice(-MOST_PENDING)
    if (pending.length && !timer) timer = setTimeout(flush, BATCH_MS)
  }

  return {
    start(): void {
      if (observer) return
      observer = observe(onEntries)
    },
    stop(): void {
      observer?.disconnect()
      observer = undefined
      if (timer) clearTimeout(timer)
      timer = undefined
      pending = []
    },
    get running(): boolean { return observer !== undefined },
  }
}

/** The preload's part of reporting (electronAPI). */
export interface SlowFrameCaptureApi {
  captureSlowFrames?: (frames: ReportedFrame[]) => void
  captureGet?: () => Promise<{ status: string } | null>
  onCaptureStatusChanged?: (callback: (status: string) => void) => () => void
}

/** Reports this window's slow frames while capture records; the returned function stops it. */
export function installSlowFrameReporting(api: SlowFrameCaptureApi | undefined, options: Partial<SlowFrameReporterOptions> = {}): () => void {
  const send = api?.captureSlowFrames
  if (!send) return () => {}
  const reporter = createSlowFrameReporter({ ...options, send })
  let told = false
  const follow = (status: string) => { if (status === 'off') reporter.stop(); else reporter.start() }
  const unsubscribe = api.onCaptureStatusChanged?.(status => { told = true; follow(status) })
  void api.captureGet?.().then(view => { if (!told && view) follow(view.status) }).catch(() => {})
  return () => { unsubscribe?.(); reporter.stop() }
}
