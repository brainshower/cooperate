import { activeAnthropicConnection } from '../../shared/connectionStatus'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Trans } from 'react-i18next'
import { CaretDown } from '@phosphor-icons/react'
import type { AuthProviderDescriptor, AuthProviderStatus } from '../../shared/types'
import { useT } from '../i18n'
import { useHostWindow } from '../lib/hostWindow'
import ContextMenu from '../shared/ContextMenu'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ConnectionKeyRow } from './ConnectionKeyRow'
import { ConnectionSignInRow } from './ConnectionSignInRow'
import { ConnectionRow, ConnectionLine, ConnectionStatus } from './connections/ConnectionRow'
import { SecondaryButton } from './SettingsComponents'
export function AnthropicConnection({
  statuses,
  provider,
  onRemove,
  onRefresh,
}: {
  statuses: AuthProviderStatus[]
  provider: AuthProviderDescriptor
  onRemove: () => Promise<void>
  onRefresh: () => Promise<void>
}) {
  const t = useT()
  const { win } = useHostWindow()
  const [mode, setMode] = useState<'current' | 'key' | 'subscription'>('current')
  const [confirm, setConfirm] = useState<'key' | 'subscription'>()
  const [menu, setMenu] = useState<{ x: number; y: number; anchorRight: number }>()
  const [error, setError] = useState(false)
  const [switchFailed, setSwitchFailed] = useState(false)
  useEffect(() => setSwitchFailed(false), [mode])
  const change = useRef<HTMLButtonElement>(null)
  const status = activeAnthropicConnection(statuses)
  const subscription = status?.method === 'oauth'
  const saved = status && status.method !== 'env'
  const attention = status?.health === 'needsAttention'
  const closeMenu = () => {
    setMenu(undefined)
    win.requestAnimationFrame(() => change.current?.focus())
  }
  const actions = saved ? (
    <button
      ref={change}
      className="connection-change"
      aria-haspopup="menu"
      aria-expanded={!!menu}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        setMenu({ x: rect.right - 220, y: rect.bottom + 4, anchorRight: rect.right })
      }}
    >
      {t('settings:connections.anthropic.change')}
      <CaretDown size={10} aria-hidden />
    </button>
  ) : (
    <>
      <SecondaryButton onClick={() => setMode('subscription')}>
        {t('settings:connections.oauth.signInWith', { provider: t('settings:connections.claude') })}
      </SecondaryButton>
      <SecondaryButton onClick={() => setMode('key')}>
        {t('settings:connections.anthropic.addKey')}
      </SecondaryButton>
      {!status && provider.helpUrl && (
        <button
          className="connection-link"
          onClick={() => void window.electronAPI.openExternalUrl(provider.helpUrl!)}
        >
          {t('settings:connections.key.get')}
        </button>
      )}
    </>
  )
  const remove = () => {
    setMenu(undefined)
    setError(false)
    void onRemove().catch(() => setError(true))
  }
  // A switch keeps the current method until the new one is in place; the help says so.
  const switchingFromKey = mode === 'subscription' && status?.method === 'api_key'
  const switchingFromSubscription = mode === 'key' && subscription
  const environmentOnly = status?.method === 'env'
  const help: ReactNode =
    mode === 'current' && status?.health === 'unreachable'
      ? undefined
      : switchFailed
        ? switchingFromKey
          ? undefined
          : t('settings:connections.anthropic.notConnectedHelp')
        : switchingFromKey
          ? t('settings:connections.anthropic.keepKey')
          : switchingFromSubscription
            ? t('settings:connections.anthropic.keepSubscription')
            : mode === 'subscription'
              ? t('settings:connections.anthropic.switchingHelp')
              : environmentOnly
                ? undefined
                : attention
                  ? subscription
                    ? t('settings:connections.anthropic.expiredHelp')
                    : (
                      <Trans
                        ns="settings"
                        i18nKey="connections.key.rejectedHelpRich"
                        values={{ company: t('settings:connections.companyAnthropic') }}
                        components={{
                          target: (
                            <button
                              className="connection-inline-link"
                              onClick={() =>
                                provider.helpUrl &&
                                void window.electronAPI.openExternalUrl(provider.helpUrl)
                              }
                            />
                          ),
                        }}
                      />
                    )
                  : saved
                    ? t('settings:connections.anthropic.switchingHelp')
                    : t('settings:connections.anthropic.notConnectedHelp')
  return (
    <ConnectionRow anchor="anthropic" name={t('settings:connections.providerNames.anthropic')}>
      {mode === 'subscription' && status?.method === 'api_key' && (
        <ConnectionLine actions={switchFailed ? actions : undefined}>
          <ConnectionStatus state="connected">
            {t('settings:connections.key.saved')}
          </ConnectionStatus>
        </ConnectionLine>
      )}
      {mode === 'subscription' || (mode === 'current' && subscription) ? (
        <ConnectionSignInRow
          onFailure={() => setSwitchFailed(true)}
          onStart={() => setSwitchFailed(false)}
          key={mode}
          embedded
          anchor={false}
          title={t('settings:connections.providerNames.anthropic')}
          id="anthropic"
          name={t('settings:connections.claude')}
          status={mode === 'subscription' ? undefined : status}
          actions={mode === 'current' ? actions : undefined}
          autoStart={mode === 'subscription'}
          onCancel={() => setMode('current')}
          failureHint={
            status?.method === 'api_key'
              ? t('settings:connections.anthropic.keyStillInUse')
              : undefined
          }
          onRemove={onRemove}
          onRefresh={async () => {
            await onRefresh()
            setMode('current')
          }}
        />
      ) : (
        <ConnectionKeyRow
          key={mode}
          embedded
          anchor={false}
          id="anthropic-key"
          name={t('settings:connections.companyAnthropic')}
          description=""
          help=""
          stored={status?.method === 'api_key'}
          environment={status?.environmentVariable}
          environmentNoteSuffix={t('settings:connections.anthropic.environmentPriority')}
          health={status?.health}
          onRetry={() => window.electronAPI.authRetry('anthropic')}
          helpUrl={provider.helpUrl}
          autoOpen={mode === 'key'}
          beforeField={
            subscription ? (
              <>
                <ConnectionLine>
                  <ConnectionStatus state="connected">
                    {t('settings:connections.signedIn', { name: t('settings:connections.claude') })}
                  </ConnectionStatus>
                </ConnectionLine>
                <p className="connection-key-label">
                  {t('settings:connections.anthropic.keyLabel')}
                </p>
              </>
            ) : undefined
          }
          onCancel={() => setMode('current')}
          rejectedHint={
            subscription ? t('settings:connections.anthropic.subscriptionStillSignedIn') : undefined
          }
          actions={
            mode === 'current' ? (
              <>
                {attention && (
                  <SecondaryButton className="connection-primary" onClick={() => setMode('key')}>
                    {t('settings:connections.key.replace')}
                  </SecondaryButton>
                )}
                {actions}
              </>
            ) : undefined
          }
          onSave={(key, requestId, skipCheck) =>
            window.electronAPI.authSaveApiKey({ id: 'anthropic', key: key, requestId, skipCheck })
          }
          onRemove={onRemove}
          onRefresh={async () => {
            await onRefresh()
            setMode('current')
          }}
        />
      )}
      {help && <p className="connection-help">{help}</p>}
      {error && (
        <p role="alert" className="connection-field-error">
          {t(
            subscription
              ? 'settings:connections.signOutFailed'
              : 'settings:connections.key.removeFailed'
          )}
        </p>
      )}
      {menu && (
        <ContextMenu
          {...menu}
          minWidth={220}
          zIndex={100005}
          label={t('settings:connections.anthropic.change')}
          onClose={closeMenu}
        >
          {subscription ? (
            <>
              {attention && (
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(undefined)
                    setMode('subscription')
                  }}
                >
                  {t('agent:modelFailure.signIn')}
                </button>
              )}
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(undefined)
                  setConfirm('key')
                }}
              >
                {t('settings:connections.anthropic.useKey')}
              </button>
              <div role="separator" className="my-1 border-t border-subtle" />
              <button role="menuitem" onClick={remove}>
                {t('settings:connections.signOut')}
              </button>
            </>
          ) : (
            <>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(undefined)
                  setMode('key')
                }}
              >
                {t('settings:connections.anthropic.replaceKey')}
              </button>
              <button role="menuitem" onClick={remove}>
                {t('settings:connections.key.remove')}
              </button>
              <div role="separator" className="my-1 border-t border-subtle" />
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(undefined)
                  setConfirm('subscription')
                }}
              >
                {t('settings:connections.anthropic.useSubscription')}
              </button>
            </>
          )}
        </ContextMenu>
      )}
      {confirm && (
        <ConfirmDialog
          title={t(
            confirm === 'key'
              ? 'settings:connections.anthropic.keyTitle'
              : 'settings:connections.anthropic.subscriptionTitle'
          )}
          confirmLabel={t(
            confirm === 'key'
              ? 'settings:connections.anthropic.useKeyConfirm'
              : 'settings:connections.anthropic.useSubscriptionConfirm'
          )}
          onCancel={() => {
            setConfirm(undefined)
            win.requestAnimationFrame(() => change.current?.focus())
          }}
          onConfirm={() => {
            setMode(confirm)
            setConfirm(undefined)
          }}
        >
          <p>
            {t(
              confirm === 'key'
                ? 'settings:connections.anthropic.keyBody'
                : 'settings:connections.anthropic.subscriptionBody'
            )}
          </p>
        </ConfirmDialog>
      )}
    </ConnectionRow>
  )
}
