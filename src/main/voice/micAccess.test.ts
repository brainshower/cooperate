import { afterEach, expect, vi, test } from 'vitest'
const media = vi.hoisted(() => ({ getMediaAccessStatus: vi.fn(), askForMediaAccess: vi.fn() }))
vi.mock('electron', () => ({ systemPreferences: media }))
afterEach(() => vi.clearAllMocks())
test('T-U-003 asks only for undetermined macOS microphone permission', async () => {
  const { requestMicAccess } = await import('./micAccess')
  media.getMediaAccessStatus.mockReturnValue('not-determined')
  media.askForMediaAccess.mockResolvedValue(true)
  await expect(requestMicAccess('darwin')).resolves.toBe('granted')
  expect(media.askForMediaAccess).toHaveBeenCalledWith('microphone')
  media.askForMediaAccess.mockClear()
  for (const status of ['denied', 'restricted']) {
    media.getMediaAccessStatus.mockReturnValue(status)
    await expect(requestMicAccess('darwin')).resolves.toBe(status)
  }
  expect(media.askForMediaAccess).not.toHaveBeenCalled()
  await expect(requestMicAccess('linux')).resolves.toBe('granted')
})
test.each(['denied', 'restricted'])('T-U-003 a %s microphone is reported as blocked and no capture is attempted', async (permission) => {
  const getUserMedia = vi.fn(); const voiceStart = vi.fn()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices: async () => [] } })
  vi.stubGlobal('window', { electronAPI: { voiceRequestMicAccess: async () => permission, voiceStart, voiceRelease: vi.fn() } })
  try {
    const { SpeechRecording } = await import('../../renderer/voice/recordingPipeline')
    const { DEFAULT_SETTINGS } = await import('../../shared/types')
    const recording = new SpeechRecording({ ...DEFAULT_SETTINGS, voiceSoundsEnabled: false }, 'dictate')
    await expect(recording.start(() => {})).rejects.toStrictEqual({ kind: 'mic-blocked', reason: 'Microphone blocked' })
    expect(getUserMedia).not.toHaveBeenCalled(); expect(voiceStart).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})

test('T-U-069 "Mic settings" opens macOS Privacy → Microphone; elsewhere there is no such page', async () => {
  vi.resetModules()
  const openExternal = vi.fn(async () => {})
  vi.doMock('electron', () => ({ systemPreferences: media, shell: { openExternal } }))
  const { MAC_MIC_SETTINGS, openMicSettings } = await import('./micAccess')
  await expect(openMicSettings('darwin')).resolves.toBe(true)
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(MAC_MIC_SETTINGS)
  expect(MAC_MIC_SETTINGS).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')
  await expect(openMicSettings('linux')).resolves.toBe(false)
  await expect(openMicSettings('win32')).resolves.toBe(false)
  expect(openExternal).toHaveBeenCalledTimes(1)
  openExternal.mockRejectedValueOnce(new Error('no handler'))
  await expect(openMicSettings('darwin')).resolves.toBe(false)
  vi.doUnmock('electron')
})

// T-I-23.3.09 (the opener) — "Open Local Network Settings" opens macOS's Privacy
// & Security › Local Network pane; elsewhere nothing is opened; under test the
// machine's settings are never opened, the call is only counted (Always-On
// Server Fixes REQ-008 AC4, AC6). Test Plan §4.3.2.
test('T-I-23.3.09 "Open Local Network Settings" opens macOS\'s Local Network pane; elsewhere, and under test, nothing opens', async () => {
  vi.resetModules()
  const openExternal = vi.fn(async () => {})
  vi.doMock('electron', () => ({ systemPreferences: media, shell: { openExternal } }))
  const { MAC_LOCAL_NETWORK_SETTINGS, openLocalNetworkSettings } = await import('./micAccess')
  expect(MAC_LOCAL_NETWORK_SETTINGS).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork')
  await expect(openLocalNetworkSettings('darwin', {})).resolves.toBe(true)
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(MAC_LOCAL_NETWORK_SETTINGS)
  openExternal.mockClear()
  await expect(openLocalNetworkSettings('linux', {})).resolves.toBe(false)
  await expect(openLocalNetworkSettings('win32', {})).resolves.toBe(false)
  const bridge = globalThis as typeof globalThis & { __cateE2E?: Record<string, unknown> }
  delete bridge.__cateE2E
  await expect(openLocalNetworkSettings('darwin', { CATE_E2E: '1' })).resolves.toBe(true)
  expect((bridge.__cateE2E as Record<string, unknown> | undefined)?.localNetworkSettingsOpened).toBe(1)
  await expect(openLocalNetworkSettings('linux', { CATE_E2E_CONNECT_PLATFORM: 'darwin' })).resolves.toBe(false)
  await expect(openLocalNetworkSettings('linux', { CATE_E2E: '1', CATE_E2E_CONNECT_PLATFORM: 'darwin' })).resolves.toBe(true)
  expect((bridge.__cateE2E as Record<string, unknown> | undefined)?.localNetworkSettingsOpened).toBe(2)
  expect(openExternal).not.toHaveBeenCalled()
  delete bridge.__cateE2E
})
