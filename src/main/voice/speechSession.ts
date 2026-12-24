import { englishT } from '../../shared/i18n'
import {
  SPEECH_MODELS, speechEntryModel, speechEntryShowsWords, speechFailureEnglish,
  type HostedSpeechServiceId, type SpeechDiagnostic, type SpeechFailure, type SpeechResult, type SpeechServiceId, type SpeechStream, type SpeechStart, type SpeechWords, type SpeechWordsUpdate,
} from '../../shared/voice'
import { openDeepgram, openDeepgramPrerecorded } from './deepgram'
import { openGroq } from './groq'
import { openSpeechServer } from './speechServer'
import { isSpeechFailure, speechFailure, type SpeechOptions } from './speechFailure'
import { trackSpeechRequest } from './diagnostics'
import type { SpeechEndpoint } from './speechEndpoints'

/** The chain entry a session is using: its service, the endpoint's name and the model. */
interface Source { service: SpeechServiceId; serviceLabel?: string; model: string }
interface Session {
  owner: number; opts: SpeechStart; stream?: SpeechStream
  /** The WebM recording, for Deepgram and Groq and for replaying to a fallback. */
  chunks: Uint8Array[]
  /** 16 kHz mono PCM, kept only when the chain has a speech server. */
  pcm: Uint8Array[]; takesPcm: boolean
  /** The chain entry in use, and what it is. */
  index: number; source: Source
  attempts: SpeechDiagnostic[]; released?: boolean
  abortFinalization?: () => void
  /** The Primary's failure, and the last real failure after it (an unusable fallback is skipped, not counted). */
  primaryFailure?: SpeechFailure; lastFailure?: SpeechFailure
  startedAt: number; audioMs?: number; restoreTimer?: ReturnType<typeof setTimeout>
  retrying?: Promise<SpeechResult | SpeechFailure>; pending?: Promise<SpeechResult | SpeechFailure>; cancelled?: boolean; partial?: string
  /** Words as you speak: the last number sent, and whether the window still takes them. */
  wordsSeq: number; wordsDone?: boolean
}
export interface SpeechSessionDeps {
  key: (service: HostedSpeechServiceId) => Promise<string | null>
  /** This computer's AI-models Custom endpoints, with their keys. */
  endpoints?: () => Promise<SpeechEndpoint[]>
  /** E2E only: where Deepgram and Groq requests go. */
  endpoint?: string
  /** Words as you speak, for the window that owns the session only. */
  words?: (owner: number, words: SpeechWords) => void
}
/** Failures after which the next usable entry of the chain is tried. `not-set-up` is an entry
 *  that can't be used (key missing, endpoint removed, model gone): it is skipped. */
const ADVANCES: readonly SpeechFailure['kind'][] = ['auth', 'rate-limit', 'network', 'timeout', 'service', 'not-set-up']

export function speechEndpoint(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.CATE_E2E === '1' ? env.CATE_E2E_SPEECH_ENDPOINT : undefined
}

/** Owns audio exclusively in memory; sender ownership applies to every operation. Runs the
 *  speech chain: the Primary first, then each usable fallback in order, given the same recording. */
export class SpeechSessions {
  private sessions = new Map<string, Session>()
  private live: string | null = null
  constructor(private deps: SpeechSessionDeps) {}

  async start(owner: number, opts: SpeechStart): Promise<SpeechFailure | null> {
    const first = opts.chain[0]
    // The slot is app-wide: say so, rather than blame the speech service.
    if (this.live || this.sessions.has(opts.sessionId)) {
      return { kind: 'service', service: first.service, detail: 'busy', reason: speechFailureEnglish({ kind: 'service', service: first.service, detail: 'busy' }) }
    }
    const session: Session = { owner, opts: { ...opts, chain: opts.chain.map(entry => ({ ...entry })) }, attempts: [], chunks: [], pcm: [],
      takesPcm: opts.chain.some(entry => entry.service === 'speech-server'), index: 0, source: sourceOf(first), startedAt: performance.now(), wordsSeq: 0 }
    this.sessions.set(opts.sessionId, session)
    this.live = opts.sessionId
    try {
      session.stream = await this.openFrom(session, 0, false)
      if (this.sessions.get(opts.sessionId) !== session) { session.stream.dispose(); return this.sourceFailure(session, 'service') }
      return null
    } catch (error) {
      if (this.sessions.get(opts.sessionId) === session) this.release(owner, opts.sessionId)
      return this.failedResult(session, this.failure(session, error))
    }
  }
  /** Opens one entry. `replay`: it gets a finished recording rather than live audio, so
   *  Deepgram answers through its pre-recorded request. */
  private async open(session: Session, index: number, replay: boolean): Promise<SpeechStream> {
    const entry = session.opts.chain[index]
    session.index = index
    session.source = sourceOf(entry)
    const gone = () => session.released || session.cancelled
    const diagnostic = (attempt: SpeechDiagnostic) => { session.attempts.push(attempt) }
    // Words come from whichever entry is actually transcribing, if it can show them (Plan §7
    // Decision 13a): a Primary skipped or failing to open hands words on to a fallback opened live
    // that can (Deepgram, a model server), never to one that can't (Groq). Only a stream opened while
    // the person speaks shows words; a replay after a failure at stop gets a finished recording.
    const words = !replay && session.opts.liveWords && speechEntryShowsWords(entry)
      ? (update: SpeechWordsUpdate) => this.sendWords(session, update) : undefined
    let options: SpeechOptions
    let opening: () => Promise<SpeechStream>
    if (entry.service === 'speech-server') {
      const endpoint = (await this.deps.endpoints?.() ?? []).find(candidate => candidate.id === entry.endpointId)
      if (endpoint) session.source.serviceLabel = endpoint.name
      if (gone()) throw this.sourceFailure(session, 'network')
      // Removed, or the model is no longer among its speech models: skipped, never replaced.
      if (!endpoint || !entry.model || !endpoint.speechModels.includes(entry.model)) throw this.sourceFailure(session, 'not-set-up')
      const model = entry.model
      options = { key: endpoint.key ?? '', mimeType: 'audio/wav', diagnostic, serviceLabel: endpoint.name, model, ...(words ? { words } : {}) }
      opening = () => openSpeechServer({ ...options, baseUrl: endpoint.baseUrl, model, serviceLabel: endpoint.name, pcm: () => session.pcm })
    } else {
      const service = entry.service
      const key = await this.deps.key(service)
      if (gone()) throw this.sourceFailure(session, 'network')
      if (!key) throw this.sourceFailure(session, 'not-set-up')
      options = { key, mimeType: session.opts.mimeType ?? 'audio/webm;codecs=opus', endpoint: this.deps.endpoint, diagnostic, model: SPEECH_MODELS[service],
        ...(words && service === 'deepgram' ? { words } : {}) }
      opening = service === 'groq' ? () => openGroq(options) : replay ? () => openDeepgramPrerecorded(options) : () => openDeepgram(options)
    }
    const before = session.attempts.length
    try { return await opening() } catch (error) {
      if (session.attempts.length === before) {
        const { service } = session.source
        trackSpeechRequest(service, service !== 'deepgram' ? 'transcription' : replay ? 'prerecorded' : 'stream', options)
          .finish('failed', this.failure(session, error).kind)
      }
      throw error
    }
  }
  /** Opens the first usable entry from `from` on; throws the last failure when none opens. */
  private async openFrom(session: Session, from: number, replay: boolean): Promise<SpeechStream> {
    let failure: SpeechFailure | undefined
    for (let index = from; index < session.opts.chain.length; index++) {
      try { return await this.open(session, index, replay) } catch (error) {
        failure = this.failure(session, error)
        this.note(session, failure)
        if (!this.canAdvance(session, failure)) throw failure
      }
    }
    throw session.lastFailure ?? failure ?? this.sourceFailure(session, 'service')
  }
  /** Numbered in order, to the owner only, until the recording stops; the final text replaces them. */
  private sendWords(session: Session, update: SpeechWordsUpdate): void {
    if (session.wordsDone || session.released || session.cancelled || this.sessions.get(session.opts.sessionId) !== session) return
    session.wordsSeq++
    this.deps.words?.(session.owner, { sessionId: session.opts.sessionId, seq: session.wordsSeq, settled: update.settled, unsettled: update.unsettled })
  }
  private note(session: Session, failure: SpeechFailure): void {
    // A Primary that was skipped didn't fail: the failure reported is the fallbacks' own.
    if (session.index === 0 && failure.kind !== 'not-set-up') session.primaryFailure ??= failure
    if (failure.kind !== 'not-set-up' || !session.lastFailure) session.lastFailure = failure
  }
  private sourceFailure(session: Session, kind: SpeechFailure['kind']): SpeechFailure {
    return speechFailure(session.source.service, kind, session.source.serviceLabel)
  }
  private failure(session: Session, error: unknown): SpeechFailure {
    return isSpeechFailure(error) ? error : this.sourceFailure(session, 'network')
  }
  private canAdvance(session: Session, failure: SpeechFailure): boolean {
    return session.opts.mode !== 'test' && !session.cancelled && !session.released && ADVANCES.includes(failure.kind)
  }
  private withAttempts<T extends SpeechResult | SpeechFailure>(session: Session, result: T): T {
    return session.attempts.length ? { ...result, attempts: [...session.attempts] } : result
  }
  /** One failure for the whole chain: the last one, carrying the Primary's when they differ. */
  private failedResult(session: Session, failure: SpeechFailure): SpeechFailure {
    const primary = session.primaryFailure
    if (!primary || primary === failure) return this.withAttempts(session, failure)
    const { kind, service, serviceLabel, detail } = primary
    const both: SpeechFailure = { ...failure, primary: { kind, service, ...(serviceLabel ? { serviceLabel } : {}), ...(detail ? { detail } : {}) } }
    return this.withAttempts(session, { ...both, reason: speechFailureEnglish(both) })
  }
  private owned(owner: number, id: string): Session {
    const session = this.sessions.get(id)
    if (!session || session.owner !== owner) throw new Error(englishT('voice:speechSession.unavailable'))
    return session
  }
  isRecording(owner: number): boolean { return this.live !== null && this.sessions.get(this.live)?.owner === owner }
  halt(owner: number, id: string): void {
    const session = this.owned(owner, id)
    session.audioMs ??= performance.now() - session.startedAt
    session.wordsDone = true
    session.stream?.dispose(); session.stream = undefined
    if (this.live === id) this.live = null
  }
  has(owner: number, id: string): boolean { return this.sessions.get(id)?.owner === owner }
  push(owner: number, id: string, chunk: Uint8Array): void {
    const session = this.owned(owner, id)
    if (this.live !== id || session.cancelled) return
    session.chunks.push(chunk)
    session.stream?.push(chunk)
  }
  /** 16 kHz mono 16-bit PCM from the window. Kept in memory for a speech server in the chain
   *  (wrapped as WAV when sent), and passed on as it arrives to a stream that takes it. */
  pushPcm(owner: number, id: string, frame: Uint8Array): void {
    const session = this.owned(owner, id)
    if (this.live !== id || session.cancelled || !session.takesPcm) return
    session.pcm.push(frame)
    session.stream?.pushPcm?.(frame)
  }
  finalize(owner: number, id: string): Promise<SpeechResult | SpeechFailure> {
    const session = this.owned(owner, id)
    if (session.pending) return session.pending
    session.wordsDone = true
    session.audioMs ??= performance.now() - session.startedAt
    if (this.live === id) this.live = null
    const sentAt = performance.now()
    const completion = (async () => {
      try {
        let result: SpeechResult
        for (;;) {
          try {
            if (!session.stream) throw this.sourceFailure(session, 'service')
            result = await session.stream.finalize()
            break
          } catch (error) {
            const failure = this.failure(session, error)
            this.note(session, failure)
            if (!this.canAdvance(session, failure) || session.index + 1 >= session.opts.chain.length) throw failure
            session.stream?.dispose()
            session.stream = undefined
            const stream = await this.openFrom(session, session.index + 1, true)
            if (session.released || session.cancelled) { stream.dispose(); throw failure }
            session.stream = stream
            for (const chunk of session.chunks) stream.push(chunk)
          }
        }
        if (session.released || session.cancelled) throw this.sourceFailure(session, 'network')
        return this.withAttempts(session, { ...result, audioMs: session.audioMs!,
          finalizeMs: performance.now() - sentAt, transcript: result.transcript.trim() })
      } catch (error) {
        return this.failedResult(session, this.failure(session, error))
      }
    })()
    session.pending = Promise.race([completion, new Promise<SpeechFailure>(resolve => {
      session.abortFinalization = () => resolve(this.failedResult(session, this.sourceFailure(session, 'network')))
    })]).finally(() => { session.abortFinalization = undefined })
    return session.pending
  }
  async retry(owner: number, id: string): Promise<SpeechResult | SpeechFailure> {
    const session = this.owned(owner, id)
    if (session.retrying) return session.retrying
    session.retrying = this.retrySession(owner, id, session).finally(() => { session.retrying = undefined })
    return session.retrying
  }
  private async retrySession(owner: number, id: string, session: Session): Promise<SpeechResult | SpeechFailure> {
    clearTimeout(session.restoreTimer)
    if (session.cancelled && session.source.service === 'deepgram') {
      return { transcript: session.partial ?? '', service: 'deepgram', model: SPEECH_MODELS.deepgram,
        audioMs: session.audioMs ?? 0, finalizeMs: 0 }
    }
    session.stream?.dispose()
    session.stream = undefined
    session.pending = undefined
    session.cancelled = false
    session.primaryFailure = undefined
    session.lastFailure = undefined
    session.attempts = []
    try {
      // The whole chain again, from the Primary, with the recording kept.
      session.stream = await this.openFrom(session, 0, true)
      if (this.sessions.get(id) !== session) { session.stream.dispose(); return this.sourceFailure(session, 'service') }
      for (const chunk of session.chunks) session.stream.push(chunk)
      return await this.finalize(owner, id)
    } catch (error) {
      return this.failedResult(session, this.failure(session, error))
    }
  }
  async cancel(owner: number, id: string): Promise<{ partial: string }> {
    const session = this.owned(owner, id)
    session.audioMs ??= performance.now() - session.startedAt
    session.cancelled = true
    session.wordsDone = true
    session.abortFinalization?.()
    if (this.live === id) this.live = null
    const result = await session.stream?.cancel() ?? { partial: '' }
    session.partial = result.partial
    // Deepgram Restore uses only the final words already received.
    if (session.source.service === 'deepgram') { session.chunks = []; session.pcm = []; session.stream?.dispose() }
    session.restoreTimer = setTimeout(() => this.release(owner, id), 5000)
    return result
  }
  release(owner: number, id: string): void {
    if (!this.has(owner, id)) return
    const session = this.owned(owner, id)
    clearTimeout(session.restoreTimer)
    session.released = true
    session.abortFinalization?.()
    session.stream?.dispose()
    session.chunks = []
    session.pcm = []
    this.sessions.delete(id)
    if (this.live === id) this.live = null
  }
  closeOwner(owner: number): void {
    for (const [id, session] of this.sessions) if (session.owner === owner) this.release(owner, id)
  }
  dispose(): void { for (const [id, session] of this.sessions) this.release(session.owner, id) }
}

function sourceOf(entry: SpeechStart['chain'][number]): Source {
  return { service: entry.service, model: speechEntryModel(entry) }
}
