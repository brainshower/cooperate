import type { ReactNode } from 'react'
import { ConnectionStatus } from './ConnectionRow'
import { useT } from '../../i18n'
export interface ConnectionSummaryGroup {
  id: string
  name: string
  connected: boolean
  detail: ReactNode
}
export interface ConnectionProblem {
  group: string
  anchor: string
  text: string
}
export function ConnectionsSummary({
  groups,
  problems,
  onGroup,
  onProblem,
}: {
  groups: ConnectionSummaryGroup[]
  problems: ConnectionProblem[]
  onGroup: (id: string) => void
  onProblem: (id: string) => void
}) {
  const t = useT()
  return (
    <div className="connections-summary" data-settings-prelude>
      {groups.map((group) => {
        const issues = problems.filter((problem) => problem.group === group.id)
        return (
          <div key={group.id}>
            <button className="connection-summary-name" onClick={() => onGroup(group.id)}>
              {group.name}
            </button>
            <ConnectionStatus
              state={issues.length ? 'attention' : group.connected ? 'connected' : 'missing'}
            >
              {t(
                issues.length
                  ? 'settings:connections.needsAttention'
                  : group.connected
                    ? 'settings:connections.connected'
                    : 'settings:connections.notSetUp'
              )}
            </ConnectionStatus>
            <div className="connection-summary-detail">
              {issues.length
                ? issues.map((problem) => (
                    <button
                      key={problem.anchor}
                      className="block text-link text-left"
                      onClick={() => onProblem(problem.anchor)}
                    >
                      {problem.text}
                    </button>
                  ))
                : group.detail}
            </div>
          </div>
        )
      })}
    </div>
  )
}
