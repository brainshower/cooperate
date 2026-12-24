import { t, type AppKey } from '../../shared/i18n'
import { useT } from '../../renderer/i18n'
import { CheckCircle } from '@phosphor-icons/react'

export type CanvasModeAccess = 'inspect' | 'existing' | 'create'

export interface CanvasModeConfig {
  access: CanvasModeAccess
}

export const DEFAULT_CANVAS_MODE_CONFIG: CanvasModeConfig = { access: 'create' }

/** Commands consumed by the bundled cate-canvas-mode extension. */
export const canvasModeEnableCommand = (config: CanvasModeConfig): string =>
  `/canvas ${config.access}`

export const canvasModeUpdateCommand = (config: CanvasModeConfig): string =>
  `/canvas-config ${config.access}`

export const canvasModeSummary = (config: CanvasModeConfig): string =>
  config.access === 'inspect'
    ? t('settings:ai.canvasMode.access.inspect.summary')
    : config.access === 'existing'
      ? t('settings:ai.canvasMode.access.existing.summary')
      : t('settings:ai.canvasMode.access.create.summary')

const ACCESS_OPTIONS: { value: CanvasModeAccess; labelKey: AppKey; titleKey: AppKey }[] = [
  {
    value: 'inspect',
    labelKey: 'settings:ai.canvasMode.access.inspect.label',
    titleKey: 'settings:ai.canvasMode.access.inspect.title',
  },
  {
    value: 'existing',
    labelKey: 'settings:ai.canvasMode.access.existing.label',
    titleKey: 'settings:ai.canvasMode.access.existing.title',
  },
  {
    value: 'create',
    labelKey: 'settings:ai.canvasMode.access.create.label',
    titleKey: 'agent:canvasMode.access.create.title',
  },
]

/** Compact content for the composer-anchored Canvas mode popover. */
export function CanvasModeSettings({
  config,
  onChange,
}: {
  config: CanvasModeConfig
  onChange: (config: CanvasModeConfig) => void
}) {
  const t = useT()
  return (
    <div data-canvas-mode-settings className="text-[11px]">
      <div className="mb-1.5 text-[10px] text-muted">{t('settings:ai.canvasMode.heading')}</div>
      <div className="overflow-hidden rounded-md border border-subtle bg-surface-2 divide-y divide-subtle">
        {ACCESS_OPTIONS.map((option) => {
          const selected = config.access === option.value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={selected}
              title={t(option.titleKey)}
              onClick={() => onChange({ access: option.value })}
              className={`flex h-6 w-full items-center gap-1.5 px-2 text-left text-[10px] transition-colors ${
                selected ? 'text-primary bg-hover' : 'text-secondary hover:text-primary hover:bg-hover'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{t(option.labelKey)}</span>
              {selected && (
                <CheckCircle size={10} weight="fill" className="shrink-0 text-agent-light" />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
