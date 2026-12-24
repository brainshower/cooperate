/** The API base of an OpenAI-format server from the address a person typed: with or without
 *  `/v1`, with or without a trailing slash. A bare host gets `/v1`; a path is kept as typed
 *  (some servers put the API under their own path). Null when it isn't an http(s) address
 *  or carries a user name or password. */
export function openAIApiBase(address: string): string | null {
  let url: URL
  try { url = new URL(address.trim()) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${path || '/v1'}`
}

/** Whether two typed addresses name the same API base. */
export function sameOpenAIAddress(a: string, b: string): boolean {
  const base = openAIApiBase(a)
  return base !== null && base === openAIApiBase(b)
}
