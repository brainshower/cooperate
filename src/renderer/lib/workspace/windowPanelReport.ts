// Keep the flush hook independent of windowPanelSync, which imports the terminal registry.
let sendCurrentReport: (() => Promise<void>) | undefined

export function setWindowPanelReporter(report: (() => Promise<void>) | undefined): void {
  sendCurrentReport = report
}

/** Resolve when main has applied this window's current panel report. */
export async function flushWindowPanelReport(): Promise<void> {
  while (restoring) await restored
  await sendCurrentReport?.()
}

let restoring = 0
let release = (): void => {}
let restored = Promise.resolve()

/** Send no report while `restore` refills this window's stores, then send the
 *  restored one. A half-restored report tells main the missing panels closed. */
export async function holdWindowPanelReport<T>(restore: () => Promise<T>): Promise<T> {
  if (!restoring++) restored = new Promise(resolve => { release = resolve })
  try {
    return await restore()
  } finally {
    if (!--restoring) {
      release()
      void sendCurrentReport?.().catch(() => { /* best-effort, as every report */ })
    }
  }
}

export function windowPanelReportHeld(): boolean {
  return restoring > 0
}
