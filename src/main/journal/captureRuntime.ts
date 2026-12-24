import { app, BrowserWindow } from 'electron'
import log from '../logger'
import { computerName } from '../serve/computerName'
import { startedWindowless } from '../serve/startServer'
import { ensureServerId, fileSetUpMarkStore } from '../serve/serverIdentity'
import { serveRoot } from '../serve/serveRoot'
import { setUpAsServer } from '../serve/serveState'
import { journalMachineRole } from './runtimeEvents'
import { PI_VERSION } from '../../runtime/piVersion'
import { captureBuildType } from './testRunGate'
import { JournalWriter } from './journalWriter'
import { journalToolsAsset } from './journalToolsAsset'
import { createBrowserEvidence } from './browserEvidence'
import { mainProfileTarget, windowProfileTarget, type ProfiledContents } from './cpuProfiles'
import { readOptional } from './journalFiles'
import { createLagCapture } from './lagCapture'
import { createSourceResolver } from './sourceResolver'
import { recordWorkStormsWith, workCounts } from './workCounters'
import { createProcessSamples } from './processSamples'
import { allocationTargetOf, readPerfCounts, readProcesses } from './processSampling'
import { readRuntimeUsage } from './runtimeUsage'
import { cateApiTokenRedactionValues } from '../extensions/extensionHostTokens'
import type { ContextEnvelope } from '../../shared/contextCapture'
import type { TranscriptArchiveRequest } from './transcriptArchive'
import type { JournalInput } from './envelope'
import type { OptimizationCaptureSettings } from '../../shared/optimizationCapture'
import type { BuildDetails } from '../aboutPanel'

declare const __BUILD_DETAILS__: BuildDetails | undefined

let writer: JournalWriter | undefined
let configuring: Promise<void> = Promise.resolve()
let providerSecrets: readonly string[] = []
let externalToolSecrets: readonly string[] = []
const statusListeners = new Set<() => void>()

/** Each browser panel's page evidence, written when the panel is flagged (REQ-070). */
export const browserPageEvidence = createBrowserEvidence({
  active: () => optimizationCaptureActive(),
  record: event => recordJournalEvent(event),
})

/** Bundle positions resolved to source through the build's maps, off the main thread. */
const sourceResolver = createSourceResolver({ read: file => readOptional(file) })

/** Slow frames, stalls, CPU profiles and a flag's lag evidence (REQ-072, REQ-075). */
export const lagEvidence = createLagCapture({
  active: () => optimizationCaptureActive(),
  record: event => writer?.recordEvent(event),
  save: async (name, contents) => await writer?.saveEvidence(name, contents),
  savedToday: async () => await writer?.evidenceCount('.cpuprofile') ?? 0,
  windowTarget: id => {
    const window = BrowserWindow.fromId(id)
    return window && !window.isDestroyed() ? windowProfileTarget(window.webContents as unknown as ProfiledContents) : undefined
  },
  mainTarget: () => mainProfileTarget(),
  resolver: sourceResolver,
})

/** Each process's CPU and memory over time, its growth and a busy process (REQ-074). */
const processSamples = createProcessSamples({
  record: event => writer?.recordEvent(event),
  read: readProcesses,
  runtimes: () => readRuntimeUsage(),
  counts: readPerfCounts,
  profile: (process, trigger, cause) => lagEvidence.profile(process, trigger, cause),
  allocation: allocationTargetOf,
  resolver: sourceResolver,
})

// A flag carries the last minute of counters and the latest process samples (REQ-075).
lagEvidence.provide({ counters: at => workCounts.recent(at), perf: at => processSamples.recent(at) })

// Storms of repeated work (REQ-073) go to the journal; the counters run while capture does.
recordWorkStormsWith(event => writer?.recordEvent(event))

/** What a flag carries: a browser panel's page evidence (REQ-070) and the last minute of lag (REQ-075). */
function flagEvidence(envelope: ContextEnvelope | undefined) {
  const parts = [browserPageEvidence.flagEvidence(envelope), lagEvidence.flagEvidence(envelope)].filter(part => part !== undefined)
  return parts.length ? (flag: string) => parts.flatMap(part => part(flag)) : undefined
}

export function onOptimizationCaptureStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

export function optimizationCaptureStatus() { return writer?.status ?? 'off' }

let unsubscribeAuth: (() => void) | undefined
let unsubscribeExternalTools: (() => void) | undefined

async function startRedactionValues(): Promise<void> {
  // An app-driver profile can deliberately refer to the person's provider file.
  // Capture checks in automated runs use synthetic values supplied by their tests.
  if (captureBuildType(false, process.env) === 'test' || unsubscribeAuth) return
  const [{ storedProviderRedactionValues, subscribeAuthChanges }, { externalToolHost }] = await Promise.all([
    import('../../agent/main/authManager'), import('../externalTools/toolHost')
  ])
  let generation = 0
  const refresh = async () => {
    const current = ++generation
    const values = await storedProviderRedactionValues()
    if (current === generation) providerSecrets = values
  }
  await refresh()
  const unsubscribe = subscribeAuthChanges(() => { void refresh().catch(() => log.warn('[journal] redaction-values-failed')) })
  unsubscribeAuth = () => { generation++; unsubscribe() }
  unsubscribeExternalTools = await externalToolHost.observeRedactionValues(values => { externalToolSecrets = values })
}

export function configureOptimizationCapture(settings: OptimizationCaptureSettings): Promise<void> {
  configuring = configuring.then(async () => {
    if (settings.enabled && settings.folder) await startRedactionValues()
    if (settings.enabled && settings.folder && !writer) {
      writer = new JournalWriter({
        userData: app.getPath('userData'),
        tools: journalToolsAsset,
        home: app.getPath('home'),
        secrets: () => [...providerSecrets, ...externalToolSecrets, ...cateApiTokenRedactionValues()],
        build: {
          build: captureBuildType(app.isPackaged, process.env),
          version: app.getVersion(),
          commit: typeof __BUILD_DETAILS__ === 'undefined' ? 'unknown' : __BUILD_DETAILS__.commit,
          electron: process.versions.electron ?? 'unknown',
          node: process.versions.node,
          os: `${process.platform} ${process.getSystemVersion()}`,
          pi: PI_VERSION,
          computer: await computerName(),
          role: 'computer'
        },
        role: () => {
          try {
            const root = serveRoot()
            return journalMachineRole(startedWindowless(process.argv), setUpAsServer() || fileSetUpMarkStore(root).load(), () => ensureServerId(root))
          } catch { return { role: 'computer' } }
        },
        onFailure: code => log.warn('[journal] %s', code),
        flagEvidence,
        onStatus: status => {
          if (status === 'off') { browserPageEvidence.clear(); lagEvidence.clear(); workCounts.stop(); processSamples.stop() }
          else { browserPageEvidence.resume(); workCounts.start(); processSamples.start() }
          for (const listener of statusListeners) listener()
        }
      })
    }
    await writer?.configure(settings)
    if (!settings.enabled) {
      unsubscribeAuth?.()
      unsubscribeAuth = undefined
      unsubscribeExternalTools?.()
      unsubscribeExternalTools = undefined
      providerSecrets = []
      externalToolSecrets = []
    }
  }).catch(() => log.warn('[journal] configuration-failed'))
  return configuring
}

export function optimizationCaptureActive(): boolean {
  return writer !== undefined && writer.status !== 'off'
}

export function recordJournalEvent(input: JournalInput, details?: unknown): boolean {
  return writer?.record(input, details) ?? false
}

/** Records the event and hands back its id, or undefined when it wasn't written. */
export function recordJournalEventId(input: JournalInput): string | undefined {
  return writer?.recordEvent(input)
}

export async function stopOptimizationCapture(): Promise<void> {
  await configuring
  await writer?.stop('quit')
}

export async function archiveJournalTranscript(request: TranscriptArchiveRequest): Promise<void> {
  await writer?.archiveTranscript(request)
}

export function captureCollected() { return writer?.collected ?? null }
export function captureLastCleanup() { return writer?.lastCleanup ?? null }
export async function captureStatistics() { return await writer?.statistics() ?? null }
export async function clearCaptureJournal() { return await writer?.clear() ?? [] }

export async function saveJournalFlag(note: string, via: 'key' | 'cli', envelope?: ContextEnvelope, context?: Pick<JournalInput, 'ws' | 'panel' | 'ref' | 'actor' | 'tags' | 'parent' | 'flagSource'> & { server?: string }) {
  return await writer?.saveFlag(note, via, envelope, context) ?? 'unavailable'
}
