import type { ExternalToolActivity } from './types'

export function readExternalToolActivity(details: unknown): ExternalToolActivity | undefined {
  if (!details || typeof details !== 'object' || !('externalTool' in details)) return
  const data = details.externalTool as ExternalToolActivity | undefined
  if (data && typeof data.toolId === 'string' && typeof data.service === 'string' && typeof data.action === 'string'
    && ['ok', 'failed', 'refused', 'declined'].includes(data.outcome) && ['tool', 'script'].includes(data.via)) return data
}
