import { useId, useRef, useState } from 'react'
import { CircleNotch, HardDrives } from '@phosphor-icons/react'
import type { ServerAddress, ServerAddressCheck } from '../../shared/types'
import { connectionAddresses, type ServerConnection } from '../../shared/workspaceEntry'
import { Modal, btn, inputCls } from '../ui/Modal'
import { parseSshTarget } from '../lib/sshTarget'
import { useT } from '../i18n'

// Add an address for a server workspace (Always-On Server REQ-004 AC3, AC4;
// Build Spec C-6). Lists the addresses already known, the one that worked last
// marked; Add checks the new one reaches the same server (by its hello, nothing
// joined) before it is saved. Another server, or no answer, saves nothing.

type Phase = 'idle' | 'checking' | 'different' | 'unreachable'

/** The address as typed, in the workspace's own terms: an address with no user
 *  keeps the workspace's (same user, key and agent). Null when it has no host. */
export function addressFromTarget(target: string, connection: ServerConnection): ServerAddress | null {
  const parsed = parseSshTarget(target)
  if (!parsed.host) return null
  const port = parsed.port ? Number(parsed.port) : undefined
  return { host: parsed.host, user: parsed.user ?? connection.user, ...(port && Number.isFinite(port) ? { port } : {}) }
}

/** `user@host:port` as the person would type it. */
export function addressText(address: ServerAddress): string {
  return `${address.user ? `${address.user}@` : ''}${address.host}${address.port !== undefined && address.port !== 22 ? `:${address.port}` : ''}`
}

export function ServerAddressDialog({
  label,
  connection,
  check,
  onAdded,
  onClose,
}: {
  label: string
  connection: ServerConnection
  check: (address: ServerAddress) => Promise<ServerAddressCheck>
  onAdded: (address: ServerAddress) => void | Promise<void>
  onClose: () => void
}) {
  const t = useT()
  const [target, setTarget] = useState('')
  const inputId = useId()
  const [phase, setPhase] = useState<Phase>('idle')
  const known = connectionAddresses(connection)
  const address = addressFromTarget(target, connection)
  const checking = phase === 'checking'
  // Cancel stays usable while it checks (AddAddress-Checking-After); a check
  // that answers after Cancel saves nothing.
  const closed = useRef(false)
  const close = () => { closed.current = true; onClose() }

  const add = async () => {
    if (!address || checking) return
    setPhase('checking')
    let result: ServerAddressCheck
    try { result = await check(address) } catch { result = 'unreachable' }
    if (closed.current) return
    if (result === 'same') {
      await onAdded(address)
      onClose()
      return
    }
    setPhase(result)
  }

  return (
    <Modal
      onClose={close}
      width={380}
      icon={<HardDrives size={16} className="text-focus-blue" />}
      title={t('workspace:serverAddress.title', { label })}
      dismissable={!checking}
    >
      <div
        data-server-address-dialog
        className="flex flex-col gap-3 p-4"
        onKeyDown={(event) => {
          // Only from the field: Enter on a focused button runs that button. By tag,
          // not instanceof: in the Navigator window the field is from another realm.
          if (event.key === 'Enter' && (event.target as Element).tagName === 'INPUT') { event.preventDefault(); void add() }
        }}
      >
        <div className="text-[12px] font-medium text-secondary">{t('workspace:serverAddress.addresses')}</div>
        <div data-server-addresses className="flex flex-col gap-2 px-3 py-2.5 rounded-lg bg-surface-5 border border-subtle">
          {known.map((each, index) => (
            <div key={addressText(each)} data-server-address className="flex items-center gap-2 font-mono text-[12px] text-primary">
              <HardDrives size={14} className="flex-none text-muted" />
              <span className="flex-1 min-w-0 truncate">{addressText(each)}</span>
              {/* Only once a join has worked: before that no address has. */}
              {index === 0 && !!connection.serverId && (
                <span className="flex-none font-sans text-[11px] text-muted">{t('workspace:serverAddress.lastWorked')}</span>
              )}
            </div>
          ))}
        </div>
        <label htmlFor={inputId} className="mt-1 text-[12px] font-medium text-secondary">{t('workspace:serverAddress.newAddress')}</label>
        <input
          id={inputId}
          data-server-address-input
          className={inputCls}
          value={target}
          onChange={(event) => { setTarget(event.target.value); if (!checking) setPhase('idle') }}
          placeholder={t('common:remoteConnect.targetPlaceholder')}
          disabled={checking}
          autoFocus
        />
        {checking && (
          <div data-server-address-message className="flex items-center gap-2 text-[12px] text-muted">
            <CircleNotch size={13} className="flex-none animate-spin" />
            {t('workspace:serverAddress.checking')}
          </div>
        )}
        {(phase === 'different' || phase === 'unreachable') && (
          <div data-server-address-message role="alert" className="text-[12px] text-status-failed">
            {t(phase === 'different' ? 'workspace:serverAddress.differentServer' : 'workspace:serverAddress.unreachable')}
          </div>
        )}
        <div className="flex justify-end gap-2 mt-1">
          <button type="button" className={btn.secondary} onClick={close}>
            {t('common:actions.cancel')}
          </button>
          <button type="button" data-server-address-add className={btn.primary} onClick={() => { void add() }} disabled={!address || checking}>
            {t('common:actions.add')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
