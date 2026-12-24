// =============================================================================
// One copy per profile (Always-On Server REQ-002 AC2, AC3; Spec §7.7).
//
// Electron's single-instance lock is keyed on the userData folder, so it is taken
// only once that folder is final (index.ts, after the dev, first-start and e2e
// overrides): a test copy or an app-driver copy has its own folder and never
// collides with the app Matt is running. A second launch on the same profile
// hands its request to the first (`second-instance`) and exits; the first opens
// its window with everything in it.
// =============================================================================

import log from '../logger'

interface LockApp {
  requestSingleInstanceLock(): boolean
}

interface SecondInstanceApp {
  on(event: 'second-instance', listener: (event: unknown, argv: string[]) => void): unknown
  isReady(): boolean
  whenReady(): Promise<unknown>
}

/** Take the lock. False means another copy holds it: it has been told about this
 *  launch, and this process must exit without touching the profile. */
export function holdSingleInstanceLock(app: LockApp): boolean {
  const held = app.requestSingleInstanceLock()
  if (!held) log.info('[single-instance] another copy runs on this profile; handing over and exiting')
  return held
}

/** In the copy that holds the lock: every later launch opens (or brings forward)
 *  this copy's main window. Before the app is ready the window waits for it. */
export function registerSecondInstance(
  app: SecondInstanceApp,
  openWindow: (reason: string) => void,
  windowless: (argv: readonly string[]) => boolean = () => false,
): void {
  app.on('second-instance', (_event, argv) => {
    // A start from a joining app that found this copy already running (it raced
    // our start): it serves already, so no window opens at home (REQ-002 AC1).
    if (windowless(argv ?? [])) {
      log.info('[single-instance] a start for joining screens: already running, no window')
      return
    }
    log.info('[single-instance] second launch: opening this copy\'s window')
    if (app.isReady()) openWindow('second-instance')
    else void app.whenReady().then(() => openWindow('second-instance'))
  })
}
