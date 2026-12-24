import { ToolApprovalCard } from '../../../agent/renderer/ToolApprovalCard'
import { useInterruptStore } from '../../interrupts/interruptStore'

export function PanelToolApprovals({ workspaceId, panelId }: { workspaceId: string; panelId: string }) {
  const pending = useInterruptStore(state => state.pending)
  const resolved = useInterruptStore(state => state.resolvedIds)
  return <>{pending.filter(record => record.workspaceId === workspaceId && record.surfaceId === panelId
    && 'toolApproval' in record.payload && record.state === 'pending' && !record.mergedInto && !resolved.includes(record.id)).map(record => <ToolApprovalCard key={record.id} record={record}/>)}</>
}
