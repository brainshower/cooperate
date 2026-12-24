import type { useResourceLoading } from './useResourceLoading'
import { useT } from '../i18n'

export function ResourceLoading({ kind, load, hasContent = false }: {
  kind: 'map' | 'board'
  load: ReturnType<typeof useResourceLoading>
  hasContent?: boolean
}) {
  const t = useT()
  if (hasContent && !load.error) return null
  if (!hasContent && load.status === 'loading') return <p data-testid="resource-loading">{kind === 'map' ? t('boards:shared.resource.loading.map') : t('boards:shared.resource.loading.board')}</p>
  return <div className="p-3 text-xs text-secondary">
    <p role={load.error ? 'alert' : 'status'} data-testid={load.error ? "resource-load-error" : undefined}>{load.error || (kind === 'map' ? t('boards:shared.resource.unavailable.map') : t('boards:shared.resource.unavailable.board'))}</p>
    <button type="button" className="mt-2 rounded bg-surface-3 px-3 py-1 text-primary" onClick={load.retry} data-testid="resource-retry">{t('boards:shared.resource.retry')}</button>
  </div>
}
