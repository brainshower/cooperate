import type { createExtensionLogs } from '../extensions/extensionLogs'
import type { InstalledExtension } from '../../shared/extensionData'
import type { WindowPanelInfo } from '../../shared/types'
import type { JournalInput } from './envelope'

export function captureExtensionLogs(
  logs: Pick<ReturnType<typeof createExtensionLogs>, 'subscribe'>,
  panels: () => WindowPanelInfo[],
  write: (event: JournalInput) => unknown,
  serverFor: (workspaceId: string) => string | undefined = () => undefined,
): () => void {
  return logs.subscribe((id, entry, exitCode) => {
    if (entry.source.kind === 'server' && entry.level === 'exit') {
      write({ kind: 'ext.server.exit', srcTs: entry.at, data: { id, exitCode: exitCode ?? null } })
    }
    if (entry.source.kind !== 'panel' || entry.level !== 'error') return
    const panelId = entry.source.panelId
    const panel = panels().find(candidate => candidate.panelId === panelId && candidate.extensionId === id)
    if (!panel) return
    const server = serverFor(panel.workspaceId)
    const context = { panel: panelId, ws: panel.workspaceId, srcTs: entry.at }
    write({
      kind: 'panel.console.error', ...context,
      data: { type: panel.type, consoleLevel: entry.level, message: entry.message, extension: id, ...(server && { server }) }
    })
    // An extension page's console error is the extension's own code, not CoOperate's (`host`
    // needs CoOperate's own stack), and nothing here says which layer failed: no layer is
    // better than a guessed one (REQ-052 AC3, REQ-027 AC3).
    write({
      kind: 'ext.error', ...context,
      data: { id, message: entry.message, error: { code: 'console-error' } }
    })
  })
}


export function extensionChangeEvent(
  change: string,
  extension: Pick<InstalledExtension, 'id' | 'version' | 'origin' | 'buildWorkspace' | 'installedAt' | 'replacedAt' | 'removedAt'>
): JournalInput | undefined {
  const { id, version, origin, buildWorkspace, installedAt, replacedAt, removedAt } = extension
  const srcTs = change === 'installed' ? installedAt : change === 'replaced' ? replacedAt : change === 'removed' ? removedAt : undefined
  if (!srcTs) return
  return {
    kind: 'ext.install', srcTs, ...(buildWorkspace && { ws: buildWorkspace }),
    data: { id, version: String(version), source: origin, action: change === 'removed' ? 'remove' : 'install' }
  }
}
