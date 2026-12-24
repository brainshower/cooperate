import { randomUUID } from 'node:crypto'
import type { KeyCheckResult, KeySaveResult } from '../shared/types'

export interface CheckRequest { url: string; headers?: Record<string, string> }
const bearer = (url: string) => (key: string): CheckRequest => ({ url, headers: { Authorization: `Bearer ${key}` } })
/** One authenticated, read-only request per service. No response body or secret is returned. */
export const KEY_CHECKS: Record<string, (key: string) => CheckRequest> = {
  anthropic: key => ({ url: 'https://api.anthropic.com/v1/models', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } }),
  openai: bearer('https://api.openai.com/v1/models'),
  google: key => ({ url: 'https://generativelanguage.googleapis.com/v1beta/models', headers: { 'x-goog-api-key': key } }),
  groq: bearer('https://api.groq.com/openai/v1/models'),
  openrouter: bearer('https://openrouter.ai/api/v1/key'),
  xai: bearer('https://api.x.ai/v1/models'),
  mistral: bearer('https://api.mistral.ai/v1/models'),
  deepseek: bearer('https://api.deepseek.com/models'),
  moonshotai: bearer('https://api.moonshot.ai/v1/models'),
  zai: bearer('https://api.z.ai/api/paas/v4/models'),
  minimax: bearer('https://api.minimax.io/v1/models'),
  cerebras: bearer('https://api.cerebras.ai/v1/models'),
  together: bearer('https://api.together.xyz/v1/models'),
  fireworks: bearer('https://api.fireworks.ai/inference/v1/models'),
  huggingface: bearer('https://huggingface.co/api/whoami-v2'),
  'cloudflare-workers-ai': bearer('https://api.cloudflare.com/client/v4/user/tokens/verify'),
  'vercel-ai-gateway': bearer('https://ai-gateway.vercel.sh/v1/credits'),
  deepgram: key => ({ url: 'https://api.deepgram.com/v1/projects', headers: { Authorization: `Token ${key}` } }),
  firecrawl: bearer('https://api.firecrawl.dev/v1/team/credit-usage'),
  brave: key => ({ url: 'https://api.search.brave.com/res/v1/web/search?q=test&count=1', headers: { 'X-Subscription-Token': key } }),
  github: bearer('https://api.github.com/user'),
}

const pending = new Map<string, { owner: number; controller: AbortController }>()
export function cancelKeyCheck(owner: number, requestId: string): void {
  const request = pending.get(requestId)
  if (request?.owner === owner) request.controller.abort()
}

/** A request remains cancellable through the await boundary before its caller writes. */
export async function checkKey(id: string, key: string, requestId: string, owner: number, skipCheck = false, requestOverride?: CheckRequest): Promise<KeyCheckResult> {
  if (!key.trim() || !requestId || pending.has(requestId)) return { result: 'cancelled' }
  const build = KEY_CHECKS[id]
  if (!build && !requestOverride) return { result: 'cancelled' }
  const controller = new AbortController()
  pending.set(requestId, { owner, controller })
  const timer = setTimeout(() => controller.abort('timeout'), 10_000)
  try {
    if (skipCheck) return { result: 'saved' }
    const request = requestOverride ?? build!(key.trim())
    // This seam is available only in isolated E2E profiles.
    const fake = process.env.CATE_E2E === '1' ? process.env.CATE_E2E_KEY_CHECK_ENDPOINT : undefined
    const response = await fetch(fake ? `${fake.replace(/\/$/, '')}/${encodeURIComponent(id)}` : request.url, { headers: request.headers, signal: controller.signal, redirect: 'error' })
    // These providers report authentication failures outside 401/403. Match
    // their explicit signals, so an unrelated bad request stays unavailable.
    let rejectedKey = false
    if ((id === 'google' || id === 'xai') && response.status === 400 || id === 'brave' && response.status === 422) {
      const body = await response.json().catch(() => undefined) as { error?: string | { code?: string; message?: string; details?: { reason?: string }[] } } | undefined
      const error = body?.error
      if (id === 'google' && error && typeof error === 'object') {
        rejectedKey = error.details?.some(detail => detail.reason === 'API_KEY_INVALID') === true
          || /API key not valid/i.test(error.message ?? '')
      }
      if (id === 'xai' && typeof error === 'string') rejectedKey = /Incorrect API key provided/i.test(error)
      if (id === 'brave' && error && typeof error === 'object') rejectedKey = error.code === 'SUBSCRIPTION_TOKEN_INVALID'
    } else await response.body?.cancel()
    if (controller.signal.aborted) return { result: controller.signal.reason === 'timeout' ? 'unreachable' : 'cancelled' }
    return { result: response.ok ? 'saved' : response.status === 401 || response.status === 403 || rejectedKey ? 'rejected' : 'unreachable' }
  } catch {
    return { result: controller.signal.aborted && controller.signal.reason !== 'timeout' ? 'cancelled' : 'unreachable' }
  } finally {
    clearTimeout(timer)
    pending.delete(requestId)
  }
}

/** Check a key as Connections does, then store it with `save` only when it passes
 *  or the person saves it anyway (the joined server's key field, REQ-012 AC7). */
export async function saveCheckedKey(save: (id: string, key: string) => Promise<void>, id: string, key: string, skipCheck = false): Promise<KeySaveResult> {
  const checked = await checkKey(id, key, randomUUID(), -1, skipCheck)
  if (checked.result !== 'saved') return checked
  try { await save(id, key.trim()) } catch {
    return { ok: false, code: 'write-failed', messageRef: { key: 'settings:connections.key.saveFailed' } }
  }
  return checked
}
