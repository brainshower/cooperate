// =============================================================================
// Add a server: the address and the connection's own steps (Build Spec C-42;
// Remote Works Like Local REQ-029 AC1, AC2, AC7; REQ-013, REQ-014 screens):
// A1 the address and account, A2 the fingerprint, A3 identity changed, A4 not
// accepting connections, the short "Connecting…" wait, and the other failures in
// the connection's own words. Each is a step of the chooser's card; Back is its
// Cancel. No word the person didn't type ("authorized_keys", "askpass",
// "BatchMode") appears; "fingerprint" is used on A2.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import { CircleNotch, WarningCircle } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn, inputCls } from '../ui/Modal'
import { messageText, type MessageRef } from '../../shared/i18n'
import type { SshHostEntry } from '../../shared/types'
import type { ServerSystem, SignInFailedKind, SignInTarget } from '../../shared/serverSignIn'
import { networkBlockSuffix, openLocalNetworkSettings } from '../lib/workspace/networkBlockText'
import type { NetworkBlock } from '../../shared/types'
import { ChooserStepFrame } from './ChooserStepFrame'

/** What A1 holds: kept when a later step goes Back to it. */
export interface AddressFields { address: string; account: string }

/** A computer name or address, with an optional `:port` (an IPv6 address in brackets). */
const ADDRESS = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(?::(\d{1,5}))?$/

/** The server to sign in to from A1's fields, or null when the address isn't one (REQ-029 AC1:
 *  Continue checks the format only). */
export function addressTarget(fields: AddressFields): SignInTarget | null {
  const match = ADDRESS.exec(fields.address.trim())
  const account = fields.account.trim()
  if (!match || !account || /\s/.test(account)) return null
  const port = match[2] ? Number(match[2]) : undefined
  if (port !== undefined && (port < 1 || port > 65535)) return null
  const host = match[1].replace(/^\[(.*)\]$/, '$1')
  return { user: account, host, ...(port !== undefined && port !== 22 ? { port } : {}) }
}

/** The server named as typed (B.4 rule 2): the address, with its port when not 22. */
export function typedServer(target: SignInTarget): string {
  return target.port !== undefined && target.port !== 22 ? `${target.host}:${target.port}` : target.host
}

const labelCls = 'mb-[6px] block text-[12.5px] leading-[18px] text-muted'
const bodyCls = 'text-[14px] leading-[21px] text-secondary'

/** A1: the address and account name; "Saved host…" offers the hosts of the person's SSH config. */
export function AddServerAddress({ initial, onContinue, onBack }: {
  initial: AddressFields
  onContinue: (fields: AddressFields, target: SignInTarget) => void
  onBack: () => void
}) {
  const t = useT()
  const [address, setAddress] = useState(initial.address)
  const [account, setAccount] = useState(initial.account)
  const [hosts, setHosts] = useState<SshHostEntry[]>([])
  const [saved, setSaved] = useState('')
  const [formatError, setFormatError] = useState(false)
  const addressRef = useRef<HTMLInputElement>(null)

  useEffect(() => { addressRef.current?.focus() }, [])
  useEffect(() => {
    let live = true
    void window.electronAPI.runtimeSshHosts().then(found => { if (live) setHosts(found) }).catch(() => {})
    return () => { live = false }
  }, [])

  const ready = !!address.trim() && !!account.trim()
  const submit = () => {
    if (!ready) return
    const fields = { address, account }
    const target = addressTarget(fields)
    if (!target) { setFormatError(true); return }
    onContinue(fields, target)
  }

  return (
    <ChooserStepFrame
      step="add-server-a1"
      title={t('workspace:chooser.addServerStep.title')}
      onBack={onBack}
      footer={<button type="button" data-chooser-continue data-testid="chooser-continue" className={btn.primary} disabled={!ready} onClick={submit}>{t('workspace:chooser.addServerStep.continue')}</button>}
    >
      <form className="contents" onSubmit={event => { event.preventDefault(); submit() }}>
        {hosts.length > 0 && (
          <select
            data-add-server-saved-host
            aria-label={t('workspace:chooser.addServerStep.savedHost')}
            className={`${inputCls} cursor-pointer ${saved ? 'text-primary' : 'text-muted'}`}
            value={saved}
            onChange={event => {
              const alias = event.target.value
              setSaved(alias)
              const host = hosts.find(entry => entry.alias === alias)
              if (!host) return
              // The alias as written: OpenSSH applies the person's config to it.
              setAddress(host.alias)
              if (host.user) setAccount(host.user)
              setFormatError(false)
            }}
          >
            <option value="" className="bg-surface-5 text-primary">{t('workspace:chooser.addServerStep.savedHost')}</option>
            {hosts.map(host => <option key={host.alias} value={host.alias} className="bg-surface-5 text-primary">{host.alias}</option>)}
          </select>
        )}
        <div>
          <label htmlFor="chooser-add-address" className={labelCls}>{t('workspace:chooser.addServerStep.address')}</label>
          <input
            ref={addressRef}
            id="chooser-add-address"
            data-add-server-address data-testid="add-server-address"
            className={`${inputCls} w-full ${formatError ? '!border-status-failed' : ''}`}
            value={address}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={formatError}
            onChange={event => { setAddress(event.target.value); setSaved(''); setFormatError(false) }}
          />
          {formatError && <p role="alert" className="mt-[6px] text-[12.5px] leading-[18px] text-status-failed">{t('workspace:chooser.addServerStep.addressFormat')}</p>}
        </div>
        <div>
          <label htmlFor="chooser-add-account" className={labelCls}>{t('workspace:chooser.addServerStep.account')}</label>
          <input
            id="chooser-add-account"
            data-add-server-account data-testid="add-server-account"
            className={`${inputCls} w-full`}
            value={account}
            autoComplete="username"
            spellCheck={false}
            onChange={event => setAccount(event.target.value)}
          />
        </div>
        {/* Return in a field continues. */}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </ChooserStepFrame>
  )
}

/** A2: the server's fingerprint, confirmed once (REQ-013 AC1). */
export function FingerprintStep({ title, server, fingerprint, onConfirm, onBack }: {
  title: string
  server: string
  fingerprint: string
  onConfirm: () => void
  onBack: () => void
}) {
  const t = useT()
  const continueRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { continueRef.current?.focus() }, [])
  return (
    <ChooserStepFrame
      step="add-server-a2"
      title={title}
      onBack={onBack}
      footer={<>
        <button type="button" className={btn.secondary} onClick={onBack}>{t('common:actions.cancel')}</button>
        <button ref={continueRef} type="button" data-chooser-continue className={btn.primary} onClick={onConfirm}>{t('workspace:chooser.addServerStep.continue')}</button>
      </>}
    >
      <p className={bodyCls}><Trans ns="workspace" i18nKey="chooser.fingerprint.lead" values={{ server }} components={{ b: <b className="font-semibold text-primary" /> }} /></p>
      <div data-fingerprint className="select-all break-all rounded-lg border border-subtle bg-surface-0 px-3 py-2.5 font-mono text-[13px] text-primary" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
        {fingerprint}
      </div>
      <p className={bodyCls}>{t('workspace:chooser.fingerprint.check')}</p>
    </ChooserStepFrame>
  )
}

/** A3: the server's identity changed; it never offers to connect (INV-02, REQ-013 AC4, AC5). */
export function IdentityChangedStep({ server, onClear, onClose }: { server: string; onClear: () => void; onClose: () => void }) {
  const t = useT()
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { closeRef.current?.focus() }, [])
  return (
    <ChooserStepFrame
      step="add-server-a3"
      title={t('workspace:chooser.identityChanged.title', { server })}
      onBack={onClose}
      footer={<>
        <button type="button" data-chooser-clear-identity className={btn.secondary} onClick={onClear}>{t('workspace:chooser.identityChanged.clear')}</button>
        <button ref={closeRef} type="button" className={btn.primary} onClick={onClose}>{t('workspace:chooser.cantOpen.close')}</button>
      </>}
    >
      <div role="alert" className="flex items-start gap-2 rounded-lg border bg-danger-tint border-danger px-3 py-2.5 text-[13px] leading-[19px] text-secondary">
        <WarningCircle size={15} className="mt-0.5 flex-none text-status-failed" />
        {t('workspace:chooser.identityChanged.note', { server })}
      </div>
      <p className={bodyCls}>{t('workspace:chooser.identityChanged.body')}</p>
    </ChooserStepFrame>
  )
}

/** A4: nothing accepts connections there; what to turn on, on the server's system, or both
 *  when it isn't known (REQ-014 AC3; B.4 rule 5). */
export function NotAcceptingStep({ title, server, system, onTryAgain, onBack }: {
  title: string
  server: string
  system?: ServerSystem
  onTryAgain: () => void
  onBack: () => void
}) {
  const t = useT()
  const systems: Array<'Darwin' | 'Linux'> = system === 'darwin' ? ['Darwin'] : system === 'linux' ? ['Linux'] : ['Darwin', 'Linux']
  return (
    <ChooserStepFrame
      step="add-server-a4"
      title={title}
      onBack={onBack}
      footer={<>
        <button type="button" className={btn.secondary} onClick={onBack}>{t('common:actions.cancel')}</button>
        <button type="button" data-chooser-try-again className={btn.primary} onClick={onTryAgain}>{t('workspace:chooser.failure.tryAgain')}</button>
      </>}
    >
      <p className={bodyCls}><Trans ns="workspace" i18nKey="chooser.notAccepting.lead" values={{ server }} components={{ b: <b className="font-semibold text-primary" /> }} /></p>
      <div className="flex flex-col gap-[10px]">
        {systems.map(name => (
          <p key={name} data-not-accepting={name.toLowerCase()} className={bodyCls}>
            <span className="font-semibold text-primary">{t(`workspace:chooser.notAccepting.label${name}`)}</span>
            <br />
            {t(`workspace:chooser.notAccepting.step${name}`)}
          </p>
        ))}
      </div>
    </ChooserStepFrame>
  )
}

/** The wait between steps, shown only when it lasts (Build Spec C-42 "Checking"). */
export function CheckingStep({ title, server, onBack }: { title: string; server: string; onBack: () => void }) {
  const t = useT()
  return (
    <ChooserStepFrame
      step="add-server-checking"
      title={title}
      onBack={onBack}
      footer={<button type="button" className={btn.secondary} onClick={onBack}>{t('common:actions.cancel')}</button>}
    >
      <div role="status" className="flex h-[120px] items-center justify-center gap-[10px] text-[14px] text-secondary">
        <CircleNotch size={16} className="animate-spin text-focus-blue" />
        {t('workspace:chooser.addServerStep.connecting', { server })}
      </div>
    </ChooserStepFrame>
  )
}

/** The other failures: the connection's own words; macOS blocking the local network has its
 *  setting's button (S3 C-20's successor); CoOperate's own two say what didn't happen. */
export function FailedStep({ title, server, kind, error, networkBlock, onTryAgain, onBack }: {
  title: string
  server: string
  kind: SignInFailedKind
  error?: MessageRef
  networkBlock?: NetworkBlock
  onTryAgain: () => void
  onBack: () => void
}) {
  const t = useT()
  const suffix = kind === 'network-blocked' ? networkBlockSuffix(networkBlock) : null
  const text = suffix
    ? t(`common:remoteConnect.localNetworkBlocked${suffix}`, { label: server })
    : kind === 'cant-keep-key' ? t('workspace:chooser.failure.cantKeepKey', { server })
    : kind === 'cant-add-key' ? t('workspace:chooser.failure.cantAddKey', { server })
    : error ? messageText(error)
    : t('workspace:chooser.failure.cantReach', { server })
  return (
    <ChooserStepFrame
      step="add-server-failed"
      title={title}
      onBack={onBack}
      footer={<>
        {suffix && (
          <button type="button" data-btn="open-local-network-settings" className={btn.secondary} onClick={openLocalNetworkSettings}>
            {t(`common:runtimeLock.openLocalNetworkSettings${suffix}`)}
          </button>
        )}
        <button type="button" className={btn.secondary} onClick={onBack}>{t('common:actions.cancel')}</button>
        <button type="button" data-chooser-try-again className={btn.primary} onClick={onTryAgain}>{t('workspace:chooser.failure.tryAgain')}</button>
      </>}
    >
      <p data-connect-error={suffix ? 'localNetworkBlocked' : kind} role="alert" className={`${bodyCls} [overflow-wrap:anywhere]`}>{text}</p>
      {suffix && <p className={bodyCls}>{t(`common:remoteConnect.localNetworkSetting${suffix}`)}</p>}
    </ChooserStepFrame>
  )
}
