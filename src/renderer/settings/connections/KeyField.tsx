import { useLayoutEffect, useRef } from 'react'
import { Eye, EyeSlash, WarningCircle } from '@phosphor-icons/react'
import { useT } from '../../i18n'
import { SecondaryButton, TextInput } from '../SettingsComponents'
import { ConnectionLine, ConnectionStatus } from './ConnectionRow'

export type KeyFieldState = 'idle' | 'saving' | 'rejected' | 'unreachable' | 'failed'
export function KeyField({
  name,
  token,
  value,
  visible,
  state,
  helpUrl,
  onChange,
  onVisible,
  onSave,
  onCancel,
  rejectedHint,
  caption,
}: {
  name: string
  token: boolean
  value: string
  visible: boolean
  state: KeyFieldState
  helpUrl?: string
  onChange: (value: string) => void
  onVisible: () => void
  onSave: (skipCheck?: boolean) => void
  onCancel: () => void
  rejectedHint?: string
  /** In place of the shipped "Saved in … for all your workspaces." (the server key field). */
  caption?: string
}) {
  const t = useT()
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const selector =
      state === 'saving'
        ? '.connection-ghost'
        : state === 'unreachable'
          ? '.connection-primary'
          : 'input'
    root.current?.querySelector<HTMLElement>(selector)?.focus()
  }, [state])
  return (
    <div
      ref={root}
      className="connection-key-form"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      {state === 'saving' ? (
        <ConnectionLine
          actions={
            <SecondaryButton className="connection-ghost" onClick={onCancel}>
              {t('settings:common.cancel')}
            </SecondaryButton>
          }
        >
          <ConnectionStatus state="busy">{t('settings:connections.key.saving')}</ConnectionStatus>
        </ConnectionLine>
      ) : (
        <>
          <div className="connection-field-line">
            <div className="connection-field-group">
              <div className="connection-key-input">
                <TextInput
                  ariaLabel={t(
                    token
                      ? 'settings:connections.token.inputLabel'
                      : 'settings:connections.key.inputLabel',
                    { company: name }
                  )}
                  type={visible ? 'text' : 'password'}
                  value={value}
                  placeholder={t(
                    token
                      ? 'settings:connections.token.pastePlaceholder'
                      : 'settings:connections.key.pastePlaceholder',
                    { company: name }
                  )}
                  onChange={onChange}
                  invalid={state === 'rejected'}
                  layoutClassName="w-full"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      onSave()
                    }
                  }}
                />
                <button
                  type="button"
                  aria-label={t(
                    visible ? 'settings:connections.key.hide' : 'settings:connections.key.show'
                  )}
                  onClick={onVisible}
                >
                  {visible ? <EyeSlash size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {state !== 'unreachable' && (
                <SecondaryButton
                  className="connection-primary"
                  onClick={() => onSave()}
                  disabled={!value.trim()}
                >
                  {t('settings:common.save')}
                </SecondaryButton>
              )}
              <SecondaryButton className="connection-ghost" onClick={onCancel}>
                {t('settings:common.cancel')}
              </SecondaryButton>
            </div>
            {helpUrl && (
              <button
                className="connection-link"
                onClick={() => void window.electronAPI.openExternalUrl(helpUrl)}
              >
                {t(token ? 'settings:connections.token.get' : 'settings:connections.key.get')}
              </button>
            )}
          </div>
          {state === 'rejected' && (
            <p role="alert" className="connection-field-error">
              {t('settings:connections.key.rejected')}
              {rejectedHint && <> {rejectedHint}</>}
            </p>
          )}
          {state === 'unreachable' && (
            <ConnectionLine
              actions={
                <>
                  <SecondaryButton onClick={() => onSave(true)}>
                    {t('settings:connections.key.saveAnyway')}
                  </SecondaryButton>
                  <SecondaryButton className="connection-primary" onClick={() => onSave()}>
                    {t('settings:connections.retry')}
                  </SecondaryButton>
                </>
              }
            >
              <span className="connection-unreachable">
                <WarningCircle size={14} aria-hidden />
                {t('settings:connections.key.checkUnavailable', { company: name })}
              </span>
            </ConnectionLine>
          )}
          <p className="connection-caption">{caption ?? t('settings:connections.key.caption')}</p>
        </>
      )}
    </div>
  )
}
