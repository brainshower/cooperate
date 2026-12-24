import { startResourceRequest, type ResourceLoadLifecycle } from '../shared/resourceRequest'
import { create } from 'zustand'
import type { BoardStatePayload } from '../../shared/boardBridge'
import type { BoardOperationRequest } from '../../shared/boards'
import { t } from '../../shared/i18n'
import { operationError } from '../shared/operationError'
import { countStoreUpdates } from '../lib/perf/workCounts'

/** Main owns every board transition. Each broadcast replaces one workspace projection. */
export const useBoardStore = create<{ workspaces: Record<string, BoardStatePayload> }>(() => ({ workspaces: {} }))
export function projectBoardState(payload: BoardStatePayload): void {
  useBoardStore.setState(state => ({ workspaces: { ...state.workspaces, [payload.workspaceId]: payload } }))
}
export function subscribeToBoardState(workspaceId: string, lifecycle?: ResourceLoadLifecycle): () => void {
  let active = true
  let receivedBroadcast = false
  const unsubscribe = window.electronAPI.onBoardState(payload => {
    if (active && payload.workspaceId === workspaceId) { receivedBroadcast = true; projectBoardState(payload); lifecycle?.onReady?.() }
  })
  const cancel = startResourceRequest('board', workspaceId, () => window.electronAPI.boardState({ workspaceId, forDisplay: true }), payload => {
    if (active && !receivedBroadcast) projectBoardState(payload)
  }, { onReady: lifecycle?.onReady, onError: error => { if (!receivedBroadcast) lifecycle?.onError?.(error) } })
  return () => { active = false; cancel(); unsubscribe() }
}
export async function dispatchBoardOperation(request: BoardOperationRequest): Promise<unknown> {
  const result = await window.electronAPI.boardOp(request)
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false) throw operationError(result, t('boards:board.operationFailed'))
  return result
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('board', useBoardStore)
