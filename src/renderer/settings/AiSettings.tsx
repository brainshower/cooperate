import { toModelOption, type ModelOption } from '../../shared/modelOption'
import { SettingsGroup } from './SettingsGroup'
import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
import { DefaultModelSection, ModelPrefRow } from './DefaultModelSection'
import { SettingsNotice } from './SettingsNotice'
import { SettingRow, Toggle, Segmented, SecondaryButton } from './SettingsComponents'
import { SkillsSettings } from './SkillsSettings'
import { SearchSettings } from './SearchSettings'
export function AiSettings() {
  const t = useT()
  const store = useSettingsStore()
  const [loaded, setLoaded] = useState(false)
  const [hasConnection, setHasConnection] = useState(false)
  const [models, setModels] = useState<ModelOption[]>([])
  const [timelineOpen, setTimelineOpen] = useState(false)
  const defaultRef = store.agentDefaultModel
  const defaultModel = defaultRef
    ? models.find(m => m.provider === defaultRef.provider && m.model === defaultRef.model)
    : models[0]
  const defaultName = defaultModel?.label?.split(' · ')[0] ?? defaultRef?.model ?? t('settings:ai.defaultModel.none')
  useEffect(() => {
    const refresh = () => {
      void Promise.all([
        window.electronAPI.agentListModels(),
        window.electronAPI.authStatus(),
      ]).then(([list, statuses]) => {
        setModels(list.map(toModelOption))
        setHasConnection(statuses.some((status) => status.connected))
        setLoaded(true)
      })
    }
    refresh()
    return window.electronAPI.onAuthChanged(refresh)
  }, [])
  return (
    <div>
      {loaded && !models.length && (
        <SettingsNotice
          tone={hasConnection ? 'neutral' : 'warning'}
          action={
            !hasConnection ? (
              <SecondaryButton
                onClick={() =>
                  useUIStore
                    .getState()
                    .openSettings({ screen: 'global', section: 'connections', anchor: 'ai-models' })
                }
              >
                {t('settings:connections.setup')}
              </SecondaryButton>
            ) : undefined
          }
        >
          {t(hasConnection ? 'settings:ai.noModels' : 'settings:ai.noConnection')}
        </SettingsNotice>
      )}
      <div className="border-t border-subtle">
        <DefaultModelSection
          models={models}
          loaded={loaded}
          disabled={loaded && hasConnection && !models.length}
        />
      </div>
      <h4 className="settings-subheading">{t('settings:ai.chat')}</h4>
      <div className="border-t border-subtle">
        <SettingRow
          label={t('settings:ai.collapseWork.label')}
          description={t('settings:ai.collapseWork.description')}
        >
          <Toggle
            label={t('settings:ai.collapseWork.label')}
            checked={store.agentCollapseFinishedWork}
            onChange={(v) => store.setSetting('agentCollapseFinishedWork', v)}
          />
        </SettingRow>
        <SettingRow label={t('settings:ai.details.label')} description={t('settings:ai.details.description')}>
          <Segmented
            label={t('settings:ai.details.label')}
            value={store.agentDetailsDefault}
            options={(['hidden', 'shown'] as const).map(value => ({
              value, label: t(`agent:view.details.${value}`),
            }))}
            onChange={value => store.setSetting('agentDetailsDefault', value as typeof store.agentDetailsDefault)}
          />
        </SettingRow>
        <SettingRow label={t('settings:ai.width.label')} description={t('settings:ai.width.description')}>
          <Segmented
            label={t('settings:ai.width.label')}
            value={store.agentTextWidth}
            options={(['narrow', 'medium', 'wide'] as const).map(value => ({
              value, label: t(`agent:view.width.${value}`),
            }))}
            onChange={value => store.setSetting('agentTextWidth', value as typeof store.agentTextWidth)}
          />
        </SettingRow>
      </div>
      <h4 className="settings-subheading">{t('settings:ai.timeline.heading')}</h4>
      <div className="border-t border-subtle">
        <SettingRow label={t('settings:ai.timeline.label')} description={t('settings:ai.timeline.description')}>
          <Toggle
            label={t('settings:ai.timeline.label')}
            checked={store.agentTimeline}
            onChange={value => {
              setTimelineOpen(false)
              store.setSetting('agentTimeline', value)
            }}
          />
        </SettingRow>
        <ModelPrefRow
          anchor="timeline-model"
          label={t('settings:ai.timelineModel.label')}
          sublabel={t('settings:ai.timelineModel.description')}
          models={models}
          loaded={loaded}
          current={store.agentTimelineModel}
          disabled={!store.agentTimeline}
          open={timelineOpen}
          setOpen={setTimelineOpen}
          onPick={choice => {
            store.setSetting('agentTimelineModel', choice && { provider: choice.provider, model: choice.model })
            setTimelineOpen(false)
          }}
          noneLabel={t('settings:ai.timelineModel.default', { name: defaultName })}
          noneDescription={t('settings:ai.timelineModel.follows')}
        />
      </div>
      <SettingsGroup anchor="web-search">
        <h4 className="settings-subheading">{t('settings:connections.webSearch')}</h4>
        <div className="border-t border-subtle">
          <SearchSettings />
        </div>
      </SettingsGroup>
      <SettingsGroup anchor="global-skills">
        <SkillsSettings scope="global" />
      </SettingsGroup>
    </div>
  )
}
