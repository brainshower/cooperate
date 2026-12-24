import type { KeyCheckResult, ConnectionMethod } from '../shared/types'
export type ConnectionHealth = 'ok' | 'needsAttention' | 'unreachable'
export function healthFromCheck(result:KeyCheckResult):ConnectionHealth {
  return result.result==='saved'?'ok':result.result==='rejected'?'needsAttention':'unreachable'
}
const health = new Map<string, ConnectionHealth>()
const listeners = new Set<() => void>()
export const healthKey = (id: string, method: ConnectionMethod = 'api_key') => `${id}:${method}`
export function keyHealth(id: string, method: ConnectionMethod = 'api_key'): ConnectionHealth { return health.get(healthKey(id,method)) ?? 'ok' }
export function allKeyHealth(): Record<string, ConnectionHealth> { return Object.fromEntries(health) }
export function setKeyHealth(id: string, value: ConnectionHealth, method: ConnectionMethod = 'api_key'): void {
  const key = healthKey(id,method)
  if ((health.get(key) ?? 'ok') === value) return
  if (value === 'ok') health.delete(key); else health.set(key,value)
  for (const listener of listeners) listener()
}
export function observeKeyRequest(id: string, status: number, method: ConnectionMethod = 'api_key'): void {
  if (status === 401 || status === 403) setKeyHealth(id,'needsAttention',method)
  else if (status >= 200 && status < 300) setKeyHealth(id,'ok',method)
  else if (status === 0 || status >= 500) setKeyHealth(id,'unreachable',method)
}
export function subscribeKeyHealth(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } }
