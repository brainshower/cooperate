import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { fakeMedia, FakeMediaRecorder, FakeAudioContext } from './__tests__/fakeMedia'
let media: ReturnType<typeof fakeMedia>
beforeEach(() => {
  vi.useFakeTimers(); media = fakeMedia()
  vi.stubGlobal('navigator', { mediaDevices: media })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  vi.stubGlobal('AudioContext', FakeAudioContext)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
test('T-U-001 uses the chosen device and falls back when it is absent', async () => {
  const { VoiceRecorder } = await import('./recorder')
  for (const deviceId of ['chosen', 'unplugged']) {
    const recorder = new VoiceRecorder()
    await recorder.start({ deviceId, onChunk: async () => {}, onLevel: () => {} })
    expect(media.getUserMedia).toHaveBeenLastCalledWith({ audio: deviceId === 'chosen' ? { deviceId: { exact: 'chosen' } } : true })
    await recorder.stop()
  }
})
test('T-U-002 T-U-005 T-U-015 meters above twenty Hz, emits ordered chunks and stops tracks immediately', async () => {
  const { VoiceRecorder, voiceMicLive } = await import('./recorder')
  const recorder = new VoiceRecorder()
  const levels: number[] = []; const chunks: Uint8Array[] = []
  await recorder.start({ deviceId: null, onChunk: async (c) => { chunks.push(c) }, onLevel: (l) => levels.push(l) })
  await vi.advanceTimersByTimeAsync(1000)
  // REQ-001 c2 is a floor: a nominal 25 Hz still clears 20 when timers fire late.
  expect(levels).toHaveLength(25)
  expect(levels[0]).toBe(0.5)
  expect(levels.every((n) => n >= 0 && n <= 1)).toBe(true)
  expect(chunks).toHaveLength(4)
  const stopped = recorder.stop()
  expect(media.track.readyState).toBe('ended')
  await stopped
  expect(new TextDecoder().decode(chunks.at(-1))).toBe('last')
  expect(voiceMicLive()).toBe(false)
})
test('late microphone permission completion after stop cannot leave a track live', async () => {
  const { VoiceRecorder } = await import('./recorder')
  let grant!: (s: ReturnType<typeof fakeMedia>['stream']) => void
  media.getUserMedia.mockReturnValueOnce(new Promise((r) => { grant = r }))
  const recorder = new VoiceRecorder()
  const starting = recorder.start({ deviceId: null, onChunk: async () => {}, onLevel: () => {} })
  await Promise.resolve(); await Promise.resolve()
  await recorder.stop(); grant(media.stream)
  await starting
  expect(media.track.readyState).toBe('ended')
})
test('T-U-005 records a full start-to-stop cycle at a 250 ms timeslice and touches no storage API', async () => {
  const touched: string[] = []
  const trap = (api: string) => new Proxy({}, { get: (_t, key) => { touched.push(`${api}.${String(key)}`); return vi.fn() } })
  for (const api of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) vi.stubGlobal(api, trap(api))
  vi.stubGlobal('window', { electronAPI: trap('electronAPI') })
  const timeslice = vi.spyOn(FakeMediaRecorder.prototype, 'start')
  const { VoiceRecorder } = await import('./recorder')
  const recorder = new VoiceRecorder()
  const chunks: Uint8Array[] = []
  await recorder.start({ deviceId: null, onChunk: async (c) => { chunks.push(c) }, onLevel: () => {} })
  await vi.advanceTimersByTimeAsync(1000)
  await recorder.stop()
  expect(timeslice).toHaveBeenCalledWith(250)
  expect(chunks).toHaveLength(5)
  expect(touched).toStrictEqual([])
})

/** An audio thread stand-in: the worklet node's port, driven by the test. */
function fakeWorklet() {
  const nodes: { port: { onmessage: ((event: { data: unknown }) => void) | null; postMessage: (data: unknown) => void }; sent: unknown[] }[] = []
  class FakeWorkletNode {
    sent: unknown[] = []
    port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: (data: unknown) => {
      this.sent.push(data)
      // The audio thread answers a flush with what it still holds, then 'flushed'.
      if (data === 'flush') queueMicrotask(() => { this.port.onmessage?.({ data: new Float32Array(3).fill(0.5) }); this.port.onmessage?.({ data: 'flushed' }) })
    } }
    constructor() { nodes.push(this) }
    connect() { return { connect: vi.fn() } }
  }
  class WorkletContext extends FakeAudioContext {
    sampleRate = 48_000
    audioWorklet = { addModule: vi.fn(async () => {}) }
  }
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode)
  vi.stubGlobal('AudioContext', WorkletContext)
  return nodes
}

test('T-U-007 with a speech server in the chain, PCM is resampled to 16 kHz beside the WebM, and stop waits for the last block', async () => {
  const nodes = fakeWorklet()
  const { VoiceRecorder } = await import('./recorder')
  const recorder = new VoiceRecorder()
  const frames: Uint8Array[] = []; const chunks: Uint8Array[] = []
  await recorder.start({ deviceId: null, onChunk: async (c) => { chunks.push(c) }, onLevel: () => {}, onPcm: async (f) => { frames.push(f) } })
  await vi.advanceTimersByTimeAsync(0)
  expect(nodes).toHaveLength(1)
  nodes[0].port.onmessage?.({ data: new Float32Array(4800).fill(0.25) })
  await vi.advanceTimersByTimeAsync(300)
  expect(frames.map(frame => frame.length)).toStrictEqual([1600 * 2])
  expect(new DataView(frames[0].buffer).getInt16(0, true)).toBe(Math.round(0.25 * 0x7fff))
  await recorder.stop()
  // The flushed tail (three 48 kHz samples: one 16 kHz sample) arrived before stop settled.
  expect(nodes[0].sent).toContain('flush')
  expect(frames.map(frame => frame.length)).toStrictEqual([3200, 2])
  expect(chunks.length).toBeGreaterThan(0)
})

test('T-U-007 PCM that cannot start leaves the WebM recording running; no PCM without a speech server', async () => {
  const nodes = fakeWorklet()
  vi.stubGlobal('AudioContext', class extends FakeAudioContext { sampleRate = 48_000; audioWorklet = { addModule: vi.fn(async () => { throw new Error('no worklet') }) } })
  const { VoiceRecorder } = await import('./recorder')
  const failing = new VoiceRecorder()
  const chunks: Uint8Array[] = []; const onPcm = vi.fn(async () => {})
  await failing.start({ deviceId: null, onChunk: async (c) => { chunks.push(c) }, onLevel: () => {}, onPcm })
  await vi.advanceTimersByTimeAsync(600)
  await failing.stop()
  expect(chunks.length).toBeGreaterThan(1)
  expect(onPcm).not.toHaveBeenCalled()
  fakeWorklet()
  const plain = new VoiceRecorder()
  await plain.start({ deviceId: null, onChunk: async () => {}, onLevel: () => {} })
  await plain.stop()
  expect(nodes).toHaveLength(0)
})
