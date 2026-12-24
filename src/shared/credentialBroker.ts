/** Private frames multiplexed over the owned agent channel, never tool events. */
export const CREDENTIAL_BROKER_VERSION = 1
export type CredentialBrokerRequest =
  | { operation: 'list' }
  | { operation: 'read'; providerId: string }

/** OAuth metadata is preserved for Pi's provider-specific subscription handling.
 * refresh is an inert marker; the actual refresh token never leaves main. */
export type BrokerCredential =
  | { type: 'api_key'; key?: string; env?: Record<string, string> }
  | { type: 'oauth'; access: string; refresh: string; expires: number; [key: string]: unknown }

export function isCredentialBrokerRequest(value: unknown): value is CredentialBrokerRequest {
  if (!value || typeof value !== 'object') return false
  const request = value as Record<string, unknown>
  return request.operation === 'list' || (request.operation === 'read' && typeof request.providerId === 'string' && request.providerId.length > 0 && request.providerId.length <= 200)
}
