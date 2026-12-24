import type { AuthProviderStatus, ConnectionMethod } from './types'
/** Connection identity includes its method: OpenAI's two methods may coexist. */
export function connectionStatus(statuses: readonly AuthProviderStatus[], id: string, method: ConnectionMethod): AuthProviderStatus | undefined {
  return statuses.find(status => status.id === id && status.method === method)
}
export function activeAnthropicConnection(statuses: readonly AuthProviderStatus[]): AuthProviderStatus | undefined {
  return (['oauth', 'api_key', 'env'] as const).map(method => connectionStatus(statuses, 'anthropic', method)).find(status => status?.connected)
}
