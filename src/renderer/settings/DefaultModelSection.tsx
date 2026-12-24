import type { ModelOption } from '../../shared/modelOption'
import { useCallback, useRef, useState } from 'react'
import { Sparkle, CaretDown } from '@phosphor-icons/react'
import type { CateAgentModelRef } from '../../shared/types'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { SettingRow } from './SettingsComponents'
import { AnchoredModelPicker, ModelLabel } from '../../agent/renderer/ModelPicker'
import { saveDefaultModel } from '../../agent/renderer/codingModelPrefs'

export function DefaultModelSection({
  models,
  loaded = true,
  disabled = false,
}: {
  models: ModelOption[]
  /** False until the first model list arrives; the button keeps its saved label meanwhile. */
  loaded?: boolean
  disabled?: boolean
}) {
  const t = useT()
  const current = useSettingsStore((state) => state.agentDefaultModel)
  const [open, setOpen] = useState(false)

  const handlePick = useCallback((m: { provider: string; model: string } | null) => {
    if (!m) {
      saveDefaultModel(null)
    } else {
      const next: CateAgentModelRef = { provider: m.provider, model: m.model }
      saveDefaultModel(next)
    }
    setOpen(false)
  }, [])

  return (
    <ModelPrefRow
      label={t('settings:ai.defaultModel.label')}
      sublabel={t('settings:ai.defaultModelDescription')}
      models={models}
      loaded={loaded}
      disabled={disabled}
      current={current}
      open={open}
      setOpen={setOpen}
      onPick={handlePick}
      noneLabel={t('settings:ai.defaultModel.none')}
    />
  )
}

export function ModelPrefRow({
  anchor = 'default-model',
  noneDescription,
  label,
  sublabel,
  models,
  current,
  open,
  setOpen,
  onPick,
  noneLabel,
  loaded,
  disabled = false,
}: {
  anchor?: string
  noneDescription?: string
  label: string
  sublabel?: string
  models: ModelOption[]
  current: CateAgentModelRef | null
  open: boolean
  setOpen: (v: boolean | ((prev: boolean) => boolean)) => void
  onPick: (m: { provider: string; model: string } | null) => void
  noneLabel: string
  loaded: boolean
  disabled?: boolean
}) {
  const t = useT()
  const trigger = useRef<HTMLButtonElement>(null)
  const timeline = anchor === 'timeline-model'
  const selected = current && models.find(m => m.provider === current.provider && m.model === current.model)
  const fallback = timeline
    ? current && loaded && !selected
      ? t('settings:ai.timelineModel.unavailable', { name: current.model })
      : current?.model ?? noneLabel
    : disabled ? noneLabel : models.length || !loaded
      ? current?.model ?? noneLabel
      : t('agent:modelPicker.connectModel')
  return (
    <SettingRow
      anchor={anchor}
      label={label}
      labelContent={timeline && disabled ? <span className="text-muted">{label}</span> : undefined}
      description={sublabel}
    >
      <div className="relative flex-shrink-0 ml-4">
        <button
          ref={trigger}
          style={{ minWidth: disabled && !timeline ? 220 : 290, height: 32 }}
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          className="w-52 flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-hover border border-strong text-[13px] text-primary hover:bg-hover-strong focus:outline-none focus:border-agent-light/50 disabled:opacity-40 disabled:cursor-default"
        >
          <Sparkle size={12} className="text-agent-light shrink-0" />
          <span className="truncate flex-1 text-left">
            <ModelLabel
              model={disabled && !timeline ? undefined : selected ?? undefined}
              fallback={fallback}
            />
          </span>
          <CaretDown size={10} className="text-muted shrink-0" />
        </button>
        {open && !disabled && (
          <AnchoredModelPicker
            triggerRef={trigger}
            width={330}
            maxHeight={520}
            models={models}
            selected={current}
            onPick={onPick}
            onClose={() => setOpen(false)}
            className="w-full p-1.5 rounded-[10px]"
            allowNone
            noneLabel={noneLabel}
            noneDescription={noneDescription ?? t('settings:ai.defaultModel.firstAvailableDescription')}
          />
        )}
      </div>
    </SettingRow>
  )
}
