import http from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'
export interface SpeechScript {
  transcript?: string
  finals?: string[]
  finalOnAudio?: string[]
  interim?: string
  deepgramStatus?: number
  groqStatus?: number
  deepgramRecoveryStatus?: number
  handshakeDrop?: boolean
  status?: number
  closeCode?: number
  drop?: boolean
  timeout?: boolean
  networkError?: boolean
  /** Drop only the connections to the OpenAI-format transcription path. */
  transcriptionNetworkError?: boolean
  firstWordDelay?: number
  /** Hold the final transcript back this long after Finalize. */
  finalizeDelay?: number
}
export async function startVoiceFake(script: SpeechScript = {}) {
  const requests: { path: string; body: Buffer; headers: http.IncomingHttpHeaders }[] = []
  const messages: (string | Buffer)[] = []
  let closes = 0
  const sockets = new Set<WebSocket>()
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      requests.push({ path: req.url!, body: Buffer.concat(chunks), headers: req.headers })
      if (script.networkError || (script.transcriptionNetworkError && req.url?.includes('/audio/transcriptions'))) { res.destroy(); return }
      if (script.timeout) return
      const status = req.url?.startsWith('/v1/listen') ? script.deepgramRecoveryStatus ?? script.deepgramStatus ?? script.status : script.groqStatus ?? script.status
      res.writeHead(status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(req.url?.startsWith('/v1/listen')
        ? { results: { channels: [{ alternatives: [{ transcript: script.transcript ?? 'testing three voice' }] }] } }
        : { text: script.transcript ?? 'testing three voice' }))
    })
  })
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (script.handshakeDrop) { socket.destroy(); return }
    const status = script.deepgramStatus ?? script.status
    if (status) { socket.end(`HTTP/1.1 ${status} Error\r\nConnection: close\r\n\r\n`); return }
    requests.push({ path: req.url!, body: Buffer.alloc(0), headers: req.headers })
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws))
  })
  wss.on('connection', (ws) => {
    sockets.add(ws)
    let sentFinals = false
    let held = 0
    ws.on('error', () => {})
    ws.on('close', () => { closes++; sockets.delete(ws) })
    ws.on('message', (data, binary) => {
      messages.push(binary ? Buffer.from(data as Buffer) : data.toString())
      if (script.timeout) return
      if (script.closeCode) { ws.close(script.closeCode); return }
      if (binary) {
        if (script.drop) { ws.terminate(); return }
        if (!sentFinals) {
          sentFinals = true
          for (const transcript of script.finalOnAudio ?? []) ws.send(JSON.stringify({ type:'Results', is_final:true,
            channel:{ alternatives:[{ transcript }] } }))
        }
        setTimeout(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'Results', is_final: false,
            channel: { alternatives: [{ transcript: script.interim ?? 'interim words' }] } }))
        }, script.firstWordDelay ?? 0)
      } else if (JSON.parse(data.toString()).type === 'Finalize') {
        const finals = script.finals ?? [script.transcript ?? 'testing three voice']
        held = script.finalizeDelay ?? 0
        const answer = () => {
          if (ws.readyState !== WebSocket.OPEN) return
          for (const transcript of finals) {
            ws.send(JSON.stringify({ type: 'Results', is_final: true,
              channel: { alternatives: [{ transcript }] } }))
          }
          if (held) ws.close(1000)
        }
        if (held) setTimeout(answer, held)
        else answer()
      } else if (JSON.parse(data.toString()).type === 'CloseStream') {
        // A held-back answer closes the stream itself, after it is sent.
        if (!held) ws.close(1000)
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  return { endpoint: `http://127.0.0.1:${address.port}`, requests, messages, script,
    get closes() { return closes },
    close: async () => {
      for (const socket of sockets) socket.terminate()
      wss.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** What an uploaded recording is, from marker bytes anywhere in the body: RIFF/WAVE, or WebM (EBML). */
export function uploadFormat(body: Buffer): 'wav' | 'webm' | 'other' {
  if (body.includes(Buffer.from('RIFF')) && body.includes(Buffer.from('WAVE'))) return 'wav'
  return body.includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) ? 'webm' : 'other'
}

export interface SpeechServerScript {
  /** `GET /v1/models`: each model, with `model_type` when the server types it. */
  models?: { id: string; model_type?: string }[]
  /** The key the server wants; unset, it takes requests with no key. */
  key?: string
  /** What a transcription of a whole recording answers. */
  transcript?: string
  /** The whole recording's HTTP status (200 by default). */
  status?: number
  /** Words as you speak: what each phrase (an upload named `phrase.wav`) answers, in the order the
   *  phrases arrive (the last one repeats); `phrase 1`, `phrase 2`… by default. */
  phrases?: string[]
  /** Each phrase's HTTP status (200 by default). */
  phraseStatus?: number
  /** How long the nth phrase (from 0) waits before it answers. */
  phraseDelayMs?: (index: number) => number
  /** The models it transcribes; a request naming any other gets `unknownModelStatus` with an
   *  error naming the model. Unset: it transcribes with any name. */
  transcribes?: string[]
  /** The answer to an unknown model: 404 (default) or 400. */
  unknownModelStatus?: 400 | 404
}

/** The sample rate and channel count in a WAV upload's `fmt ` chunk. */
function wavFormat(body: Buffer): { sampleRate: number; channels: number } | undefined {
  const fmt = body.indexOf(Buffer.from('fmt '), body.indexOf(Buffer.from('RIFF')))
  return fmt < 0 ? undefined : { channels: body.readUInt16LE(fmt + 10), sampleRate: body.readUInt32LE(fmt + 12) }
}
/** A user's own OpenAI-format model server (a neutral stand-in, no product's behavior): it
 *  lists its models and transcribes, and records each request with its upload's format. */
export async function startSpeechServerFake(script: SpeechServerScript = {}) {
  const requests: { method: string; path: string; authorization?: string; format?: ReturnType<typeof uploadFormat>; filename?: string; model?: string
    sampleRate?: number; channels?: number }[] = []
  let phrasesAnswered = 0
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const transcription = req.method === 'POST' && req.url === '/v1/audio/transcriptions'
      const text = body.toString('latin1')
      const model = transcription ? /name="model"\r\n\r\n([^\r]*)/.exec(text)?.[1] : undefined
      requests.push({ method: req.method!, path: req.url!, authorization: req.headers.authorization,
        ...(transcription ? { format: uploadFormat(body), filename: /filename="([^"]+)"/.exec(text)?.[1], model,
          ...(uploadFormat(body) === 'wav' ? wavFormat(body) : {}) } : {}) })
      const answer = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
      if (script.key && req.headers.authorization !== `Bearer ${script.key}`) return answer(401, { error: { message: 'invalid key' } })
      if (req.method === 'GET' && req.url === '/v1/models') return answer(200, { object: 'list', data: (script.models ?? []).map(model => ({ object: 'model', ...model })) })
      if (transcription && script.transcribes && !script.transcribes.includes(model ?? ''))
        return answer(script.unknownModelStatus ?? 404, { error: { message: `The model '${model}' does not exist` } })
      if (transcription && requests.at(-1)?.filename === 'phrase.wav') {
        const index = phrasesAnswered++
        const status = script.phraseStatus ?? 200
        const text = script.phrases?.[Math.min(index, script.phrases.length - 1)] ?? `phrase ${index + 1}`
        setTimeout(() => answer(status, status >= 400 ? { error: { message: 'failed' } } : { text }), script.phraseDelayMs?.(index) ?? 0)
        return
      }
      if (transcription) return answer(script.status ?? 200, script.status && script.status >= 400 ? { error: { message: 'failed' } } : { text: script.transcript ?? 'words from the speech box' })
      answer(404, { error: { message: 'not found' } })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  let closed = false
  return { address: `http://127.0.0.1:${address.port}/v1`, requests, script,
    /** Stop answering: the address can no longer be reached. */
    close: async () => {
      if (closed) return
      closed = true
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
