import { vi } from 'vitest'
export class FakeAudioContext {
  currentTime = 0
  destination = {}
  state = 'suspended'
  close = vi.fn(async () => { this.state = 'closed' })
  resume = vi.fn(async () => { this.state = 'running' })
  notes: { type: string; frequency: number; start: number; end: number }[] = []
  createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
  createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData: (data: Float32Array) => data.fill(this.state === 'running' ? 0.5 : 0) } }
  createGain() { return { connect: vi.fn(), gain: { value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } } }
  createOscillator() {
    const note = { type: 'sine', frequency: 0, start: 0, end: 0 }
    this.notes.push(note)
    return { get type() { return note.type }, set type(value: string) { note.type = value },
      frequency: { setValueAtTime: (n: number) => { note.frequency = n }, value: 0 },
      connect: vi.fn(), start: (t: number) => { note.start = t }, stop: (t: number) => { note.end = t },
    }
  }
}
export class FakeMediaRecorder {
  state = 'inactive'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  private timer?: ReturnType<typeof setInterval>
  static isTypeSupported() { return true }
  start(ms: number) {
    this.state = 'recording'
    this.timer = setInterval(() => this.ondataavailable?.({ data: new Blob(['chunk']) }), ms)
  }
  stop() {
    this.state = 'inactive'; clearInterval(this.timer)
    this.ondataavailable?.({ data: new Blob(['last']) })
    this.onstop?.()
  }
}
export function fakeMedia() {
  const track = { stop: vi.fn(), readyState: 'live' }
  track.stop.mockImplementation(() => { track.readyState = 'ended' })
  const stream = { getTracks: () => [track] }
  const getUserMedia = vi.fn(async () => stream)
  const enumerateDevices = vi.fn(async () => [{ kind: 'audioinput', deviceId: 'chosen', label: 'Test microphone' }])
  return { track, stream, getUserMedia, enumerateDevices }
}
