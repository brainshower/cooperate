import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, open, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_OPTIMIZATION_CAPTURE, type OptimizationCaptureSettings } from '../../shared/optimizationCapture'
import { clearJournalFiles } from './clearJournal'
import { readCaptureStatistics } from './captureStatistics'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { appendJournalFlag, FLAG_NOTE_LIMIT, formatJournalFlag } from './flags'
import { CaptureStateFile, type CaptureState } from './captureState'
import { makeJournalEvent, limitJournalEvent, type JournalEvent, type JournalInput } from './envelope'
import { JournalFloodCounter, journalFingerprint } from './fingerprint'
import { checkJournalFolder, prepareJournalFolder } from './journalAssets'
import { checkJournalDirectories, ensureChildDirectory, EVIDENCE_FILE, journalDirectoryExists, missingFile, writeAtomically } from './journalFiles'
import { emptyLevelCounts, JournalIndexCache, rebuildJournalIndex } from './journalIndex'
import { installJournalTools, type JournalToolAssets } from './journalTools'
import { createJournalRedactor } from './redact'
import { capJournalEvidence, countJournalEvidence, EVIDENCE_CAP_BYTES, pruneJournal } from './retention'
import { findCrashedRuns, liveMarker } from './runRecovery'
import { testCanWriteJournal } from './testRunGate'
import { archiveFailReason, archiveResult, copyTranscriptToArchive, type TranscriptArchiveRequest } from './transcriptArchive'
import { JournalTimeline, localJournalDay, systemJournalClock, type JournalClock } from './timeline'

const BUFFER_LIMIT = 512
const FLUSH_MS = 1_000
const CHECK_FOLDER_MS = 5_000
const INDEX_MS = 60_000
const UNENDED_RUNS_KEPT = 20
// REQ-008 AC2: these are written at once rather than with the next tick.
const FLUSH_AT_ONCE = new Set(['user.flag', 'run.end', 'run.crashed', 'app.crash', 'agent.process.exit'])

type RunEndReason = 'quit' | 'capture-off' | 'folder-changed' | 'cleared'
export type JournalStatus = 'off' | 'recording' | 'paused'

export interface JournalBuild {
  version: string
  commit: string
  build: 'test' | 'dev' | 'release'
  electron: string
  node: string
  os: string
  pi: string
  computer: string
  role: 'computer' | 'server'
  serverId?: string
}

interface JournalOptions {
  userData: string
  env?: NodeJS.ProcessEnv
  clock?: JournalClock
  build: JournalBuild
  role?: () => Pick<JournalBuild, 'role' | 'serverId'>
  tools?: JournalToolAssets
  home?: string
  secrets?: () => readonly string[]
  onFailure: (reason: 'unsafe-test-folder' | 'write' | 'side' | 'assets' | 'maintenance' | 'state' | 'event') => void
  onStatus?: (status: JournalStatus) => void
  /** Evidence a flag carries (REQ-070): taken as the flag is saved, written after it with its id. */
  flagEvidence?: (envelope: ContextEnvelope | undefined) => ((flag: string) => JournalInput[]) | undefined
  /** The evidence folder's cap (REQ-075 AC4); 200 MB unless a test sets it. */
  evidenceCapBytes?: number
}

interface Run {
  build: JournalBuild
  root: string
  timeline: JournalTimeline
  file: string
  counts: ReturnType<typeof emptyLevelCounts>
  flood: JournalFloodCounter
  identity: { dev: number; ino: number }
  damaged?: boolean
}

interface PendingEvent {
  event: JournalEvent
  details?: unknown
}

export class JournalWriter {
  private readonly clock: JournalClock
  private readonly stateFile: CaptureStateFile
  private readonly env: NodeJS.ProcessEnv
  private state: CaptureState = {}
  private settings = DEFAULT_OPTIMIZATION_CAPTURE
  private chain: Promise<void> = Promise.resolve()
  private run?: Run
  private timer?: NodeJS.Timeout
  private pending: PendingEvent[] = []
  private cloneSafeRoot?: string
  private lastFolderCheck = 0
  private lastIndex = 0
  private failures = new Set<Parameters<JournalOptions['onFailure']>[0]>()
  private stateDirty = false
  private flushScheduled = false
  /** An at-once flush is queued and hasn't begun: it will write what is recorded until then. */
  private urgentQueued = false
  private missedBuffer = 0
  private missedBufferFrom?: string
  private lastPruneDay?: string
  private readonly indexCache = new JournalIndexCache()
  private closing = false
  status: JournalStatus = 'off'

  constructor(private readonly options: JournalOptions) {
    this.clock = options.clock ?? systemJournalClock
    this.env = options.env ?? process.env
    this.stateFile = new CaptureStateFile(options.userData)
  }

  private report(kind: Parameters<JournalOptions['onFailure']>[0]) {
    if (this.failures.has(kind)) return
    this.failures.add(kind)
    // Report only the operational code, never the event's text or a path.
    this.options.onFailure(kind)
  }

  private setStatus(status: JournalStatus) {
    if (this.status === status) return
    this.status = status
    this.options.onStatus?.(status)
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(work).catch(() => this.report('maintenance'))
    return this.chain
  }

  configure(settings: OptimizationCaptureSettings): Promise<void> {
    return this.enqueue(async () => {
      const oldFolder = this.settings.folder
      const folder = settings.folder
      const wanted = settings.enabled && folder && path.isAbsolute(folder)
      if (wanted && this.cloneSafeRoot !== folder) {
        if (!await testCanWriteJournal(folder, this.options.userData, this.env)) {
          await this.endRun('capture-off')
          this.settings = { ...settings, enabled: false }
          this.stopTimer()
          this.setStatus('off')
          this.report('unsafe-test-folder')
          return
        }
        this.cloneSafeRoot = folder
      }
      if (!wanted || folder !== oldFolder) {
        await this.endRun(wanted ? 'folder-changed' : 'capture-off')
        this.setStatus('off')
      }
      if (!wanted && this.timer && this.state.pause) {
        // A pause belongs to the capture that was running; turning capture
        // off ends it, so a later start does not report time spent off.
        delete this.state.pause
        this.stateDirty = true
      }
      this.settings = settings
      if (!wanted) { this.stopTimer(); await this.saveState(); return }
      if (!this.timer) {
        this.state = await this.stateFile.read().catch(() => { this.report('state'); return {} })
        this.timer = setInterval(() => { void this.tick() }, FLUSH_MS)
        this.timer.unref()
      }
      const folderKey = createHash('sha256').update(path.resolve(folder)).digest('hex')
      if (this.state.folderKey !== folderKey) {
        if (this.state.folderKey || (oldFolder && oldFolder !== folder)) {
          delete this.state.collected
          delete this.state.lastCleanup
          delete this.state.pause
        }
        this.state.folderKey = folderKey
        this.stateDirty = true
      }
      await this.checkWritableFolder()
    })
  }

  record(input: JournalInput, details?: unknown): boolean {
    return this.take(input, details) !== false
  }

  /** Records the event and hands back its id (a profile names the event that started it by it,
   *  REQ-072); undefined when it wasn't written or was folded into a flood's summary. */
  recordEvent(input: JournalInput): string | undefined {
    const taken = this.take(input)
    return typeof taken === 'string' ? taken : undefined
  }

  /** Saves a large piece of evidence (a CPU profile) as `evidence/<day>/<name>` in the journal,
   *  keeping the folder under its cap (REQ-075 AC4). Its name in the folder, or undefined when
   *  capture isn't recording or the name isn't a plain evidence file name. */
  async saveEvidence(name: string, contents: string): Promise<string | undefined> {
    if (!EVIDENCE_FILE.test(name)) return undefined
    let saved: string | undefined
    await this.enqueue(async () => {
      const run = this.run
      if (!run || this.status !== 'recording' || !await this.sameRoot(run).catch(() => false)) return
      try {
        await checkJournalDirectories(run.root)
        const folder = await ensureChildDirectory(await ensureChildDirectory(run.root, 'evidence'), run.timeline.day)
        await writeAtomically(path.join(folder, name), contents)
        saved = `${run.timeline.day}/${name}`
        await capJournalEvidence(run.root, this.options.evidenceCapBytes ?? EVIDENCE_CAP_BYTES)
      } catch { this.report('side') }
    })
    return saved
  }

  /** How many files ending in `suffix` today's evidence folder holds, so a daily limit
   *  survives a restart. */
  async evidenceCount(suffix: string): Promise<number> {
    const run = this.run
    if (!run || this.status !== 'recording') return 0
    try { return await countJournalEvidence(run.root, run.timeline.day, suffix) } catch { return 0 }
  }

  /** The event's id once taken, true when a flood folded it in, false when it wasn't. */
  private take(input: JournalInput, details?: unknown): string | boolean {
    if (this.status === 'off' || this.closing) return false
    if (this.status === 'paused' || !this.run) { this.miss(1); return false }
    const item = this.prepareEvent(this.run, input, details)
    if (!item) return false
    if (!this.run.flood.take(item.event)) return true
    if (this.pending.length >= BUFFER_LIMIT) {
      const debug = this.pending.findIndex(entry => entry.event.level === 'debug')
      this.missedBufferFrom ??= new Date(this.clock.wall()).toISOString()
      if (debug < 0 && item.event.level === 'debug') { this.missedBuffer++; return false }
      this.pending.splice(Math.max(debug, 0), 1)
      this.missedBuffer++
    }
    this.pending.push(item)
    if (item.event.level === 'error' || FLUSH_AT_ONCE.has(input.kind)) this.scheduleFlush()
    return item.event.id
  }

  get collected() { return this.state.collected ?? null }
  get lastCleanup() { return this.state.lastCleanup ?? null }

  async statistics() {
    const run = this.run
    if (!run || this.status !== 'recording') return this.collected
    const now = this.clock.wall()
    const current = await readCaptureStatistics(run.root, now, this.clock.offset(now))
    if (this.run !== run || this.status !== 'recording') return this.collected
    this.state.collected = current
    this.stateDirty = true
    return current
  }

  async clear(): Promise<string[]> {
    let failed: string[] = []
    await this.enqueue(async () => {
      const run = this.run
      if (!run || this.status !== 'recording' || !await this.sameRoot(run)) return
      this.closing = true
      try {
        await checkJournalFolder(run.root)
        this.drainFlood(run, true)
        await this.writePending()
        if (this.status !== 'recording') return
        this.makeRunEvent(run, { kind: 'run.end', parent: run.timeline.span, data: { reason: 'cleared', counts: { ...run.counts } } })
        await this.writePending()
        if (this.status !== 'recording') return
        await rm(liveMarker(run.root, run.timeline.run), { force: true })
        failed = await clearJournalFiles(run.root, this.clock.wall())
        const currentAssets = await prepareJournalFolder(run.root, Boolean(this.options.tools))
        if (currentAssets) await installJournalTools(run.root, this.options.tools).catch(() => this.report('assets'))
        await ensureChildDirectory(path.join(run.root, 'runs'), run.timeline.day)
        if (!failed.includes(path.relative(run.root, run.file)) || !await this.runFileExists(run.file)) {
          await writeFile(run.file, '', { flag: 'wx', mode: 0o600 })
        }
        await writeFile(liveMarker(run.root, run.timeline.run), '', { flag: 'wx', mode: 0o600 })
        await this.touchMarker(run.root, run.timeline.run)
        run.counts = emptyLevelCounts()
        this.state = { folderKey: this.state.folderKey }
        this.stateDirty = true
        this.makeRunEvent(run, { kind: 'run.start', span: run.timeline.span, data: {
          ...run.build, tzOffset: run.timeline.offset, capture: this.settings, afterClear: true
        } })
        await this.writePending()
        this.indexCache.clear()
        await rebuildJournalIndex(run.root, this.clock.wall(), this.indexCache)
      } catch {
        await this.pauseWriting(0)
      } finally {
        this.closing = false
      }
    })
    return failed
  }

  async saveFlag(note: string, via: 'key' | 'cli', envelope?: ContextEnvelope, context: Pick<JournalInput, 'ws' | 'panel' | 'ref' | 'actor' | 'tags' | 'parent' | 'flagSource'> & { server?: string } = {}): Promise<'written' | 'unavailable' | 'failed'> {
    if (note.length > FLAG_NOTE_LIMIT) return 'failed'
    const { server, ...attribution } = context
    let evidence: ((flag: string) => JournalInput[]) | undefined
    try { evidence = this.options.flagEvidence?.(envelope) } catch { /* The flag is saved without it. */ }
    let outcome: 'written' | 'unavailable' | 'failed' = 'unavailable'
    await this.enqueue(async () => {
      const run = this.run
      if (this.status !== 'recording' || !run) return
      if (!await this.sameRoot(run).catch(() => false)) {
        await this.pauseWriting(1)
        return
      }
      const data = { note, via, ...(envelope && { envelope }), ...(server && { server }), ...(via === 'key' && attribution.actor && { agent: attribution.actor }) }
      const item = this.prepareEvent(run, {
        kind: 'user.flag', panel: envelope?.rendering.panel?.id, ...attribution, data
      })
      if (!item) { outcome = 'failed'; return }
      this.pending.push(item)
      let extra: JournalInput[] = []
      try { extra = evidence?.(item.event.id) ?? [] } catch { /* The flag is saved without it. */ }
      for (const input of extra) {
        const linked = this.prepareEvent(run, input)
        if (linked) this.pending.push(linked)
      }
      await this.writePending()
      if (this.status !== 'recording') return
      outcome = 'written'
      const clean = item.event.data
      try {
        await appendJournalFlag(path.join(run.root, 'flags', run.timeline.day + '.md'),
          formatJournalFlag(item.event.id, item.event.ts, String(clean?.note ?? ''), clean?.envelope as ContextEnvelope | undefined))
      } catch { this.report('side') }
    })
    return outcome
  }

  async archiveTranscript(request: TranscriptArchiveRequest): Promise<void> {
    const run = this.run
    if (this.status === 'paused') { this.miss(1); return }
    if (!run || this.status !== 'recording') return
    const controller = new AbortController()
    let timeout: NodeJS.Timeout | undefined
    try {
      const deadline = new Promise<undefined>(resolve => {
        timeout = setTimeout(() => { controller.abort(); resolve(undefined) }, 30_000)
        timeout.unref()
      })
      const copy = async () => {
        if (!await this.sameRoot(run) || this.run !== run || this.status !== 'recording') throw new Error('archive-unavailable')
        return copyTranscriptToArchive(run.root, run.timeline.day, request, controller.signal)
      }
      const result = await Promise.race([copy(), deadline])
      if (this.run === run) this.record({
        kind: 'agent.transcript.archived',
        ...(result?.session && { ref: { session: result.session } }),
        data: archiveResult(request, result, result ? undefined : 'timeout')
      })
    } catch (error) {
      if (this.run === run) this.record({ kind: 'agent.transcript.archived', data: archiveResult(request, undefined, archiveFailReason(error)) })
    } finally {
      clearTimeout(timeout)
    }
  }

  flush(): Promise<void> {
    return this.enqueue(() => this.writePending())
  }

  checkFolder(): Promise<void> {
    return this.enqueue(() => this.checkWritableFolder())
  }

  private scheduleFlush() {
    if (this.urgentQueued) return
    this.urgentQueued = true
    void this.enqueue(() => {
      // Cleared before the write takes its events: one recorded after that needs a flush of its own.
      this.urgentQueued = false
      return this.writePending()
    })
  }

  private tick() {
    if (this.flushScheduled) return this.chain
    this.flushScheduled = true
    return this.enqueue(async () => {
      try {
        const now = this.clock.mono()
        if (now - this.lastFolderCheck >= CHECK_FOLDER_MS) await this.checkWritableFolder()
        if (this.run && this.status === 'recording') {
          this.drainFlood(this.run)
          await this.writePending()
          if (this.status === 'recording' && now - this.lastIndex >= INDEX_MS) {
            this.lastIndex = now
            await this.maintain(this.run)
          }
        }
        await this.saveState()
      } finally {
        this.flushScheduled = false
      }
    })
  }

  private prepareEvent(run: Run, input: JournalInput, details?: unknown): PendingEvent | undefined {
    try {
      const redact = createJournalRedactor({ home: this.options.home ?? '', secrets: this.options.secrets?.() ?? [] })
      const event = makeJournalEvent(run.timeline.stamp(), input, redact)
      event.fp = journalFingerprint(event)
      return { event: limitJournalEvent(event), ...(details !== undefined ? { details: redact(details) } : {}) }
    } catch {
      this.report('event')
      return undefined
    }
  }

  private drainFlood(run: Run, all = false) {
    const now = run.timeline.elapsed()
    for (const event of run.flood.drain(now, all)) {
      this.pending.push({ event: limitJournalEvent({ ...event, ...run.timeline.stamp() }) })
    }
    if (this.missedBuffer) {
      // INV-05: events dropped from a full buffer are counted in the journal.
      const missed = this.missedBuffer
      const from = this.missedBufferFrom ?? new Date(this.clock.wall()).toISOString()
      this.missedBuffer = 0
      this.missedBufferFrom = undefined
      this.makeRunEvent(run, { kind: 'journal.gap', parent: run.timeline.span, data: { from, to: new Date(this.clock.wall()).toISOString(), missed } })
    }
  }

  private makeRunEvent(run: Run, input: JournalInput) {
    const item = this.prepareEvent(run, input)
    if (item) this.pending.push(item)
  }

  private async startRun(root: string) {
    const { dev, ino } = await stat(root)
    const currentAssets = await prepareJournalFolder(root, Boolean(this.options.tools))
    if (currentAssets) await installJournalTools(root, this.options.tools).catch(() => this.report('assets'))
    const timeline = new JournalTimeline(this.clock)
    const runDirectory = await ensureChildDirectory(path.join(root, 'runs'), timeline.day)
    const file = path.join(runDirectory, timeline.run + '.jsonl')
    const marker = liveMarker(root, timeline.run)
    await writeFile(marker, '', { flag: 'wx', mode: 0o600 })
    await this.touchMarker(root, timeline.run)
    try {
      await writeFile(file, '', { flag: 'wx', mode: 0o600 })
    } catch (err) {
      await rm(marker, { force: true }).catch(() => {})
      throw err
    }
    const build = { ...this.options.build, ...this.options.role?.() }
    const run: Run = { root, timeline, file, build, counts: emptyLevelCounts(), flood: new JournalFloodCounter(), identity: { dev, ino } }
    this.run = run
    this.makeRunEvent(run, {
      kind: 'run.start', span: timeline.span,
      data: { ...build, tzOffset: timeline.offset, capture: this.settings }
    })
    const unended = new Set(this.state.unendedRuns ?? [])
    for (const crash of await findCrashedRuns(root, this.clock.wall(), unended)) {
      this.makeRunEvent(run, { kind: 'run.crashed', parent: timeline.span, data: { ...crash } })
      await rm(liveMarker(root, crash.prevRun), { force: true }).catch(() => {})
    }
    for (const ended of unended) await rm(liveMarker(root, ended), { force: true }).catch(() => {})
    if (unended.size) { delete this.state.unendedRuns; this.stateDirty = true }
  }

  // REQ-013 AC1: retention and the size cap run when a run starts and again
  // when the local day changes; the index is updated every minute from the
  // run files that changed (REQ-010 AC5) and rebuilt whole after a removal.
  private async maintain(run: Run, starting = false) {
    try {
      const now = this.clock.wall()
      const day = localJournalDay(now, this.clock.offset(now))
      if (starting || day !== this.lastPruneDay) await this.prune(run, now, day)
      if (this.status === 'recording') {
        await rebuildJournalIndex(run.root, now, this.indexCache)
        this.state.collected = await readCaptureStatistics(run.root, now, this.clock.offset(now))
        this.stateDirty = true
      }
    } catch { this.report('maintenance') }
  }

  private async prune(run: Run, now: number, day: string) {
    this.lastPruneDay = day
    this.indexCache.clear()
    const result = await pruneJournal(run.root, day, now, this.settings.retentionDays, this.settings.sizeCapBytes)
    for (const data of result.records) {
      // An oversized active day stays active. Avoid repeating the same
      // no-deletion notice when a later run starts on the same day.
      if (this.capReportedDay === day && data.bytes === 0) continue
      this.makeRunEvent(run, { kind: 'journal.pruned', parent: run.timeline.span, data: { ...data } })
      if (data.capMet === false) this.capReportedDay = day
    }
    if (result.days) {
      this.state.lastCleanup = {
        at: new Date(now).toISOString(), days: result.days,
        bytes: result.records.reduce((sum, record) => sum + record.bytes, 0)
      }
      this.stateDirty = true
    }
    await this.writePending()
  }

  private capReportedDay?: string

  private async touchMarker(root: string, run: string) {
    const now = new Date(this.clock.wall())
    try {
      await utimes(liveMarker(root, run), now, now)
    } catch (error) {
      // Another instance removes markers it finds stale (after a long sleep,
      // say); this run is still live, so its marker is put back.
      if (!missingFile(error)) throw error
      await writeFile(liveMarker(root, run), '', { flag: 'a', mode: 0o600 })
      await utimes(liveMarker(root, run), now, now)
    }
  }

  private async sameRoot(run: Run): Promise<boolean> {
    const info = await stat(run.root)
    return info.isDirectory() && info.dev === run.identity.dev && info.ino === run.identity.ino
  }

  private async runFileExists(file: string) {
    try { return (await lstat(file)).isFile() }
    catch (error) { if (missingFile(error)) return false; throw error }
  }

  private async checkWritableFolder() {
    this.lastFolderCheck = this.clock.mono()
    const folder = this.settings.folder
    if (!this.settings.enabled || !folder) return
    try {
      if (!await testCanWriteJournal(folder, this.options.userData, this.env)) {
        this.report('unsafe-test-folder')
        throw new Error('unsafe-test-folder')
      }
      await checkJournalDirectories(folder)
      const old = this.run
      if (old && !old.damaged && await this.sameRoot(old) && await this.runFileExists(old.file)) {
        await journalDirectoryExists(path.dirname(old.file))
        await this.touchMarker(folder, old.timeline.run)
      } else {
        if (old && await this.sameRoot(old).catch(() => false)) await rm(liveMarker(old.root, old.timeline.run), { force: true })
        await this.startRun(folder)
      }
      const run = this.run!
      this.setStatus('recording')
      this.failures.delete('write')
      const pause = this.state.pause
      if (pause) {
        this.makeRunEvent(run, {
          kind: 'journal.gap', parent: run.timeline.span,
          data: { ...pause, to: new Date(this.clock.wall()).toISOString() }
        })
        delete this.state.pause
        this.stateDirty = true
      }
      await this.writePending()
      if (this.status === 'recording' && old !== this.run) {
        this.lastIndex = this.clock.mono()
        await this.maintain(run, true)
      }
    } catch {
      await this.pauseWriting(0)
    }
    await this.saveState()
  }

  private miss(count: number) {
    this.state.pause ??= { from: new Date(this.clock.wall()).toISOString(), missed: 0 }
    this.state.pause.missed += count
    this.stateDirty = true
  }

  private async pauseWriting(count: number) {
    this.miss(count + this.pending.length)
    this.pending = []
    this.setStatus('paused')
    this.report('write')
    await this.saveState()
  }

  private async writeEvent(run: Run, item: PendingEvent) {
    const event = item.event
    const error = event.data?.error
    if (item.details !== undefined && error && typeof error === 'object') {
      const relative = `details/${run.timeline.day}/${event.id}.json`
      try {
        await ensureChildDirectory(path.join(run.root, 'details'), run.timeline.day)
        await writeAtomically(path.join(run.root, relative), JSON.stringify(item.details) + '\n')
        Object.assign(error, { side: relative })
        limitJournalEvent(event)
      } catch { this.report('side') }
    }
    const line = Buffer.from(JSON.stringify(event) + '\n')
    const file = await open(run.file, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0))
    try {
      const { bytesWritten } = await file.write(line)
      if (bytesWritten !== line.length) {
        run.damaged = true
        throw new Error('partial-event')
      }
    } finally {
      await file.close()
    }
    run.counts[event.level]++
  }

  private async writePending() {
    const run = this.run
    if (this.status !== 'recording' || !run || !this.pending.length) return
    const pending = this.pending
    this.pending = []
    let written = 0
    try {
      if (!await this.sameRoot(run)) throw new Error('missing-run')
      await checkJournalDirectories(run.root)
      if (!await journalDirectoryExists(path.dirname(run.file)) || !(await lstat(run.file)).isFile()) throw new Error('missing-run')
      for (const item of pending) {
        await this.writeEvent(run, item)
        written++
      }
    } catch {
      await this.pauseWriting(pending.length - written)
    }
  }

  private async endRun(reason: RunEndReason) {
    const run = this.run
    if (!run) return
    this.closing = true
    try {
      if (this.status === 'recording') {
        this.drainFlood(run, true)
        await this.writePending()
        if (this.status === 'recording') {
          this.makeRunEvent(run, { kind: 'run.end', parent: run.timeline.span, data: { reason, counts: { ...run.counts } } })
          await this.writePending()
        }
        if (this.status === 'recording') {
          await rm(liveMarker(run.root, run.timeline.run), { force: true }).catch(() => this.report('maintenance'))
          await rebuildJournalIndex(run.root, this.clock.wall(), this.indexCache).catch(() => this.report('maintenance'))
        }
      }
      if (this.status === 'paused') {
        this.state.unendedRuns = [...(this.state.unendedRuns ?? []), run.timeline.run].slice(-UNENDED_RUNS_KEPT)
        this.stateDirty = true
      }
    } finally {
      this.run = undefined
      this.pending = []
      this.closing = false
    }
  }

  private stopTimer() {
    clearInterval(this.timer)
    this.timer = undefined
  }

  stop(reason: RunEndReason): Promise<void> {
    this.stopTimer()
    return this.enqueue(async () => {
      await this.endRun(reason)
      await this.saveState()
      this.setStatus('off')
    })
  }

  private async saveState() {
    if (!this.stateDirty) return
    this.stateDirty = false
    try { await this.stateFile.write(this.state) }
    catch { this.report('state'); this.stateDirty = true }
  }
}
