import { agentErrorCode } from './agentErrorMessage'

/** Where an agent failure in a remote workspace happened: the server the
 *  agent runs on (its label, as the person entered it) and, for a model
 *  server it couldn't reach, that model server's address when it is known. */
export interface FailurePlace {
  server: string
  address?: string
  /** The server's own classification of its failed request: macOS there clearly
   *  blocked it from its home network (Always-On Server Fixes REQ-007 AC5,
   *  provisional). Made on the server, which alone knows its error and timing;
   *  absent for every other failure and from an older server. */
  networkBlock?: import('./types').NetworkBlock
}

/** A model server's base address as a person reads it: the origin plus any
 *  path, without a trailing `/v1` (the OpenAI-compatible API root). */
export function modelServerAddress(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  try {
    const url = new URL(trimmed)
    const pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '')
    return `${url.origin}${pathname}`
  } catch {
    return trimmed.replace(/\/+$/, '').replace(/\/v1$/i, '')
  }
}

/** Whether an address names this computer itself (`localhost`, `127.x`, `::1`),
 *  which on the server means the server. */
export function isLoopbackAddress(address: string): boolean {
  let host: string
  try { host = new URL(address).hostname }
  catch { return false }
  host = host.replace(/^\[|\]$/g, '').toLowerCase()
  return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host)
}

/** The place to name for an agent failure in a remote workspace: the server
 *  always; the model server's address when the failure is an unreachable model
 *  server whose address is known (a custom endpoint). Built-in providers have
 *  no address here, so the chat names the provider instead. */
export function unreachablePlace(
  errorMessage: string,
  context: { server: string; provider?: string; modelServers: ReadonlyArray<{ id: string; baseUrl: string }> },
): FailurePlace | undefined {
  if (agentErrorCode(errorMessage) !== 'providerUnreachable') return undefined
  const baseUrl = context.modelServers.find(server => server.id === context.provider)?.baseUrl
  return { server: context.server, ...(baseUrl ? { address: modelServerAddress(baseUrl) } : {}) }
}
