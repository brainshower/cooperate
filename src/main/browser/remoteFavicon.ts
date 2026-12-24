// =============================================================================
// A remote workspace's page icon, fetched through that workspace's browser
// store (phase 23 INV-03, REQ-015). The app window draws a tab's icon with its
// own <img>; handed a page's icon URL, it would fetch the icon from this
// computer directly. So for a panel in a remote workspace main fetches the icon
// with the panel's own session (whose proxy is the route through the server)
// and hands the window a data URL, or no icon at all. Never a direct fetch.
// =============================================================================

/** The session fetch of the panel's store (`session.fetch`). */
export type StoreFetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean
  headers: { get(name: string): string | null }
  arrayBuffer(): Promise<ArrayBuffer>
}>

/** Icons larger than this are not shown (the data URL is stored with the tab). */
export const REMOTE_FAVICON_MAX_BYTES = 64 * 1024
const FETCH_TIMEOUT_MS = 10_000

/**
 * The page icon `url` as a data URL fetched through `fetchThroughStore`, or
 * null when it can't be shown: not http(s), a failed or non-image answer, or
 * too large. A `data:` icon needs no fetch and is passed on as is.
 */
export async function remoteFaviconDataUrl(fetchThroughStore: StoreFetch, url: string | undefined): Promise<string | null> {
  if (!url) return null
  if (url.startsWith('data:image/')) return url.length <= REMOTE_FAVICON_MAX_BYTES * 2 ? url : null
  let protocol: string
  try { protocol = new URL(url).protocol } catch { return null }
  if (protocol !== 'http:' && protocol !== 'https:') return null
  try {
    const response = await fetchThroughStore(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!response.ok) return null
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!type.startsWith('image/')) return null
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length === 0 || bytes.length > REMOTE_FAVICON_MAX_BYTES) return null
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}
