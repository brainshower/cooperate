import { useT } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AppSettings, CodingModelDescriptor } from '../../shared/types'
import {
  POC_VOICE_MODELS,
  resolveVoiceModel,
  voiceProviderLabel,
  voiceThinking,
} from '../voice/voiceModel'
import { useUIStore } from '../stores/uiStore'

const MENU_CARET = '▾'

export function VoiceModelMenu({
  models,
  selected,
  onSelect,
}: {
  models: CodingModelDescriptor[]
  selected: AppSettings['voiceModel']
  onSelect: (model: CodingModelDescriptor) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const chosen = resolveVoiceModel(models, selected)
  const rect = trigger.current?.getBoundingClientRect()
  // Reserve the eight-row menu height plus its bottom margin to keep it on screen.
  const menuTop = Math.max(8, Math.min((rect?.bottom ?? 0) + 4, window.innerHeight - 305))
  useEffect(() => {
    if (!open) return
    const dismiss = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        setOpen(false)
    }
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        e.preventDefault()
        setOpen(false)
        trigger.current?.focus()
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const buttons = [
          ...menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
        ]
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[
          (index + (e.key === 'ArrowDown' ? 1 : buttons.length - 1) + buttons.length) %
            buttons.length
        ]?.focus()
      }
    }
    window.addEventListener('keydown', keys, true)
    document.addEventListener('mousedown', dismiss)
    return () => {
      window.removeEventListener('keydown', keys, true)
      document.removeEventListener('mousedown', dismiss)
    }
  }, [open])
  const option = (
    model: CodingModelDescriptor | undefined,
    info: { label: string; providerLabel: string; median?: string; recommended?: boolean },
    key: string
  ) => {
    const enabled = model && voiceThinking(model).selectable
    const active = chosen?.provider === model?.provider && chosen?.id === model?.id
    return (
      <button
        key={key}
        role="menuitem"
        disabled={!enabled}
        onClick={() => {
          if (model) onSelect(model)
          setOpen(false)
        }}
        className="voice-model-option"
        style={{ background: active ? 'rgb(var(--agent-rgb) / .18)' : undefined }}
      >
        <span className="voice-model-name">{info.label}</span>
        <span className="voice-model-provider">
          {!model
            ? t('settings:voice.modelMenu.notConnected', { provider: info.providerLabel })
            : !enabled
              ? t('settings:voice.modelMenu.cantThink', { provider: info.providerLabel })
              : info.providerLabel}
        </span>
        {info.recommended && (
          <span className="voice-recommended">{t('settings:voice.modelMenu.recommended')}</span>
        )}
        {info.median && (
          <span className="ml-auto text-muted font-mono text-[10px]">{info.median}</span>
        )}
      </button>
    )
  }
  const others = models.filter(
    (m) => !POC_VOICE_MODELS.some((p) => p.provider === m.provider && p.id === m.id)
  )
  return (
    <>
      <button
        ref={trigger}
        className="voice-model-trigger"
        style={{ minWidth: 260 }}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (!models.length)
            useUIStore
              .getState()
              .openSettings({ screen: 'global', section: 'connections', anchor: 'ai-models' })
          else setOpen(!open)
        }}
      >
        <span>
          {chosen?.label ??
            t(
              models.length ? 'settings:voice.modelMenu.choose' : 'settings:voice.modelMenu.connect'
            )}
        </span>
        <span className="text-muted text-[11px]">{voiceProviderLabel(chosen?.provider)}</span>
        <span className="ml-auto text-muted">{MENU_CARET}</span>
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={t('settings:voice.modelMenu.label')}
            className="voice-model-menu"
            style={{
              top: menuTop,
              maxHeight: Math.max(0, window.innerHeight - menuTop - 8),
              left: Math.max(8, Math.min(rect?.left ?? 0, window.innerWidth - 368)),
            }}
          >
            <div className="voice-model-group">{t('settings:voice.modelMenu.tested')}</div>
            {POC_VOICE_MODELS.map((p) =>
              option(
                models.find((m) => m.provider === p.provider && m.id === p.id),
                p,
                p.id
              )
            )}
            <div className="voice-model-separator" />
            <div className="voice-model-group">{t('settings:voice.modelMenu.others')}</div>
            {(all ? others : others.slice(0, 3)).map((m) =>
              option(
                m,
                { label: m.label, providerLabel: voiceProviderLabel(m.provider) },
                `${m.provider}:${m.id}`
              )
            )}
            {!all && others.length > 3 && (
              <button
                className="voice-model-option voice-model-show-all"
                role="menuitem"
                onClick={() => setAll(true)}
              >
                {t('settings:voice.modelMenu.showAll')}
              </button>
            )}
            <div className="voice-model-separator" />
            <button
              className="voice-model-option voice-model-connect"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                useUIStore
                  .getState()
                  .openSettings({ screen: 'global', section: 'connections', anchor: 'ai-models' })
              }}
            >
              {t('settings:voice.modelMenu.connect')}
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
