import { refuseOnFailure, toolFailure, toolFailureFromError } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

/** A host refusal (`{ ok: false, code, message }`) is thrown, so Pi records
 *  the call as failed: the thread draws it failed and a voice repeat guard
 *  forgets it (Voice REQ-029 c3, INV-11; GAP-036, as cate-map and cate-kanban).
 *  The thrown text is the same JSON the model saw before. Kept inline: the
 *  installed extension is one self-contained file. */
function hostToolResult(result: unknown, action: string) {
  refuseOnFailure(result, { action, fallbackMessage: cliText('toolFailure.failed', { action }) })
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
}

export default function (pi: ExtensionAPI) {
  const tools = [
    { name: 'lock_acquire', method: 'cate.lock.acquire', description: 'Acquire a resource lock; waitSeconds waits in FIFO order. Use external:<name> and count for a service semaphore.', parameters: Type.Object({ resource: Type.String(), count: Type.Optional(Type.Integer({ minimum: 1 })), waitSeconds: Type.Optional(Type.Number({ minimum: 0 })) }) },
    { name: 'lock_release', method: 'cate.lock.release', description: 'Release a lock held by this session.', parameters: Type.Object({ lockId: Type.String() }) },
    { name: 'lock_list', method: 'cate.lock.list', description: 'List resource holders and waiting actors.', parameters: Type.Object({ holder: Type.Optional(Type.String()), resource: Type.Optional(Type.String()) }) },
  ]
  for (const tool of tools) pi.registerTool({
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    async execute(_id, params, signal) {
      const api = process.env[ENV_NAMES.API]
      const token = process.env[ENV_NAMES.TOKEN]
      let result: unknown
      if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: tool.name })
      else {
        let waiterId: string | undefined
        try { do {
          const response = await fetch(api, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ method: tool.method, args: { ...params, ...(waiterId ? { waiterId } : {}) } }), signal,
          })
          const envelope = await response.json() as { result?: Record<string, unknown> }
          result = envelope.result ?? envelope
          const value = result as Record<string, unknown>
          if (value.pending !== true || typeof value.waiterId !== 'string') break
          waiterId = value.waiterId
        } while (waiterId !== undefined) } catch (error) {
          if (signal?.aborted) throw error
          result = toolFailureFromError(error, { action: tool.name, fallbackCode: 'host-unavailable', fallbackMessage: cliText('toolFailure.hostUnreachable') })
        }
      }
      return hostToolResult(result, tool.name)
    },
  })
}
