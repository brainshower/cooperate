import { shell, systemPreferences } from 'electron'
import { connectPlatform } from '../serve/networkBlock'

export type MicAccess = 'granted' | 'denied' | 'not-determined' | 'restricted'

export function micAccess(platform = process.platform): MicAccess {
  if (platform !== 'darwin') return 'granted'
  const status = systemPreferences.getMediaAccessStatus('microphone')
  return status === 'unknown' ? 'not-determined' : status
}

export async function requestMicAccess(platform = process.platform): Promise<MicAccess> {
  const status = micAccess(platform)
  if (status !== 'not-determined') return status
  return await systemPreferences.askForMediaAccess('microphone') ? 'granted' : 'denied'
}

export const MAC_MIC_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'

/** "Mic settings": macOS Privacy → Microphone. Elsewhere the operating system
 *  has no such page to open; false tells the caller nothing was opened. */
export async function openMicSettings(platform = process.platform): Promise<boolean> {
  if (platform !== 'darwin') return false
  try { await shell.openExternal(MAC_MIC_SETTINGS); return true } catch { return false }
}

/** macOS's Privacy & Security › Local Network pane (Always-On Server Fixes
 *  REQ-008 AC4), beside the microphone's. */
export const MAC_LOCAL_NETWORK_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork'

/** "Open Local Network Settings": that pane on macOS; nothing elsewhere (the
 *  button is never shown there). Under test (`CATE_E2E=1`) nothing is opened on
 *  the machine: the call is only counted, for the E2E to read. False: nothing
 *  was opened. */
export async function openLocalNetworkSettings(platform = process.platform, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (env.CATE_E2E === '1') {
    if (connectPlatform(env, platform) !== 'darwin') return false
    const bridge = (globalThis as typeof globalThis & { __cateE2E?: Record<string, unknown> }).__cateE2E ??= {}
    bridge.localNetworkSettingsOpened = Number(bridge.localNetworkSettingsOpened ?? 0) + 1
    return true
  }
  if (platform !== 'darwin') return false
  try { await shell.openExternal(MAC_LOCAL_NETWORK_SETTINGS); return true } catch { return false }
}
