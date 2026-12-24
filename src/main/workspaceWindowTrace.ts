import log from './logger'

type WorkspaceWindowEvent =
  | 'window-opened' | 'window-closed' | 'renderer-initialized'
  | 'ownership-claimed' | 'ownership-released' | 'activate' | 'workspace-removed'
  | 'label' | 'switcher-row' | 'navigator-select'

interface WorkspaceWindowTraceFields {
  windowId?: number
  workspaceId?: unknown
  ownerWindowId?: number
  targetWindowId?: number
  hasName?: boolean
  hasFolder?: boolean
  restoreAll?: boolean
  outcome?: 'local' | 'restore' | 'forwarded' | 'missing'
}

export function workspaceWindowTraceEnabled(): boolean {
  return process.env.CATE_TRACE_WORKSPACE_WINDOWS === '1'
}

/** Keep this trace to IDs and state flags. Titles and paths can contain project data. */
export function traceWorkspaceWindow(event: WorkspaceWindowEvent, { workspaceId, ...fields }: WorkspaceWindowTraceFields): void {
  if (!workspaceWindowTraceEnabled()) return
  const id = typeof workspaceId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(workspaceId) ? workspaceId : undefined
  log.info('[workspace-windows] %s %s', event, JSON.stringify({ pid: process.pid, ...fields, workspaceId: id }))
}
