import type { ReadReport } from '../../agent/main/provenance'
import type { ChatReport } from '../../shared/optimizationCapture'
import { workspaceFileRuntime } from '../workspaceFileRuntime'
import { getWorkspaceInfo } from '../workspaceManager'
import { journalBrowserHost } from './browserHost'
import { optimizationCaptureActive, recordJournalEvent } from './captureRuntime'
import type { JournalInput } from './envelope'
import { journalErrorCode } from './errorRecord'

/** Project the source onto the journal allowlist. Never pass a record or
 * filesystem error message through to the journal, even as debug details. */
export function readEvent(event: ReadReport, sessionId: string): JournalInput {
  const { kind } = event
  if (event.kind === 'provenance.read.unnamed') return { kind, data: { tool: event.tool, reason: event.reason } }
  if (event.kind === 'provenance.record.fail') {
    const code = journalErrorCode((event.error as NodeJS.ErrnoException | null)?.code, 'write-failed')
    return { kind, data: { tool: event.tool, error: { code, layer: 'runtime-rpc' } } }
  }
  const { source, activity } = event.record
  return {
    kind,
    ref: { session: 'ses_' + sessionId, entry: activity.entryId, toolCall: activity.toolCallId },
    data: {
      sourceKind: source.kind,
      tool: activity.tool,
      ms: event.ms,
      ...(source.kind === 'web' && { host: journalBrowserHost(source.url) }),
      ...(event.missed && { missed: event.missed }),
    },
  }
}

export async function recordChatReport(ws: string, report: ChatReport) {
  if (!optimizationCaptureActive()) return
  if (report.kind === 'missing') {
    recordJournalEvent({ ws, kind: 'chat.link.missing', data: { reason: report.reason } })
    return
  }
  const root = getWorkspaceInfo(ws)?.rootPath
  if (!root) return
  const { runtime, path } = workspaceFileRuntime(root)
  const ids = new Set(report.ids)
  const records = (await runtime.file.provenance!(path, { list: {} })).filter((r) => ids.has(r.chat.id)).length
  recordJournalEvent({ ws, kind: 'chat.delete', data: { workers: ids.size - 1, records } })
}
