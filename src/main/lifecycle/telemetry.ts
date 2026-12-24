import { BrowserWindow, ipcMain } from 'electron'
import log from '../logger'
import { setSettingsFromMain } from '../store'
import { trackAppStart, checkAndReportUpdate } from '../analytics'
import { TELEMETRY_ACKNOWLEDGE_NOTICE } from '../../shared/ipc-channels'
import { TELEMETRY_NOTICE_VERSION } from '../../shared/types'
import { RELEASE_SERVICES_ENABLED } from '../../shared/localBuild'

// Fire the first-run/version-change analytics + app_start. Telemetry is always
// on in packaged builds; the sends themselves are gated inside analytics.ts
// (dev/E2E builds never send), so there is nothing to defer here anymore.
export function fireStartupTelemetry(mainWin: BrowserWindow): void {
  // A local build reports nothing and asks for no post-update rating: each
  // rebuild is the user's own change, not a release (see shared/localBuild.ts).
  if (!RELEASE_SERVICES_ENABLED) return
  checkAndReportUpdate(mainWin).catch((err) => log.warn('Update detection failed:', err))
  trackAppStart()
}

// The renderer's telemetry notice (WelcomeDialog) was dismissed — record which
// notice version the user has seen so it isn't shown again until the constant
// is bumped. Purely informational; telemetry does not depend on it.
export function registerTelemetryNoticeHandler(): void {
  ipcMain.handle(TELEMETRY_ACKNOWLEDGE_NOTICE, async () => {
    await setSettingsFromMain({ telemetryNoticeAcknowledgedVersion: TELEMETRY_NOTICE_VERSION })
  })
}
