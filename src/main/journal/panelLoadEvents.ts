import type { WindowPanelInfo } from '../../shared/types'
import type { JournalInput } from './envelope'

const SLOW_WEBVIEW_LOAD_MS = 2000

export function panelLoadEvents(panel: WindowPanelInfo, report: unknown, srcTs: string, parent?: string, server?: string): JournalInput[] {
  if (!report || typeof report !== 'object') return []
  const input = report as Record<string, unknown>
  const context = { ws: panel.workspaceId, panel: panel.panelId, srcTs, ...(parent && { parent }) }
  const data = { type: panel.type, ...(server && { server }) }
  if (input.kind === 'load-fail' && typeof input.firstLoad === 'boolean' &&
      typeof input.code === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(input.code)) {
    return [{
      ...context, kind: 'panel.load.fail', ...(input.firstLoad && { tags: ['first-load'] }),
      data: { ...data, code: input.code, firstLoad: input.firstLoad, ...(panel.creatorActorId && { openedBy: panel.creatorActorId }) },
    }]
  }
  if (input.kind === 'load-ok' && typeof input.ms === 'number' && Number.isFinite(input.ms) &&
      input.ms >= 0 && typeof input.reload === 'boolean') {
    const events: JournalInput[] = [{ ...context, kind: 'panel.load.ok', data: { ...data, ms: input.ms, reload: input.reload } }]
    if (input.ms > SLOW_WEBVIEW_LOAD_MS) events.push({ ...context, kind: 'panel.load.slow', tags: ['slow'], data: { ...data, ms: input.ms } })
    return events
  }
  if (input.kind === 'render-error' && panel.type === 'artifact' && typeof input.message === 'string') {
    return [{ ...context, kind: 'panel.render.error', data: { ...data, error: input.message.slice(0, 2048) } }]
  }
  return []
}
