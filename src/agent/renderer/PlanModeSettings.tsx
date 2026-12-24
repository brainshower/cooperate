import { CheckCircle } from '@phosphor-icons/react'
import { t } from '../../shared/i18n'
import { useT } from '../../renderer/i18n'

export type PlanExploreAgentCount = 0 | 1 | 2 | 3 | 4

export interface PlanModeConfig {
  exploreAgents: PlanExploreAgentCount
}

export const DEFAULT_PLAN_MODE_CONFIG: PlanModeConfig = { exploreAgents: 2 }

/** Commands consumed by the bundled cate-plan-mode extension. */
export const planModeEnableCommand = (config: PlanModeConfig): string =>
  `/plan explorers=${config.exploreAgents}`

export const planModeUpdateCommand = (config: PlanModeConfig): string =>
  `/plan-config explorers=${config.exploreAgents}`

export const planModeSummary = (config: PlanModeConfig): string =>
  config.exploreAgents === 0
    ? t('settings:ai.planMode.mainOnly.summary')
    : t('settings:ai.planMode.scouts', { count: config.exploreAgents })

const EXPLORE_OPTIONS: PlanExploreAgentCount[] = [0, 1, 2, 3, 4]

/** Compact content for the composer-anchored Plan mode popover. */
export function PlanModeSettings({
  config,
  onChange,
}: {
  config: PlanModeConfig
  onChange: (config: PlanModeConfig) => void
}) {
  const t = useT()
  return (
    <div data-plan-mode-settings className="text-[11px]">
      <div className="mb-1.5 text-[10px] text-muted">{t('settings:ai.planMode.heading')}</div>
      <div className="overflow-hidden rounded-md border border-subtle bg-surface-2 divide-y divide-subtle">
        {EXPLORE_OPTIONS.map((value) => {
          const selected = config.exploreAgents === value
          return (
            <button
              key={value}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange({ exploreAgents: value })}
              className={`flex h-6 w-full items-center gap-1.5 px-2 text-left text-[10px] transition-colors ${
                selected ? 'text-primary bg-hover' : 'text-secondary hover:text-primary hover:bg-hover'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{value === 0
                  ? t('settings:ai.planMode.mainOnly.label')
                  : t('settings:ai.planMode.scouts', { count: value })}
              </span>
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
