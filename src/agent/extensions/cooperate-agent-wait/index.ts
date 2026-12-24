import { refuseOnFailure, throwToolFailure, toolFailure, toolFailureFromError } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: 'agent_wait', label: cliText('packAgentWait.waitLabel'),
    description: 'Resume an event-driven wait for worker results after answering the human. Returns in requested worker order, or pending when interrupted by new human input.',
    parameters: Type.Object({ workerIds: Type.Array(Type.String(), { minItems: 1 }), timeoutMs: Type.Optional(Type.Integer({ minimum: 1 })) }),
    async execute(_id, params, signal) {
      const api = process.env[ENV_NAMES.API]
      const token = process.env[ENV_NAMES.TOKEN]
      let result: unknown
      if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: 'agent_wait' })
      else {
        try {
          const response = await fetch(api, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ method: 'cate.agent.wait', args: params }), signal,
          })
          const envelope = await response.json() as { result?: unknown }
          result = envelope.result ?? envelope
        } catch (error) {
          if (signal?.aborted) throw error
          result = toolFailureFromError(error, { action: 'agent_wait', fallbackCode: 'host-unavailable', fallbackMessage: cliText('toolFailure.hostUnreachable') })
        }
      }
      // A failure is thrown, so Pi records the call as failed (24c REQ-071).
      refuseOnFailure(result, { action: 'agent_wait', fallbackMessage: cliText('toolFailure.failed', { action: 'agent_wait' }) })
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
    },
  })
  pi.registerTool({
    name: 'rate_limit_pause', label: cliText('packAgentWait.pauseLabel'),
    description: 'Wait before one retry only after a tool or API explicitly returns HTTP 429, rate-limited, or Too Many Requests. Use a surfaced Retry-After up to 60 seconds; otherwise use 5 seconds. Do not use this to poll workers, approvals, browser ownership, or page loading.',
    parameters: Type.Object({ seconds: Type.Integer({ minimum: 1, maximum: 60 }) }),
    async execute(_id, params, signal) {
      const seconds = (params as { seconds?: unknown }).seconds
      if (!Number.isInteger(seconds) || (seconds as number) < 1 || (seconds as number) > 60) {
        throwToolFailure(toolFailure('bad-args', cliText('packAgentWait.pauseSecondsRange'), { action: 'rate_limit_pause', accepted: ['1-60'] }))
      }
      await new Promise<void>((resolve, reject) => {
        const done = () => { signal?.removeEventListener('abort', abort); resolve() }
        const timer = setTimeout(done, (seconds as number) * 1000)
        const abort = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          reject(signal?.reason instanceof Error ? signal.reason : new Error(cliText('packAgentWait.pauseCancelled')))
        }
        if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
      const result = { ok: true, waitedSeconds: seconds }
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
    },
  })
}
