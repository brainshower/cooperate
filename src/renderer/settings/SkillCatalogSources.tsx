import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { SettingsLink } from './SettingsLink'
import { skillsError, skillsFailure } from './skillsError'
import { useEffect, useState } from 'react'
import { Trash } from '@phosphor-icons/react'
import type { SkillSource } from '../../shared/skills'
import { TextInput, SecondaryButton } from './SettingsComponents'
import { Tooltip } from '../ui/Tooltip'
export function SkillCatalogSources() {
  const t = useT()
  const [sources, setSources] = useState<SkillSource[]>([])
  const [repo, setRepo] = useState('')
  const [error, setError] = useState('')
  const [limited, setLimited] = useState(false)
  const refresh = async () => {
    setSources(await window.electronAPI.skillsListSources())
  }
  useEffect(() => {
    void refresh().catch(() => {})
  }, [])
  const add = async () => {
    setLimited(false)
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo.trim())) {
      setError(t('settings:ai.skills.sources.invalidRepo'))
      return
    }
    if (
      sources.some((source) => source.repo.toLocaleLowerCase() === repo.trim().toLocaleLowerCase())
    ) {
      setError(t('settings:ai.skills.sources.duplicate'))
      return
    }
    try {
      const result = await window.electronAPI.skillsAddSource(repo.trim())
      if (!result.ok) throw skillsFailure(result)
      setRepo('')
      setError('')
      await refresh()
    } catch (e) {
      const detail =
        e instanceof Error && typeof (e as Error & { detail?: unknown }).detail === 'string'
          ? (e as Error & { detail: string }).detail
          : skillsError(e)
      // Main reports a rate limit by name (from GitHub's 429, or a 403 carrying its
      // rate-limit headers or body). Any other 403 means the repo refused access.
      const rateLimited = /GitHub rate limit/i.test(detail)
      const withToken = /GitHub rate limit with token/i.test(detail)
      // With a token saved there is nothing to change in Connections, so no button.
      setLimited(rateLimited && !withToken)
      setError(
        t(
          rateLimited
            ? withToken
              ? 'settings:ai.skills.sources.rateLimitedWithToken'
              : 'settings:ai.skills.sources.rateLimited'
            : /GitHub 404/.test(detail)
              ? 'settings:ai.skills.sources.notFound'
              : /GitHub 40[13]/.test(detail)
                ? 'settings:ai.skills.sources.refused'
                : 'settings:ai.skills.sources.failed'
        )
      )
    }
  }
  return (
    <section className="skills-block">
      <div className="skills-header">
        <h4>{t('settings:ai.skills.sources.title')}</h4>
      </div>
      <p className="skills-intro">
        <Trans
          ns="settings"
          i18nKey="ai.skills.sources.intro"
          components={{ target: <SettingsLink section="connections" anchor="github" /> }}
        />
      </p>
      <div className="skills-sources-body">
        {sources.length > 0 && (
          <div className="skills-list">
        {sources.map((s) => (
          <div className="skills-folder" key={s.id}>
            <code>{s.repo}</code>
            <span className="flex-1" />
            <Tooltip label={t('settings:ai.skills.sources.remove')}>
              <button
                className="skill-hover-button"
                aria-label={t('settings:ai.skills.sources.removeRepo', { repo: s.repo })}
                onClick={() =>
                  void window.electronAPI
                    .skillsRemoveSource(s.id)
                    .then(refresh)
                    .catch((e) => setError(skillsError(e)))
                }
              >
                <Trash size={12} />
              </button>
            </Tooltip>
          </div>
        ))}
          </div>
        )}
        <div className="skills-sources-add">
          <TextInput
            layoutClassName="w-[220px] max-w-full px-[11px]"
            value={repo}
            invalid={!!error}
            onChange={setRepo}
            placeholder={t('settings:ai.skills.sources.repoPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void add()
            }}
          />
          <SecondaryButton onClick={() => void add()}>
            {t('settings:ai.skills.sources.add')}
          </SecondaryButton>
        </div>
        {error && (
          <div role="alert" className="skills-source-error text-[13px] text-status-failed">
            {error}{' '}
            {limited && (
              <SettingsLink section="connections" anchor="github">
                {t('settings:ai.skills.sources.openConnections')}
              </SettingsLink>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
