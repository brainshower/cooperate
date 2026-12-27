import { useEffect, useState } from 'react'
import { awaitWorkspaceSync } from '../lib/workspace/workspaceSync'
import { useT } from '../i18n'
import { useChatsStore } from '../stores/chatsStore'
import { useAppStore } from '../stores/appStore'
import type { WorkspaceReport } from '../../shared/workspaceDiagnostics'

export function WorkspaceDiagnostics({ workspaceId }: { workspaceId: string }) {
  const t = useT()
  // The chooser publishes the root optimistically, before the owner checks it.
  const root = useAppStore((state) => {
    const workspace = state.workspaces.find((item) => item.id === workspaceId)
    return workspace?.isRootPathPending ? undefined : workspace?.rootPath
  })
  const [report, setReport] = useState<WorkspaceReport>()
  const [busy, setBusy] = useState(true)
  const [request, setRequest] = useState(0)
  useEffect(() => {
    let active = true
    if (!root || !window.electronAPI.workspaceDiagnostics) return
    setBusy(true)
    void awaitWorkspaceSync()
      .then(() => active ? window.electronAPI.workspaceDiagnostics(workspaceId, request > 0) : undefined)
      .then(async (value) => {
        if (!active) return
        setReport(Array.isArray(value?.findings) && Array.isArray(value?.repairs) ? value : undefined)
        if (request && value) {
          await useChatsStore.getState().loadChats(root, true)
          if (active) useChatsStore.getState().notifyRecovery(root)
        }
      })
      .catch(() => {
        if (active) setReport(undefined)
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [workspaceId, root, request])
  if (!window.electronAPI.workspaceDiagnostics) return null
  return (
    <section
      data-testid="workspace-diagnostics"
      className="mb-6 rounded-lg border border-[var(--border)] p-4 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{t('main:workspaceFormat.diagnostics')}</h3>
        <button
          data-testid="check-workspace"
          className="rounded px-2 py-1 hover:bg-[var(--bg-hover)]"
          disabled={busy}
          onClick={() => setRequest((n) => n + 1)}
        >
          {t(busy ? 'main:workspaceFormat.checking' : 'main:workspaceFormat.again')}
        </button>
      </div>
      {!busy && !report && <p>{t('main:workspaceFormat.unavailable')}</p>}
      {report && (
        <div aria-live="polite">
          {!report.findings.length ? (
            <p>{t('main:workspaceFormat.healthy')}</p>
          ) : (
            <p className="my-2 text-muted">{t('main:workspaceFormat.kept')}</p>
          )}
          {report.findings.map((f) => (
            <details className="py-1" key={f.path}>
              <summary className="cursor-pointer break-words">
                {t(`main:workspaceFormat.kinds.${f.kind}`)} · {f.title} {f.panel && ' · ' + f.panel} —{' '}
                {t(`main:workspaceFormat.reasons.${f.reason}`)}
              </summary>
              <code className="break-all text-xs text-muted">{f.path}</code>
            </details>
          ))}
          {!!report.repairs.length && (
            <p className="mt-2 text-muted">
              {t('main:workspaceFormat.fixed')} ·{' '}
              {report.repairs.map((kind) => t(`main:workspaceFormat.kinds.${kind}`)).join(', ')}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
