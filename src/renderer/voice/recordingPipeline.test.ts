import { afterEach, expect, vi, test } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/types'
import { fakeMedia, FakeAudioContext, FakeMediaRecorder } from './__tests__/fakeMedia'
afterEach(() => vi.unstubAllGlobals())
test('T-U-027 T-U-033 snapshots the service and requests start sound before capture', async () => {
  const media = fakeMedia(); const order: string[] = []
  media.getUserMedia.mockImplementation(async () => { order.push('capture'); return media.stream })
  vi.stubGlobal('navigator', { mediaDevices: media })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  const starts: unknown[] = []
  vi.stubGlobal('window', { electronAPI: {
    voiceRequestMicAccess: async () => 'granted',
    voiceStart: async (opts: unknown) => { starts.push(opts); return null },
    voiceAudio: async () => {}, voiceCancel: async () => ({ partial: '' }), voiceRelease: async () => {},
    voiceFinalize: async () => ({ transcript: 'words', service: 'deepgram', model: 'nova-3', audioMs: 1, finalizeMs: 1 }),
  } })
  const { SpeechRecording } = await import('./recordingPipeline')
  const { observeVoiceSounds } = await import('./tones')
  const unsubscribe = observeVoiceSounds((sound) => order.push(sound))
  const settings = { ...DEFAULT_SETTINGS }
  const recording = new SpeechRecording(settings, 'test')
  settings.voiceSpeechChain = [{ service: 'groq' }]
  await recording.start(() => {})
  expect(starts[0]).toMatchObject({ chain: [{ service: 'deepgram' }], mode: 'test' })
  expect(order.slice(0, 2)).toStrictEqual(['start', 'capture'])
  await expect(recording.finish()).resolves.toMatchObject({ transcript: 'words' })
  expect(media.track.readyState).toBe('ended')
  unsubscribe()
})

test('T-U-015 refuses to finalize after audio delivery fails', async () => {
  const media = fakeMedia()
  vi.stubGlobal('navigator', { mediaDevices: media })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  const finalize = vi.fn(async () => ({ transcript: 'truncated success' }))
  vi.stubGlobal('window', { electronAPI: {
    voiceRequestMicAccess: async () => 'granted', voiceStart: async () => null,
    voiceAudio: async () => { throw new Error('transport failed') },
    voiceRelease: vi.fn(async () => {}), voiceFinalize: finalize,
  } })
  const { SpeechRecording } = await import('./recordingPipeline')
  const recording = new SpeechRecording({ ...DEFAULT_SETTINGS, voiceSoundsEnabled: false }, 'test')
  await recording.start(() => {})
  await expect(recording.finish()).resolves.toMatchObject({ kind: 'network' })
  expect(finalize).not.toHaveBeenCalled()
  expect(media.track.readyState).toBe('ended')
  await recording.release()
})

test('T-U-015 stops capture and reports MediaRecorder errors without submitting text', async () => {
  const media = fakeMedia()
  const instances: FakeMediaRecorder[] = []
  vi.stubGlobal('navigator', { mediaDevices: media })
  vi.stubGlobal('MediaRecorder', class extends FakeMediaRecorder { constructor() { super(); instances.push(this) } })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  const finalize = vi.fn()
  vi.stubGlobal('window', { electronAPI: {
    voiceRequestMicAccess: async () => 'granted', voiceStart: async () => null,
    voiceAudio: async () => {}, voiceRelease: async () => {}, voiceFinalize: finalize,
  } })
  const { SpeechRecording } = await import('./recordingPipeline')
  const failed = vi.fn()
  const recording = new SpeechRecording({ ...DEFAULT_SETTINGS, voiceSoundsEnabled: false }, 'test')
  await recording.start(() => {}, failed)
  instances[0].onerror!()
  expect(media.track.readyState).toBe('ended')
  expect(failed).toHaveBeenCalledWith({ kind: 'network', reason: 'Audio recording failed' })
  await expect(recording.finish()).resolves.toMatchObject({ kind: 'network' })
  expect(finalize).not.toHaveBeenCalled()
  await recording.release()
})

test.each([['NotAllowedError', 'Microphone blocked'], ['NotReadableError', "Couldn't open the microphone"]])('T-U-012 a microphone that fails with %s reads "%s"', async (name, reason) => {
  const media = fakeMedia()
  media.getUserMedia.mockRejectedValue(new DOMException('failed', name))
  vi.stubGlobal('navigator', { mediaDevices: media })
  const release = vi.fn(async () => {})
  vi.stubGlobal('window', { electronAPI: { voiceRequestMicAccess: async () => 'granted', voiceStart: async () => null, voiceRelease: release } })
  const { SpeechRecording } = await import('./recordingPipeline')
  const recording = new SpeechRecording({ ...DEFAULT_SETTINGS, voiceSoundsEnabled: false }, 'dictate')
  await expect(recording.start(() => {})).rejects.toStrictEqual({ kind: 'mic-blocked', reason })
  expect(release).toHaveBeenCalledTimes(1)
})
