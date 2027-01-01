import { isRemoteRuntimeConnection, runtimeServerName } from '../../../shared/runtimeConnection'
import { useAppStore } from '../../stores/appStore'

/** The server a workspace is on, as the user reads it; '' for one on this computer. */
export function useWorkspaceServer(workspaceId: string): string {
  return useAppStore(state => {
    const connection = state.workspaces.find(workspace => workspace.id === workspaceId)?.connection
    return isRemoteRuntimeConnection(connection) ? runtimeServerName(connection) : ''
  })
}
