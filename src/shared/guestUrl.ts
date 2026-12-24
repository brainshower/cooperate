/** Citations authored in a board/map may only open web URLs. Browser address
 * bars also support local documents and isolated data fixtures. */
export function isAllowedGuestUrl(url: string, options: { citation?: boolean } = {}): boolean {
  if (!options.citation && url === 'about:blank') return true
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
      || (!options.citation && (protocol === 'file:' || protocol === 'data:'))
  } catch {
    return false
  }
}
