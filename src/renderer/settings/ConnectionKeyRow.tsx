import { Trans } from 'react-i18next'
import { CircleNotch, WarningCircle } from '@phosphor-icons/react'
import { useSettingsSearch, settingsAnchorMatches } from './SettingsSearchContext'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { KeySaveResult } from '../../shared/types'
import { messageText } from '../../shared/i18n'
import type { MessageRef } from '../../shared/i18n'
import { useT } from '../i18n'
import { useHostWindow } from '../lib/hostWindow'
import { SecondaryButton, highlightSettingsText } from './SettingsComponents'
import { ConnectionLine, ConnectionRow, ConnectionStatus } from './connections/ConnectionRow'
import { KeyField, type KeyFieldState } from './connections/KeyField'

export function ConnectionKeyRow({
  id,
  name,
  description,
  stored,
  environment,
  health,
  helpUrl,
  onSave,
  onRemove,
  onRefresh,
  children,
  autoOpen = false,
  actions,
  onRetry,
  onCancel,
  rejectedHint,
  token = false,
  anchor = true,
  embedded = false,
  methodLabel,
  beforeField,
  help,
  rejectedStatus,
  environmentNoteSuffix,
}: {
  anchor?: boolean
  token?: boolean
  id: string
  name: string
  description: string
  stored: boolean
  environment?: string
  health?: 'ok' | 'needsAttention' | 'unreachable'
  helpUrl?: string
  onSave: (key: string, requestId: string, skipCheck: boolean) => Promise<KeySaveResult>
  onRemove: () => Promise<void>
  onRefresh: () => Promise<void>
  children?: ReactNode
  autoOpen?: boolean
  actions?: ReactNode
  onRetry?: () => Promise<void>
  onCancel?: () => void
  rejectedHint?: string
  embedded?: boolean
  methodLabel?: string
  beforeField?: ReactNode
  help?: ReactNode
  rejectedStatus?: string
  environmentNoteSuffix?: string
}) {
  const search = useSettingsSearch()
  const t = useT()
  const company = token ? t('settings:connections.github') : name
  const { doc, win } = useHostWindow()
  const [editing, setEditing] = useState(autoOpen)
  const [draft, setDraft] = useState('')
  const [visible, setVisible] = useState(false)
  const [state, setState] = useState<KeyFieldState>('idle')
  const [failure, setFailure] = useState<MessageRef>()
  const [retrying, setRetrying] = useState(false)
  const request = useRef<string>()
  const root = useRef<HTMLDivElement>(null)
  useEffect(
    () => () => {
      if (request.current) void window.electronAPI.keyCheckCancel({ requestId: request.current })
    },
    []
  )
  const focusAction = () =>
    win.requestAnimationFrame(() => {
      if (!doc.querySelector('[data-confirm-dialog]'))
        root.current?.querySelector<HTMLButtonElement>('button')?.focus()
    })
  const cancel = () => {
    if (request.current) void window.electronAPI.keyCheckCancel({ requestId: request.current })
    request.current = undefined
    setEditing(false)
    setDraft('')
    setVisible(false)
    setState('idle')
    onCancel?.()
    focusAction()
  }
  const save = async (skipCheck = false) => {
    if (!draft.trim() || request.current) return
    const requestId = crypto.randomUUID()
    request.current = requestId
    setFailure(undefined)
    setState('saving')
    setVisible(false)
    try {
      const result = await onSave(draft.trim(), requestId, skipCheck)
      if (request.current !== requestId) return
      request.current = undefined
      if (!('result' in result)) {
        setFailure(result.messageRef)
        setState('failed')
        return
      }
      if (result.result === 'saved') {
        cancel()
        await onRefresh()
        focusAction()
      } else if (result.result === 'cancelled') cancel()
      else setState(result.result)
    } catch {
      if (request.current === requestId) {
        request.current = undefined
        setState('failed')
      }
    }
  }
  const retry = async () => {
    if (!onRetry || retrying) return
    setRetrying(true)
    try {
      await onRetry()
      await onRefresh()
    } catch {
      setState('failed')
    } finally {
      setRetrying(false)
    }
  }
  const open = () => {
    setDraft('')
    setState('idle')
    setEditing(true)
  }
  if (!settingsAnchorMatches(id === 'anthropic-key' ? 'anthropic' : id, search)) return null
  const rejected = health === 'needsAttention'
  const unreachable = health === 'unreachable'
  const mark = rejected
    ? 'attention'
    : unreachable
      ? 'unreachable'
      : stored || environment
        ? 'connected'
        : 'missing'
  const status =
    rejected && rejectedStatus
      ? rejectedStatus
      : t(
          rejected
            ? token
              ? 'settings:connections.token.rejected'
              : 'settings:connections.key.notAccepted'
            : unreachable && !methodLabel && id !== 'anthropic-key'
              ? 'settings:connections.key.cantReach'
              : stored
                ? token
                  ? 'settings:connections.token.saved'
                  : 'settings:connections.key.saved'
                : environment
                  ? id === 'anthropic-key'
                    ? 'settings:connections.anthropic.environment'
                    : 'settings:connections.key.environment'
                  : token
                    ? 'settings:connections.notSetUp'
                    : 'settings:connections.key.notConnected',
          { company, variable: environment }
        )
  const contents = (
    <div ref={root} className="connection-key-content">
      {editing ? (
        <>
          {beforeField}
          <KeyField
            name={company}
            token={token}
            value={draft}
            visible={visible}
            state={state}
            helpUrl={helpUrl}
            onChange={setDraft}
            onVisible={() => setVisible(!visible)}
            onSave={(skip) => void save(skip)}
            onCancel={cancel}
            rejectedHint={rejectedHint}
          />
        </>
      ) : (
        <>
          <ConnectionLine
            actions={
              actions ?? (
                <>
                  {unreachable && onRetry && !methodLabel ? (
                    <SecondaryButton
                      className="connection-retry"
                      disabled={retrying}
                      onClick={() => void retry()}
                    >
                      {retrying && <CircleNotch size={12} className="animate-spin" aria-hidden />}
                      {t('settings:connections.retry')}
                    </SecondaryButton>
                  ) : (
                    <>
                      <SecondaryButton
                        className={rejected ? 'connection-primary' : ''}
                        onClick={open}
                      >
                        {t(
                          token
                            ? stored
                              ? 'settings:connections.token.replace'
                              : 'settings:connections.token.add'
                            : stored
                              ? 'settings:connections.key.replace'
                              : 'settings:connections.key.add'
                        )}
                      </SecondaryButton>
                      {stored && (
                        <SecondaryButton
                          className="connection-danger"
                          onClick={() => {
                            void onRemove()
                              .then(async () => {
                                await onRefresh()
                                focusAction()
                              })
                              .catch(() => {
                                setFailure({ key: 'settings:connections.key.removeFailed' })
                                setState('failed')
                              })
                          }}
                        >
                          {t(
                            token
                              ? 'settings:connections.token.remove'
                              : 'settings:connections.key.remove'
                          )}
                        </SecondaryButton>
                      )}
                      {!stored && !environment && helpUrl && (
                        <button
                          className="connection-link"
                          onClick={() => void window.electronAPI.openExternalUrl(helpUrl)}
                        >
                          {t(
                            token
                              ? 'settings:connections.token.get'
                              : 'settings:connections.key.get'
                          )}
                        </button>
                      )}
                    </>
                  )}
                </>
              )
            }
          >
            <ConnectionStatus state={mark}>
              {methodLabel && (
                <>
                  <strong className="connection-method">{methodLabel}</strong>
                  {t('settings:connections.methodSeparator')}
                </>
              )}
              {environment && !stored && id !== 'anthropic-key' ? (
                <Trans
                  ns="settings"
                  i18nKey="connections.key.environmentRich"
                  values={{ variable: environment }}
                  components={{ code: <code /> }}
                />
              ) : (
                status
              )}
            </ConnectionStatus>
          </ConnectionLine>
        </>
      )}
      {!editing && unreachable && (id === 'anthropic-key' || methodLabel) && (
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
      {environment && (
        <p className={stored ? 'connection-priority' : 'connection-help'}>
          {stored ? (
            t('settings:connections.key.environmentFallback')
          ) : (
            <Trans
              ns="settings"
              i18nKey="connections.key.environmentNoteRich"
              values={{ variable: environment }}
              components={{ code: <code /> }}
            />
          )}
          {!stored && environmentNoteSuffix && <> {environmentNoteSuffix}</>}
        </p>
      )}
      {state === 'failed' && (
        <p role="alert" className="connection-field-error">
          {failure ? messageText(failure) : t('settings:connections.key.saveFailed')}
        </p>
      )}
      {children}
    </div>
  )
  const explanation =
    help ??
    (rejected
      ? token || !helpUrl
        ? t(
            token
              ? 'settings:connections.token.rejectedHelp'
              : 'settings:connections.key.rejectedHelp',
            { company }
          )
        : (
          <Trans
            ns="settings"
            i18nKey="connections.key.rejectedHelpRich"
            values={{ company }}
            components={{
              target: (
                <button
                  className="connection-inline-link"
                  onClick={() => void window.electronAPI.openExternalUrl(helpUrl)}
                />
              ),
            }}
          />
        )
      : unreachable
        ? t('settings:connections.key.unreachableHelp')
        : description)
  return embedded ? (
    <>
      {contents}
      {explanation && <div className="connection-help">{explanation}</div>}
    </>
  ) : (
    <ConnectionRow
      anchor={anchor ? id : undefined}
      name={highlightSettingsText(name, search.query)}
      help={explanation}
    >
      {contents}
    </ConnectionRow>
  )
}
