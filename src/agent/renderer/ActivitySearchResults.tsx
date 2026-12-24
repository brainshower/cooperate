import { useEffect, useState } from 'react'
import { activityPath } from '../../shared/activityPath'
import { activityResult } from '../../shared/agentActivity'
import { ActivityRow } from './ActivityRow'
import { useActivityContext, useActivityNavigation } from './activityNavigation'
import type { ToolMessage } from './codingStore'
import { probeFile } from './fileProbe'
import { useT } from '../../renderer/i18n'

export interface ActivitySearchHit { path: string; line?: number; snippet?: string }
export function activitySearchHits(msg: ToolMessage, scopeIsFile = false): ActivitySearchHit[] {
  const result = activityResult(msg.result)
  const args = activityResult(msg.args)
  const base = ['grep', 'find'].includes(msg.name) && typeof args.path === 'string' ? args.path : ''
  const resolve = (path: string) => base ? scopeIsFile ? base : activityPath(path, base).fullPath : path
  const hits = result.hits ?? result.matches ?? result.files
  const files = new Map<string, ActivitySearchHit>()
  if (Array.isArray(hits)) for (const hit of hits) {
    if (typeof hit === 'string') files.set(hit, { path: hit })
    else if (hit && typeof hit === 'object') {
      const value = hit as Record<string, unknown>
      const path = typeof value.path === 'string' ? value.path : typeof value.file === 'string' ? value.file : undefined
      if (path && !files.has(path)) files.set(path, { path, line: typeof value.line === 'number' ? value.line : undefined, snippet: typeof value.snippet === 'string' ? value.snippet : undefined })
    }
  }
  else for (const line of (msg.result ?? '').split('\n')) {
    const match = /^(.+?):(\d+):\s?(.*)$/.exec(line)
    if (match) {
      if (!files.has(match[1])) files.set(match[1], { path: match[1], line: Number(match[2]), snippet: match[3] })
    } else if (/^(?:\/|\.\.?\/|[A-Za-z]:[\\/])\S+|^[^\s]+\.[A-Za-z0-9]+$/.test(line.trim())) files.set(line.trim(), { path: line.trim() })
  }
  return [...files.values()].map(hit => ({ ...hit, path: resolve(hit.path) }))
}
export function ActivityFileHit({ path, line }: ActivitySearchHit) {
  const row = useActivityNavigation({ type: 'tool', id: path, toolCallId: path, name: 'workspace_read', args: { path, offset: line }, status: 'success' })
  return <ActivityRow family="file" verb="" subject={row.subject} folder={row.folder} path={row.path} onNavigate={row.onNavigate} unavailable={row.unavailable} subjectInteractive />
}
export function ActivitySearchResults({ msg }: { msg: ToolMessage }) {
  const t = useT()
  const context = useActivityContext()
  const args = activityResult(msg.args)
  const base = msg.name === 'grep' && typeof args.path === 'string' ? activityPath(args.path, context?.rootPath, context?.home).fullPath : undefined
  const [scope, setScope] = useState<{ path: string; isFile: boolean }>()
  useEffect(() => {
    let active = true
    if (base && typeof window.electronAPI?.fsProbe === 'function') void probeFile(base, context?.workspaceId).then(result => { if (active) setScope({ path: base, isFile: result.status === 'ok' && result.isFile }) }).catch(() => { if (active) setScope({ path: base, isFile: false }) })
    return () => { active = false }
  }, [base, context?.workspaceId])
  const files = activitySearchHits(msg, scope?.path === base && scope?.isFile)
  if (base && context && scope?.path !== base) return null
  if (!files.length) return null
  return <div data-activity-search-results data-testid="activity-search-results">{files.slice(0, 10).map(file => <div key={file.path}>
    <ActivityFileHit {...file} />
    {file.snippet && <div className="truncate pl-7 text-[11px] text-muted">{file.snippet}</div>}
  </div>)}{files.length > 10 && <div className="text-[11px] text-muted">{t('chat:activity.search.moreFiles', { count: files.length - 10 })}</div>}</div>
}
