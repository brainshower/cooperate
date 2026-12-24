import { createContext, useContext, type ReactNode } from 'react'
import { ServerMark, useServedSettings } from '../SideMark'

/** The rows inside are the joined server's (Connections' AI models: its sign-ins, keys
 *  and model servers). Connections mixes sides, so each such row is marked, not the
 *  section (Always-On Server REQ-026 AC6; run log Parked 28, option A). */
export const ServerRows = createContext(false)
import { CircleNotch, Warning } from '@phosphor-icons/react'

export type ConnectionMark = 'connected' | 'missing' | 'attention' | 'unreachable' | 'busy'
export function ConnectionStatus({
  state,
  children,
}: {
  state: ConnectionMark
  children: ReactNode
}) {
  return (
    <span className={`connection-status connection-status-${state}`}>
      {state === 'attention' ? (
        <Warning size={14} aria-hidden />
      ) : state === 'busy' ? (
        <CircleNotch size={14} className="animate-spin" aria-hidden />
      ) : (
        <span className={`connection-dot connection-dot-${state}`} aria-hidden />
      )}
      <span>{children}</span>
    </span>
  )
}
export function ConnectionLine({
  children,
  actions,
}: {
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="connection-line">
      {children}
      {actions && <div className="connection-actions">{actions}</div>}
    </div>
  )
}
export function ConnectionRow({
  anchor,
  name,
  children,
  help,
  hidden,
}: {
  anchor?: string
  name: ReactNode
  children: ReactNode
  help?: ReactNode
  hidden?: boolean
}) {
  const onServer = useContext(ServerRows)
  const served = useServedSettings()
  if (hidden) return null
  return (
    <div data-srow data-anchor={anchor} className="connection-row">
      <h5 className="connection-name">{name}{onServer && served && <ServerMark server={served.serverName} />}</h5>
      <div className="connection-lines">
        {children}
        {help && <div className="connection-help">{help}</div>}
      </div>
    </div>
  )
}
