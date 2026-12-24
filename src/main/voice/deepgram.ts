import WebSocket from 'ws'
import { SPEECH_MODELS, type SpeechFailure, type SpeechResult, type SpeechStream } from '../../shared/voice'
import { isSpeechFailure, speechFailure, statusFailure, type SpeechOptions } from './speechFailure'
import { recordLiveRequest } from './liveLedger'
import { trackSpeechRequest, speechNetworkCode } from './diagnostics'

export async function openDeepgram(opts: SpeechOptions): Promise<SpeechStream> {
  const startedAt = performance.now()
  const url = new URL('/v1/listen', opts.endpoint ?? 'https://api.deepgram.com')
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:'
  url.search = new URLSearchParams({ model: SPEECH_MODELS.deepgram,
    smart_format: 'true', punctuate: 'true', interim_results: 'true' }).toString()
  // A live run counts each request here, where it is made (REQ-009 c3).
  recordLiveRequest('deepgram', 'stream')
  const request = trackSpeechRequest('deepgram', 'stream', opts)
  const ws = new WebSocket(url, { headers: { Authorization: `Token ${opts.key}` }, handshakeTimeout: 10_000 })
  let chunks: Uint8Array[] = []
  const finals: string[] = []
  let firstWordMs: number | undefined
  let failure: SpeechFailure | undefined
  let opened = false
  let dropped = false
  let cancelled = false
  let sentAt: number | undefined
  let finish: (() => void) | undefined
  let pending: Promise<SpeechResult> | undefined
  let abortFinalization: (() => void) | undefined
  const controller = new AbortController()
  let recoveryActive = false
  let recoveryRequest: ReturnType<typeof trackSpeechRequest> | undefined
  const result = (): SpeechResult => ({ transcript: finals.join(' ').trim(), service: 'deepgram',
    model: SPEECH_MODELS.deepgram, audioMs: (sentAt ?? performance.now()) - startedAt,
    firstWordMs, finalizeMs: performance.now() - (sentAt ?? performance.now()) })
  const terminate = () => { if (ws.readyState !== WebSocket.CLOSED) ws.terminate() }
  ws.on('upgrade', response => { request.details.requestId = response.headers['dg-request-id'] as string | undefined })
  ws.on('open', () => {
    opened = true
    if (cancelled) { terminate(); return }
    for (const chunk of chunks) ws.send(chunk)
    if (sentAt !== undefined) flush()
  })
  ws.on('unexpected-response', (_req, response) => {
    request.details.httpStatus = response.statusCode
    request.details.requestId = response.headers['dg-request-id'] as string | undefined
    failure = statusFailure('deepgram', response.statusCode ?? 500)
    request.finish('failed', failure.kind)
    response.resume()
    terminate()
    finish?.()
  })
  ws.on('message', (raw) => {
    try {
      const data = JSON.parse(raw.toString())
      const text = data.channel?.alternatives?.[0]?.transcript
      if (typeof text === 'string' && text.trim()) {
        firstWordMs ??= performance.now() - startedAt
        if (data.is_final) finals.push(text.trim())
        // Words as you speak: the finals so far are settled; an interim result is the tail.
        if (!cancelled) opts.words?.({ settled: finals.join(' '), unsettled: data.is_final ? '' : text.trim() })
      }
      if (data.type === 'Error') { failure = speechFailure('deepgram', 'service'); terminate(); finish?.() }
    } catch { failure = speechFailure('deepgram', 'service'); terminate(); finish?.() }
  })
  ws.on('error', (error) => {
    if (cancelled) return
    request.details.networkCode = speechNetworkCode(error)
    failure ??= speechFailure('deepgram', 'network')
    request.finish('failed', failure.kind)
    if (opened) dropped = true
    finish?.()
  })
  ws.on('close', (code) => {
    if (cancelled) return
    request.details.closeCode = code
    if (code === 1008) failure = statusFailure('deepgram', code)
    else if (code !== 1000 || sentAt === undefined) {
      dropped = opened
      failure ??= speechFailure('deepgram', 'network')
    }
    request.finish(failure ? 'failed' : 'success', failure?.kind)
    finish?.()
  })
  function flush() {
    ws.send(JSON.stringify({ type: 'Finalize' }))
    ws.send(JSON.stringify({ type: 'CloseStream' }))
  }
  async function prerecorded(): Promise<SpeechResult> {
    recoveryActive = true
    const recovery = recoveryRequest = trackSpeechRequest('deepgram', 'prerecorded', opts)
    try {
      const transcript = await deepgramPrerecorded(opts, Buffer.concat(chunks), controller, recovery, () => cancelled)
      const { firstWordMs: _firstWordMs, ...timings } = result()
      return { ...timings, transcript }
    } finally { recoveryActive = false }
  }
  return {
    push(chunk) {
      if (cancelled || sentAt !== undefined) return
      chunks.push(chunk)
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk)
    },
    finalize() {
      if (pending) return pending
      sentAt = performance.now()
      pending = new Promise<SpeechResult>((resolve, reject) => {
        let settled = false
        const deadline = setTimeout(() => {
          settled = true; recoveryRequest?.finish('failed', 'timeout'); request.finish('failed', 'timeout'); controller.abort(); terminate(); reject(speechFailure('deepgram', 'timeout'))
        }, 10_000)
        abortFinalization = () => {
          settled = true
          clearTimeout(deadline)
          reject(speechFailure('deepgram', 'network'))
        }
        finish = () => {
          if (settled) return
          settled = true
          const completion = dropped && failure?.kind === 'network'
            ? prerecorded() : failure ? Promise.reject(failure) : Promise.resolve(result())
          void completion.then(resolve, reject).finally(() => clearTimeout(deadline))
        }
        if (failure || ws.readyState === WebSocket.CLOSED) finish()
        else if (ws.readyState === WebSocket.OPEN) flush()
      })
      return pending
    },
    async cancel() { cancelled = true; request.finish('cancelled'); recoveryRequest?.finish('cancelled'); abortFinalization?.(); if (recoveryActive) controller.abort(); terminate(); return { partial: finals.join(' ').trim() } },
    dispose() { cancelled = true; request.finish('cancelled'); recoveryRequest?.finish('cancelled'); abortFinalization?.(); if (recoveryActive) controller.abort(); terminate(); chunks = [] },
  }
}

/** Deepgram's pre-recorded request: the whole recording in one POST. Used when the live stream
 *  dropped, and when Deepgram is a fallback given a finished recording. */
async function deepgramPrerecorded(opts: SpeechOptions, body: Uint8Array, controller: AbortController,
  recovery: ReturnType<typeof trackSpeechRequest>, cancelled: () => boolean): Promise<string> {
  const endpoint = new URL('/v1/listen', opts.endpoint ?? 'https://api.deepgram.com')
  endpoint.search = new URLSearchParams({ model: SPEECH_MODELS.deepgram, smart_format: 'true', punctuate: 'true' }).toString()
  try {
    // The fallback is a second request, and is counted as one.
    recordLiveRequest('deepgram', 'prerecorded')
    const response = await fetch(endpoint, { method: 'POST',
      headers: { Authorization: `Token ${opts.key}`, 'Content-Type': opts.mimeType },
      body: new Blob([new Uint8Array(body)]), signal: controller.signal })
    recovery.details.httpStatus = response.status
    recovery.details.requestId = response.headers.get('dg-request-id') ?? undefined
    if (!response.ok) { await response.arrayBuffer().catch(() => {}); throw statusFailure('deepgram', response.status) }
    const data = await response.json().catch(error => { throw error instanceof SyntaxError ? speechFailure('deepgram', 'service') : error })
    const text = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript
    if (typeof text !== 'string') throw speechFailure('deepgram', 'service')
    recovery.finish('success')
    return text.trim()
  } catch (error) {
    recovery.details.networkCode = speechNetworkCode(error)
    const failure = isSpeechFailure(error) ? error : speechFailure('deepgram', controller.signal.aborted ? 'timeout' : 'network')
    recovery.finish(cancelled() ? 'cancelled' : 'failed', cancelled() ? undefined : failure.kind)
    throw failure
  }
}

/** Deepgram given a finished recording (as a fallback, or a Retry): the chunks pushed, sent as one
 *  pre-recorded request when finalized, with 10 s to answer. */
export async function openDeepgramPrerecorded(opts: SpeechOptions): Promise<SpeechStream> {
  let chunks: Uint8Array[] = []
  const startedAt = performance.now()
  let controller: AbortController | undefined
  let cancelled = false
  let request: ReturnType<typeof trackSpeechRequest> | undefined
  return {
    push(chunk) { if (!cancelled) chunks.push(chunk) },
    async finalize() {
      if (cancelled) throw speechFailure('deepgram', 'network')
      const sentAt = performance.now()
      const aborter = controller = new AbortController()
      const tracked = request = trackSpeechRequest('deepgram', 'prerecorded', opts)
      const deadline = setTimeout(() => aborter.abort(), 10_000)
      try {
        const transcript = await deepgramPrerecorded(opts, Buffer.concat(chunks), aborter, tracked, () => cancelled)
        return { transcript, service: 'deepgram', model: SPEECH_MODELS.deepgram, audioMs: sentAt - startedAt, finalizeMs: performance.now() - sentAt }
      } finally { clearTimeout(deadline); controller = undefined }
    },
    async cancel() { cancelled = true; request?.finish('cancelled'); controller?.abort(); return { partial: '' } },
    dispose() { cancelled = true; request?.finish('cancelled'); controller?.abort(); chunks = [] },
  }
}
