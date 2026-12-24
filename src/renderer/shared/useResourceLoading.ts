import { useEffect, useState } from 'react'
import type { ResourceLoadLifecycle } from './resourceRequest'
import { useTrackedLoad } from '../lib/loading/loadQueue'
import { shownText } from '../../shared/i18n/messageError'

type Subscribe = (workspaceId: string, lifecycle: ResourceLoadLifecycle, resourceId?: string) => () => void
export function useResourceLoading(subscribe: Subscribe, workspaceId: string, resourceId?: string) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({ status: 'loading', error: '' })
  useEffect(() => {
    setState({ status: 'loading', error: '' })
    if (!resourceId) return
    return subscribe(workspaceId, {
      onReady: () => setState({ status: 'ready', error: '' }),
      onError: error => setState({ status: 'error', error: shownText(error instanceof Error ? error.message : String(error)) }),
    }, resourceId)
  }, [subscribe, workspaceId, resourceId, attempt])
  useTrackedLoad(!!resourceId && state.status === 'loading')
  return { ...state, retry: () => setAttempt(value => value + 1) }
}
