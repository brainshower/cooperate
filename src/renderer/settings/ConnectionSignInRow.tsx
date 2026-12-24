import { useSettingsSearch, settingsAnchorMatches } from './SettingsSearchContext'
import { useUIStore } from '../stores/uiStore'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ConnectionRow, ConnectionLine, ConnectionStatus } from './connections/ConnectionRow'
import { SettingsNotice } from './SettingsNotice'
import { CircleNotch, WarningCircle } from '@phosphor-icons/react'
import type { AuthProviderStatus, OAuthFlowEvent } from '../../shared/types'
import { useT } from '../i18n'
import { SecondaryButton, TextInput, highlightSettingsText } from './SettingsComponents'

export function ConnectionSignInRow({
  id,
  name,
  status,
  onRefresh,
  onRemove,
  autoStart = false,
  actions,
  onCancel,
  failureHint,
  title,
  anchor = true,
  embedded = false,
  methodLabel,
  help,
  onFailure,
  onStart,
}: {
  id: string
  name: string
  status?: AuthProviderStatus
  onRefresh: () => Promise<void>
  onRemove: () => Promise<void>
  autoStart?: boolean
  actions?: React.ReactNode
  onCancel?: () => void
  failureHint?: string
  title?: string
  anchor?: boolean
  embedded?: boolean
  methodLabel?: string
  help?: React.ReactNode
  onFailure?: () => void
  onStart?: () => void
}) {
  const search = useSettingsSearch()
  const t = useT()
  const root = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // Which action last failed, so the message names it: a sign-out or a Try again.
  const [actionFailed, setActionFailed] = useState<'signOut' | 'retry'>()
  const [retrying, setRetrying] = useState(false)
  const [event, setEvent] = useState<OAuthFlowEvent>()
  const [url, setUrl] = useState('')
  const [reply, setReply] = useState('')
  const cancelled = useRef(false)
  const generation = useRef(0)
  const [expired, setExpired] = useState(false)
  const connected = useRef(status?.connected)
  connected.current = status?.connected
  useEffect(
    () =>
      window.electronAPI.onAuthOAuthEvent((provider, next) => {
        if (provider !== id || cancelled.current) return
        setEvent(next)
        if (next.type === 'auth') setUrl(next.url)
        if (next.type === 'deviceCode') setUrl(next.verificationUri)
        if (next.type === 'done') {
          setBusy(false)
          setFailed(false)
          void onRefresh()
        }
      }),
    [id, onRefresh]
  )
  useEffect(() => {
    if (!busy || event?.type !== 'deviceCode' || !event.expiresInSeconds) return
    const timer = setTimeout(() => {
      generation.current++
      cancelled.current = true
      setBusy(false)
      setExpired(true)
      setEvent(undefined)
      void window.electronAPI.authOAuthCancel(id)
    }, event.expiresInSeconds * 1000)
    return () => clearTimeout(timer)
  }, [busy, event, id])
  useEffect(() => {
    if (status?.connected) {
      setBusy(false)
      setFailed(false)
    }
  }, [status?.connected])
  const start = async () => {
    onStart?.()
    const ticket = ++generation.current
    cancelled.current = false
    setExpired(false)
    setBusy(true)
    setFailed(false)
    setEvent(undefined)
    setUrl('')
    try {
      const result = await window.electronAPI.authOAuthStart(id)
      if (!cancelled.current && generation.current === ticket) {
        setFailed(!result.ok && !connected.current)
        if (!result.ok && !connected.current) onFailure?.()
        if (result.ok) await onRefresh()
      }
    } catch {
      if (!cancelled.current && generation.current === ticket) {
        setFailed(true)
        onFailure?.()
      }
    } finally {
      if (generation.current === ticket) setBusy(false)
    }
  }
  const target = useUIStore((state) => state.settingsTarget)
  const requestedSignIn =
    target?.screen === 'global' &&
    target.startSignIn &&
    (target.anchor === `${id}-subscription` || target.anchor === id)
  const started = useRef(false)
  useEffect(() => {
    if ((autoStart || requestedSignIn) && !started.current) {
      started.current = true
      void start()
    }
  })
  const cancel = () => {
    generation.current++
    cancelled.current = true
    setBusy(false)
    setEvent(undefined)
    setFailed(false)
    void window.electronAPI.authOAuthCancel(id)
    onCancel?.()
  }
  useLayoutEffect(() => {
    if (busy) root.current?.querySelector<HTMLButtonElement>('.connection-ghost')?.focus()
  }, [busy])
  const retry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      await window.electronAPI.authRetry(id)
      await onRefresh()
    } catch {
      setActionFailed('retry')
    } finally {
      setRetrying(false)
    }
  }
  const prompt =
    event?.type === 'manualCode' || event?.type === 'prompt' || event?.type === 'select'
      ? event
      : undefined
  if (!settingsAnchorMatches(id === 'anthropic' ? id : `${id}-subscription`, search)) return null
  const attention = expired || failed || status?.health === 'needsAttention'
  const state = busy
    ? 'busy'
    : attention
      ? 'attention'
      : status?.health === 'unreachable'
        ? 'unreachable'
        : status?.connected
          ? 'connected'
          : 'missing'
  const statusText = t(
    busy
      ? 'settings:connections.signingIn'
      : expired
        ? 'settings:connections.codeExpired'
        : failed
          ? 'settings:connections.signInFailed'
          : status?.health === 'needsAttention'
            ? 'settings:connections.signInExpired'
            : status?.connected
              ? methodLabel
                ? 'settings:connections.signedInShort'
                : 'settings:connections.signedIn'
              : 'settings:connections.key.notConnected',
    { name }
  )
  const controls = busy ? (
    <>
      {url && id !== 'github-copilot' && (
        <button
          className="connection-link"
          onClick={() => void window.electronAPI.openExternalUrl(url)}
        >
          {t('settings:connections.openAgain')}
        </button>
      )}
      <SecondaryButton className="connection-ghost" onClick={cancel}>
        {t('settings:common.cancel')}
      </SecondaryButton>
    </>
  ) : (
    <>
      {attention && (
        <SecondaryButton className="connection-primary" onClick={() => void start()}>
          {t(
            expired
              ? 'settings:connections.newCode'
              : failed
                ? 'settings:connections.retry'
                : 'agent:modelFailure.signIn'
          )}
        </SecondaryButton>
      )}
      {actions ??
        (status?.connected ? (
          <SecondaryButton
            className="connection-danger"
            onClick={() => void onRemove().catch(() => setActionFailed('signOut'))}
          >
            {t('settings:connections.signOut')}
          </SecondaryButton>
        ) : (
          !attention && (
            <SecondaryButton onClick={() => void start()}>
              {/* Only rows that also offer a key name the subscription in the button. */}
              {id === 'github-copilot'
                ? t('settings:connections.oauth.signIn')
                : t('settings:connections.oauth.signInWith', { provider: name })}
            </SecondaryButton>
          )
        ))}
      {expired && (
        <SecondaryButton className="connection-ghost" onClick={cancel}>
          {t('settings:common.cancel')}
        </SecondaryButton>
      )}
    </>
  )
  const content = (
    <div
      ref={root}
      data-anchor={anchor ? `${id}-subscription` : undefined}
      className="connection-lines"
    >
      {!(failed && failureHint) && (
        <ConnectionLine actions={controls}>
          <ConnectionStatus state={state}>
            {methodLabel && (
              <>
                <strong className="connection-method">{methodLabel}</strong>
                {t('settings:connections.methodSeparator')}
              </>
            )}
            {statusText}
          </ConnectionStatus>
        </ConnectionLine>
      )}
      {status?.connected && status.environmentVariable && (
        <p className="connection-priority">{t('settings:connections.key.environmentFallback')}</p>
      )}
      {status?.health === 'unreachable' && !busy && (
        <ConnectionLine
          actions={
            <SecondaryButton
              className="connection-retry"
              disabled={retrying}
              onClick={() => void retry()}
            >
              {retrying && <CircleNotch size={12} className="animate-spin" aria-hidden />}
              {t('settings:connections.retry')}
            </SecondaryButton>
          }
        >
          <span className="connection-unreachable">
            <WarningCircle size={14} aria-hidden />
            {t('settings:connections.key.cantReach', { company: name })}
          </span>
        </ConnectionLine>
      )}
      {busy && event?.type === 'deviceCode' && (
        <div className="connection-device-code">
          {t('settings:connections.enterCode')} <code className="connection-device-code-value">{event.userCode}</code>
          <SecondaryButton onClick={() => void navigator.clipboard.writeText(event.userCode)}>
            {t('settings:connections.copyCode')}
          </SecondaryButton>
          {url && (
            <button
              className="connection-link"
              onClick={() => void window.electronAPI.openExternalUrl(url)}
            >
              {t('settings:connections.openPageAgain')}
            </button>
          )}
        </div>
      )}
      {busy && prompt && (
        <div>
          {prompt.type === 'select' ? (
            prompt.options.map((option) => (
              <SecondaryButton
                key={option.id}
                onClick={() =>
                  void window.electronAPI.authOAuthPromptReply(prompt.promptId, option.id)
                }
              >
                {option.label}
              </SecondaryButton>
            ))
          ) : (
            <div className="flex gap-2">
              <TextInput
                ariaLabel={t('settings:connections.oauth.manualCode')}
                value={reply}
                onChange={setReply}
                onKeyDown={(e) => {
                  if (e.key === 'Enter')
                    void window.electronAPI.authOAuthPromptReply(prompt.promptId, reply)
                }}
              />
              <SecondaryButton
                onClick={() => void window.electronAPI.authOAuthPromptReply(prompt.promptId, reply)}
              >
                {t('settings:connections.oauth.submit')}
              </SecondaryButton>
            </div>
          )}
        </div>
      )}
      {actionFailed && (
        <p role="alert" className="connection-field-error">
          {t(
            actionFailed === 'signOut'
              ? 'settings:connections.signOutFailed'
              : 'settings:connections.key.saveFailed'
          )}
        </p>
      )}
      {failed && failureHint && (
        <SettingsNotice tone="warning" className="connection-switch-warning">
          {t('settings:connections.signInFailed')} {failureHint}{' '}
          <button className="connection-link" onClick={() => void start()}>
            {t('settings:connections.retry')}
          </button>
        </SettingsNotice>
      )}
    </div>
  )
  return embedded ? (
    content
  ) : (
    <ConnectionRow
      name={highlightSettingsText(
        title ?? t('settings:connections.subscription', { name }),
        search.query
      )}
      help={help ?? (id === 'github-copilot' ? t('settings:connections.copilotHelp') : undefined)}
    >
      {content}
    </ConnectionRow>
  )
}
