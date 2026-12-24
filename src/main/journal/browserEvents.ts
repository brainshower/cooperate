import type { WebContents } from 'electron'
import { browserChallengeHint } from '../browser/challengeSignals'
import { journalBrowserHost } from './browserHost'
import type { JournalInput } from './envelope'
import { browserPageEvidence } from './captureRuntime'
import type { BrowserEvidence } from './browserEvidence'

type BrowserLoad =
  | { kind: 'commit'; url: string; challenge?: boolean }
  | { kind: 'failure'; url: string; code: number; ms: number; mainFrame: boolean }

export function browserJournalEvents(context: Pick<JournalInput, 'ws' | 'panel' | 'parent'>, load: BrowserLoad): JournalInput[] {
  const host = journalBrowserHost(load.url)
  if (load.kind === 'commit') {
    const events: JournalInput[] = [{ ...context, kind: 'browser.navigate', data: { host } }]
    if (load.challenge) events.push({ ...context, kind: 'browser.bot_check', data: { host } })
    return events
  }
  // Chromium's ERR_ABORTED also covers an intentional replacement navigation.
  if (!load.mainFrame || load.code === -3) return []
  const events: JournalInput[] = [{
    ...context, kind: 'browser.load.fail', data: { host, code: 'chromium-' + Math.abs(load.code) }
  }]
  if (load.code === -7 || load.code === -118) {
    events.push({ ...context, kind: 'browser.timeout', data: { host, ms: load.ms } })
  }
  return events
}


export function trackBrowserJournal(
  contents: WebContents,
  context: () => Pick<JournalInput, 'ws' | 'panel' | 'parent'>,
  record: (event: JournalInput) => unknown,
  evidence: BrowserEvidence = browserPageEvidence,
): void {
  // The page's rolling evidence, written if the panel is flagged (REQ-070).
  evidence.track(contents, () => ({ ws: context().ws, panel: context().panel }))
  let navigationStarted = performance.now()
  contents.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) navigationStarted = performance.now()
  })
  contents.on('did-navigate', (_event, url) => {
    for (const event of browserJournalEvents(context(), {
      kind: 'commit', url, challenge: Boolean(browserChallengeHint(contents.id, url))
    })) record(event)
  })
  contents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
    for (const event of browserJournalEvents(context(), {
      kind: 'failure', url, code, ms: performance.now() - navigationStarted, mainFrame
    })) record(event)
  })
}
