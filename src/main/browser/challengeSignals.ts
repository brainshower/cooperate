import type { OnHeadersReceivedListenerDetails, Session } from 'electron'

export type BrowserChallengeHint = 'cloudflare'

const watchedSessions = new WeakSet<Session>()
const challengeUrls = new Map<number, string>()

function comparableUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    return parsed.href
  } catch {
    return url
  }
}

function headerValue(headers: Record<string, string[]> | undefined, name: string): string | undefined {
  const key = Object.keys(headers ?? {}).find(candidate => candidate.toLowerCase() === name)
  return key ? headers?.[key]?.[0] : undefined
}

export function recordBrowserChallengeResponse(details: OnHeadersReceivedListenerDetails): void {
  if (
    details.resourceType === 'mainFrame'
    && details.webContentsId !== undefined
    && headerValue(details.responseHeaders, 'cf-mitigated')?.toLowerCase() === 'challenge'
  ) challengeUrls.set(details.webContentsId, comparableUrl(details.url))
}

/** Electron allows one listener of each webRequest kind per Session. Install it
 * once where Cate already configures each browser jar. */
export function watchBrowserChallengeResponses(targetSession: Session): void {
  if (watchedSessions.has(targetSession)) return
  watchedSessions.add(targetSession)
  targetSession.webRequest.onHeadersReceived((details, callback) => {
    recordBrowserChallengeResponse(details)
    callback({})
  })
}

export function clearBrowserChallengeResponse(webContentsId: number): void {
  challengeUrls.delete(webContentsId)
}

export function browserChallengeHint(webContentsId: number, url: string): BrowserChallengeHint | undefined {
  return challengeUrls.get(webContentsId) === comparableUrl(url) ? 'cloudflare' : undefined
}
