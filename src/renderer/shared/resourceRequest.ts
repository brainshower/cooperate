import log from '../lib/logger'
import { awaitWorkspaceSync } from '../lib/workspace/workspaceSync'
import { t } from '../../shared/i18n'

export interface ResourceLoadLifecycle {
  onReady?: () => void
  onError?: (error: unknown) => void
}

/** One cancellable initial fetch. Broadcast subscription lifetime remains with the caller. */
export function startResourceRequest<T>(
  label: 'board' | 'map',
  workspaceId: string,
  fetch: () => Promise<T>,
  accept: (payload: T) => void,
  lifecycle?: ResourceLoadLifecycle,
): () => void {
  let active = true
  const cancel = () => { active = false; clearTimeout(timer) }
  const fail = (error: unknown) => {
    if (!active) return
    cancel()
    log.warn(`[${label}] Could not load workspace ${workspaceId}`, error)
    lifecycle?.onError?.(error)
  }
  const timer = setTimeout(() => fail(new Error(label === 'map' ? t('boards:shared.resource.timeout.map') : t('boards:shared.resource.timeout.board'))), 30_000)
  void awaitWorkspaceSync().then(async () => {
    if (!active) return
    const payload = await fetch()
    if (!active) return
    accept(payload)
    cancel()
    lifecycle?.onReady?.()
  }).catch(fail)
  return cancel
}
