// The speech services on a joined screen (Always-On Server Phase B, REQ-026 AC3;
// configuration-ownership.md: Voice, Speech services, D). Test Plan §4.7.1, T-I-23.2.25
// (the joining app's half):
// always-on-server
//
// Speech is sent from this computer and a chain entry can name this computer's own
// endpoints (Voice Models Plan §3), so a recording started from the window's settings
// (as voiceRuntime.ts starts one) uses this computer's speech chain, joined or not.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { DEFAULT_SETTINGS, type ServedSettingsView } from '../../shared/types'
import { fakeMedia, FakeAudioContext, FakeMediaRecorder } from './__tests__/fakeMedia'

const starts: Array<{ chain: { service: string }[] }> = []

beforeEach(() => {
  starts.length = 0
  vi.stubGlobal('navigator', { mediaDevices: fakeMedia() })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('window', { electronAPI: {
    voiceRequestMicAccess: async () => 'granted',
    voiceStart: async (opts: { chain: { service: string }[] }) => { starts.push(opts); return null },
    voiceAudio: async () => {}, voiceCancel: async () => ({ partial: '' }), voiceRelease: async () => {},
    servedSettingsOverride: async () => {},
  } })
})
afterEach(() => vi.unstubAllGlobals())

async function startFromWindow(): Promise<{ chain: { service: string }[] }> {
  const { SpeechRecording } = await import('./recordingPipeline')
  const { useSettingsStore } = await import('../stores/settingsStore')
  const recording = new SpeechRecording(useSettingsStore.getState(), 'dictate')
  await recording.start(() => {})
  await recording.cancel()
  return starts[starts.length - 1]
}

const view = (overrides: ServedSettingsView['overrides'] = {}): ServedSettingsView => ({
  workspaceId: 'ws-joined', serverId: 'srv-1', serverName: 'home-mac', reachable: true,
  values: { voiceSpeechChain: [{ service: 'groq' }, { service: 'deepgram' }] }, overrides,
})

test('T-I-23.2.25 joined or local, a recording uses this computer\'s speech chain, never the server\'s', async () => {
  const { useSettingsStore, setServedSettings } = await import('../stores/settingsStore')
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, voiceSpeechChain: [{ service: 'deepgram' }] })

  setServedSettings(view())
  await expect(startFromWindow()).resolves.toMatchObject({ chain: [{ service: 'deepgram' }] })

  setServedSettings(view({ voiceSpeechChain: [{ service: 'groq' }] }))
  await expect(startFromWindow()).resolves.toMatchObject({ chain: [{ service: 'deepgram' }] })

  setServedSettings(null)
  await expect(startFromWindow()).resolves.toMatchObject({ chain: [{ service: 'deepgram' }] })
})
