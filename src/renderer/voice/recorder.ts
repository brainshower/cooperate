// A file of its own (never inlined as a data: URL): the page's script-src allows 'self' only.
import pcmWorkletUrl from './pcmCaptureWorklet.js?url&no-inline'
import { PcmResampler, pcmBytes } from '../../shared/pcmAudio'

const streams = new Set<MediaStream>()
export const voiceMicLive = () => [...streams].some((s) => s.getTracks().some((t) => t.readyState === 'live'))
/** REQ-001 c2 asks for at least 20 levels a second; 40 ms keeps that with late timers. */
export const METER_INTERVAL_MS = 40
interface RecorderOptions {
  deviceId: string | null
  onChunk: (chunk: Uint8Array) => Promise<void>
  onLevel: (level: number) => void
  monitorOnly?: boolean
  onError?: () => void
  /** 16 kHz mono 16-bit PCM, for a speech server: captured beside the WebM only when given. */
  onPcm?: (frame: Uint8Array) => Promise<void>
}
/** How long stop waits for the audio thread's last PCM block. */
const PCM_FLUSH_MS = 300

/** Stops tracks synchronously; drains the final Opus chunk before finalize IPC. */
export class VoiceRecorder {
  private stream?: MediaStream
  private recorder?: MediaRecorder
  private context?: AudioContext
  private meter?: ReturnType<typeof setInterval>
  private stopped = false
  private chunks: Promise<void> = Promise.resolve()
  private done: Promise<void> = Promise.resolve()
  private pcm?: { node: AudioWorkletNode; flushed?: () => void }
  private pcmSends: Promise<void> = Promise.resolve()
  private pcmStarting: Promise<void> = Promise.resolve()
  async start(opts: RecorderOptions): Promise<void> {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const chosen = devices.some((d) => d.kind === 'audioinput' && d.deviceId === opts.deviceId)
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: chosen ? { deviceId: { exact: opts.deviceId! } } : true })
    } catch (error) {
      if (chosen && error instanceof DOMException && ['NotFoundError', 'OverconstrainedError'].includes(error.name)) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } else throw error
    }
    if (this.stopped) { stream.getTracks().forEach((t) => t.stop()); return }
    this.stream = stream; streams.add(stream)
    try {
      const context = this.context = new AudioContext()
      void context.resume()
      const analyser = context.createAnalyser()
      analyser.fftSize = 2048
      const source = context.createMediaStreamSource(stream)
      source.connect(analyser)
      // PCM is extra: if it can't start, the WebM recording goes on without it.
      if (opts.onPcm && !opts.monitorOnly) this.pcmStarting = this.startPcm(context, source, opts.onPcm).catch(() => {})
      const values = new Float32Array(analyser.fftSize)
      this.meter = setInterval(() => {
        analyser.getFloatTimeDomainData(values)
        const rms = Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length)
        opts.onLevel(Math.max(0, Math.min(1, rms)))
      }, METER_INTERVAL_MS)
      if (!opts.monitorOnly) {
        const recorder = this.recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
        recorder.ondataavailable = (event) => {
          if (!event.data.size) return
          this.chunks = this.chunks.then(async () => {
            await opts.onChunk(new Uint8Array(await event.data.arrayBuffer()))
          }).catch(() => opts.onError?.())
        }
        this.done = new Promise((resolve) => {
          recorder.onstop = () => { void this.chunks.then(resolve) }
        })
        recorder.onerror = () => { void this.stop(); opts.onError?.() }
        recorder.start(250)
      }
    } catch (error) { await this.stop(); throw error }
  }
  private async startPcm(context: AudioContext, source: MediaStreamAudioSourceNode, onPcm: (frame: Uint8Array) => Promise<void>): Promise<void> {
    await context.audioWorklet.addModule(pcmWorkletUrl)
    if (this.stopped) return
    const node = new AudioWorkletNode(context, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
    const resampler = new PcmResampler(context.sampleRate)
    const pcm: { node: AudioWorkletNode; flushed?: () => void } = { node }
    node.port.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data === 'flushed') { pcm.flushed?.(); return }
      if (!(event.data instanceof Float32Array)) return
      const samples = resampler.push(event.data)
      if (!samples.length) return
      const frame = pcmBytes(samples)
      // In order, like the WebM chunks; a failed send loses that frame, not the recording.
      this.pcmSends = this.pcmSends.then(() => onPcm(frame)).catch(() => {})
    }
    // Pulled through a silent output, so the audio thread keeps running it.
    const silent = context.createGain()
    silent.gain.value = 0
    source.connect(node)
    node.connect(silent).connect(context.destination)
    this.pcm = pcm
  }
  /** The last PCM block from the audio thread, then every frame sent. */
  private async flushPcm(): Promise<void> {
    await this.pcmStarting
    const pcm = this.pcm
    if (!pcm) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, PCM_FLUSH_MS)
      pcm.flushed = () => { clearTimeout(timer); resolve() }
      pcm.node.port.postMessage('flush')
    })
    pcm.node.port.onmessage = null
    this.pcm = undefined
    await this.pcmSends
  }
  stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.meter)
    if (this.recorder?.state === 'recording') this.recorder.stop()
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop())
      streams.delete(this.stream)
    }
    const context = this.context
    const pcmDone = this.flushPcm()
    // The context closes once the audio thread has given up its last PCM block.
    void pcmDone.finally(() => { if (context && context.state !== 'closed') void context.close() })
    return Promise.all([this.done, pcmDone]).then(() => {})
  }
}
