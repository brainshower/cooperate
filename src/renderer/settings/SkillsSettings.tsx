import { Fragment } from 'react'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { useContext } from 'react'
import { SettingsWorkspaceContext } from './SettingsWorkspaceContext'
import { SettingsLink } from './SettingsLink'
import { skillsError, skillsFailure } from './skillsError'
import { slugifySkillName } from '../../shared/skills'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  CheckedSkill,
  SkillEntry,
  SkillsMutation,
  SkillsReply,
  SkillsScope,
  SkillsSnapshot,
} from '../../shared/skills'
import {
  emptySkillsConfig,
  skillKey,
  skillPath,
  skillWinners,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
import { parseLocator } from '../../shared/runtimeLocator'
import { SecondaryButton } from './SettingsComponents'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { SkillRow, SkillNote } from './SkillRow'
import { SkillFolders } from './SkillFolders'
import { SkillCatalogSources } from './SkillCatalogSources'
import { skillsKey } from './skillsText'
import { BrowseCatalog } from './BrowseCatalog'
import { SKILLS_CATALOG_ENABLED } from '../../shared/skillsCatalogSwitch'
import './skillsSettings.css'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'

function Block({
  title,
  hint,
  actions,
  children,
  intro,
}: {
  title: string
  hint?: string
  actions?: ReactNode
  children: ReactNode
  intro?: ReactNode
}) {
  const hintText = hint ? ` · ${hint}` : ''
  return (
    <section className="skills-block">
      <div className="skills-header">
        <h4>
          {title}
          {hint && <span className="skills-hint">{hintText}</span>}
        </h4>
        {actions && <div className="skills-actions">{actions}</div>}
      </div>
      {intro && <p className="skills-intro">{intro}</p>}
      {children}
    </section>
  )
}
const empty = (): SkillsSnapshot => ({
  config: emptySkillsConfig(),
  result: null,
  home: '',
  agents: [],
})
export function SkillsSettings({
  scope: tab = 'global',
  workspaceId,
}: {
  scope?: 'global' | 'workspace'
  workspaceId?: string
}) {
  const t = useT()
  const selectedWorkspace = useContext(SettingsWorkspaceContext)
  const workspaces = useAppStore((s) => s.workspaces)
  const activeWorkspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const contextId = workspaceId ?? selectedWorkspace?.id ?? activeWorkspaceId
  const workspace = workspaces.find((w) => w.id === contextId)
  const root = workspace?.rootPath ?? ''
  const parsed = parseLocator(root)
  const remote = tab === 'workspace' && parsed.runtimeId !== 'local'
  const machine =
    workspace?.connection?.kind === 'server'
      ? workspace.connection.host
      : workspace?.connection?.kind === 'wsl'
        ? workspace.connection.distro
        : parsed.runtimeId
  const scope = useMemo<SkillsScope>(
    () => ({ scope: tab, cwd: root, workspaceId: workspace?.id }),
    [tab, root, workspace?.id]
  )
  const [snapshot, setSnapshot] = useState<SkillsSnapshot>(empty)
  const [checking, setChecking] = useState(true)
  const [failure, setFailure] = useState('')
  const [expanded, setExpanded] = useState('')
  const [catalog, setCatalog] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const retries = useRef(new Map<string, () => void>())
  const request = useRef(0)
  const cache = useRef(new Map<string, SkillsSnapshot>())
  const scopeKey = tab === 'global' ? 'global' : root
  const apply = useCallback(
    (value: SkillsSnapshot) => {
      if (value.result && !value.result.ok) {
        setFailure(
          value.result.reason === 'unreachable'
            ? t(skillsKey(tab, 'errors.unreachable'), { machine })
            : t(skillsKey(tab, 'errors.checkFailed'))
        )
        return
      }
      setFailure('')
      setSnapshot(value)
      cache.current.set(scopeKey, value)
    },
    [scopeKey, machine, t, tab]
  )
  const scan = useCallback(async () => {
    if (scope.scope === 'workspace' && !scope.cwd) return
    const ticket = ++request.current
    setChecking(true)
    try {
      const result = await window.electronAPI.skillsScopeCheck(scope)
      if (ticket !== request.current) return
      if (!result.ok) throw skillsFailure(result)
      apply(result.value)
    } catch {
      if (ticket === request.current) setFailure(t(skillsKey(tab, 'errors.checkFailed')))
    } finally {
      if (ticket === request.current) setChecking(false)
    }
  }, [scope, apply, t, tab])
  useEffect(() => {
    const counter = request
    setSnapshot(cache.current.get(scopeKey) ?? empty())
    setFailure('')
    setErrors({})
    setExpanded('')
    setCatalog(false)
    void scan()
    return () => {
      counter.current++
    }
  }, [scopeKey, scan])
  useEffect(() => {
    const refreshGlobal = window.electronAPI.onSkillsConfigChanged?.(() => {
      void scan()
    })
    const refreshWorkspace = window.electronAPI.onWorkspaceConfigChanged?.((event) => {
      if (tab === 'workspace' && event.workspaceId === workspaceId) void scan()
    })
    return () => {
      refreshGlobal?.()
      refreshWorkspace?.()
    }
  }, [scan, tab, workspaceId])
  const run = async (
    file: string,
    action: () => Promise<SkillsReply<SkillsSnapshot>>,
    optimistic?: () => void
  ) => {
    const before = snapshot
    const ticket = ++request.current
    optimistic?.()
    retries.current.set(file, () => void run(file, action, optimistic))
    try {
      const result = await action()
      if (ticket !== request.current) return
      if (!result.ok) throw skillsFailure(result)
      apply(result.value)
      setErrors((e) => ({ ...e, [file]: '' }))
      retries.current.delete(file)
    } catch (e) {
      if (ticket === request.current) {
        setSnapshot(before)
        setErrors((old) => ({
          ...old,
          [file]: t(skillsKey(tab, 'errors.applyFailed'), { error: skillsError(e) }),
        }))
      }
    }
  }
  const skills = snapshot.result?.ok ? snapshot.result.skills : []
  const ws = snapshot.config.workspaces[root] ?? workspaceSkillsConfig()
  const config = tab === 'global' ? snapshot.config.global : ws
  const sorted = (rows: CheckedSkill[]) =>
    [...rows].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  const mutate = (skill: CheckedSkill, change: SkillsMutation) =>
    void run(
      skill.filePath,
      () => window.electronAPI.skillsScopeChange(scope, change),
      () => {
        if (!snapshot.result?.ok) return
        if (change.type === 'available') {
          setSnapshot({
            ...snapshot,
            config: {
              ...snapshot.config,
              workspaces: {
                ...snapshot.config.workspaces,
                [root]: {
                  ...ws,
                  availableTo: {
                    ...ws.availableTo,
                    [skillKey(skill.filePath, parsed.path)]: change.targets,
                  },
                },
              },
            },
            result: {
              ...snapshot.result,
              skills: skillWinners(
                skills.map((s) =>
                  s.filePath === skill.filePath ? { ...s, availableTo: change.targets } : s
                )
              ),
            },
          })
          return
        }
        if (change.type !== 'switch') return
        setSnapshot({
          ...snapshot,
          result: {
            ...snapshot.result,
            skills: skillWinners(
              skills.map((s) =>
                s.filePath === skill.filePath ? { ...s, enabled: change.enabled } : s
              )
            ),
          },
        })
      }
    )
  const [readExtensionSkill,setReadExtensionSkill] = useState<{path:string;text:string}|null>(null)
  const fileAction = async (skill: CheckedSkill, action: 'open' | 'reveal' | 'update') => {
    if (action === 'update') {
      const record = config.catalog.find(
        (r) =>
          skill.filePath ===
          skillPath(
            `${tab === 'workspace' ? `${PROJECT_AGENT_DIR}/skills` : '.agents/skills'}/${slugifySkillName(r.name)}/SKILL.md`,
            tab === 'workspace' ? parsed.path : snapshot.home
          )
      )
      if (record)
        void run(skill.filePath, () =>
          window.electronAPI.skillsScopeCatalog(
            scope,
            {
              id: record.skillId,
              name: record.name,
              description: skill.description,
              source: record.source,
              format: 'skill-md',
              tags: [],
              provenance: 'user',
              sourceId: record.source.repo,
            },
            true
          )
        )
      return
    }
    try {
      const result = await window.electronAPI.skillsScopeFile(scope, skill.filePath, action)
      if (!result.ok) throw skillsFailure(result)
      if (skill.scope === 'extension' && action === 'open') {
        setReadExtensionSkill({path:skill.filePath,text:result.value.content})
        return
      }
      if (action === 'open') {
        useUIStore.getState().closeSettings()
        const id = workspace?.id ?? useAppStore.getState().selectedWorkspaceId
        if (id) {
          await useAppStore.getState().selectWorkspace(id)
          openFileAsPanel(id, result.value.locator, undefined, {
            target: 'dock',
            zone: 'center',
          })
        }
      }
    } catch (e) {
      setErrors((old) => ({ ...old, [skill.filePath]: skillsError(e) }))
      if (action === 'reveal') retries.current.delete(skill.filePath)
      else retries.current.set(skill.filePath, () => void fileAction(skill, action))
    }
  }
  const row = (skill: CheckedSkill, fromGlobal = false) => (
    <SkillRow
      key={skill.filePath}
      skill={skill}
      globalTab={tab === 'global'}
      fromGlobal={fromGlobal}
      remote={remote || (skill.scope === 'required' && parsed.runtimeId !== 'local')}
      agents={snapshot.agents}
      targets={ws.availableTo[skillKey(skill.filePath, parsed.path)]}
      piDirect={skill.filePath.startsWith(parsed.path + '/.agents/skills/')}
      overrides={
        skill.scope === 'workspace' &&
        skill.enabled &&
        !skill.overriddenBy &&
        skills.some(
          (s) => s.scope === 'global' && s.globallyEnabled !== false && s.name === skill.name
        )
      }
      expanded={expanded === skill.filePath}
      error={errors[skill.filePath]}
      onExpand={() => {
        setExpanded(expanded === skill.filePath ? '' : skill.filePath)
      }}
      onSwitch={(enabled) => mutate(skill, { type: 'switch', filePath: skill.filePath, enabled })}
      onAvailable={(targets) =>
        mutate(skill, { type: 'available', filePath: skill.filePath, targets })
      }
      onAction={(action) => void fileAction(skill, action)}
      errorRetry={retries.current.has(skill.filePath)}
      onRetry={() => {
        const retry = retries.current.get(skill.filePath)
        if (retry) retry()
        else void scan()
      }}
    />
  )
  const own = sorted(skills.filter((s) => s.scope === (tab === 'global' ? 'global' : 'workspace')))
  const global = sorted(skills.filter((s) => s.scope === 'global' && s.globallyEnabled !== false))
  const required = skills.filter((s) => s.scope === 'required')
  const extensionSkills = skills.filter(s=>s.scope === 'extension')
  const add = async (entry: SkillEntry) => {
    const ticket = ++request.current
    const result = await window.electronAPI.skillsScopeCatalog(scope, entry)
    if (!result.ok) throw skillsFailure(result)
    if (ticket === request.current) apply(result.value)
  }
  return (
    <div className="skills-settings" data-skills-scope={tab}>
      {tab === 'workspace' && !root ? (
        <div className="skills-block">
          <div className="skills-empty">{t('workspaceConfig:skills.workspace.noFolder')}</div>
        </div>
      ) : (
        <>
          <Block
            title={t(
              tab === 'global' ? 'settings:ai.globalSkills' : 'workspaceConfig:skills.list.title'
            )}
            intro={
              tab === 'global' ? (
                <>
                  {t('settings:ai.globalSkillsIntro')}{' '}
                  {selectedWorkspace && (
                    <Trans
                      ns="settings"
                      i18nKey="ai.workspaceSkills"
                      values={{ name: selectedWorkspace.name }}
                      components={{
                        target: (
                          <SettingsLink section="skills" workspaceId={selectedWorkspace.id} />
                        ),
                      }}
                    />
                  )}
                </>
              ) : undefined
            }
            actions={
              <>
                <SecondaryButton onClick={() => void scan()}>
                  {t(skillsKey(tab, 'list.rescan'))}
                </SecondaryButton>
                {SKILLS_CATALOG_ENABLED && (
                  <SecondaryButton
                    className="skills-emphasis"
                    onClick={() => {
                      setExpanded('')
                      setCatalog(true)
                    }}
                  >
                    {t(skillsKey(tab, 'list.browse'))}
                  </SecondaryButton>
                )}
              </>
            }
          >
            {failure && (
              <SkillNote
                text={failure}
                action={t('common:actions.retry')}
                onAction={() => void scan()}
                block
              />
            )}
            <div className={tab === 'global' ? 'skills-list' : undefined}>
              {checking && !snapshot.result ? (
                <div className="skills-empty">{t(skillsKey(tab, 'list.checking'))}</div>
              ) : own.length ? (
                own.map((s) => row(s))
              ) : (
                <div className="skills-empty">
                  {tab === 'global'
                    ? t('settings:ai.skills.list.emptyGlobal')
                    : t('workspaceConfig:skills.list.emptyWorkspace')}
                </div>
              )}
            </div>
          </Block>
          <SkillFolders
            global={tab === 'global'}
            remote={remote}
            machine={machine}
            root={parsed.path}
            home={snapshot.home}
            folders={config.folders}
            missing={snapshot.result?.ok ? snapshot.result.missingFolders : []}
            error={errors.folders}
            onRetry={() => retries.current.get('folders')?.()}
            onChange={(type, folder) =>
              void run('folders', () =>
                window.electronAPI.skillsScopeChange(scope, { type, folder })
              )
            }
          />
          {tab === 'workspace' ? (
            <Block
              title={t('workspaceConfig:skills.fromGlobal.title')}
              hint={
                remote
                  ? t('workspaceConfig:skills.fromGlobal.hintRemote', { machine })
                  : t('workspaceConfig:skills.fromGlobal.hint')
              }
            >
              {global.length ? (
                global.map((s) => row(s, true))
              ) : (
                <div className="skills-empty">{t('workspaceConfig:skills.fromGlobal.empty')}</div>
              )}
            </Block>
          ) : (
            required.length > 0 && (
              <Block title={t('settings:ai.skills.requiredBy')}>
                {required.map((s) => row(s))}
              </Block>
            )
          )}
          {[...new Set(extensionSkills.map(skill=>skill.extension?.id))].map(id=>{
            const group=extensionSkills.filter(skill=>skill.extension?.id===id)
            return <Block key={id} title={t('settings:ai.skills.fromExtension',{name:group[0]?.extension?.name})}>
              {group.map(skill=><Fragment key={skill.filePath}>
                {row(skill)}
                {readExtensionSkill?.path === skill.filePath && <pre className="whitespace-pre-wrap select-text text-sm">{readExtensionSkill.text}</pre>}
              </Fragment>)}
            </Block>
          })}
          {SKILLS_CATALOG_ENABLED && tab === 'global' && <SkillCatalogSources />}
        </>
      )}
      {SKILLS_CATALOG_ENABLED && catalog && (
        <BrowseCatalog
          screen={tab}
          title={
            tab === 'global'
              ? t('settings:ai.skills.catalog.addToGlobal')
              : t('workspaceConfig:skills.catalog.addTo', {
                  name: workspace?.name || t('workspaceConfig:skills.workspace.fallbackName'),
                })
          }
          added={config.catalog}
          onAdd={add}
          onClose={() => setCatalog(false)}
        />
      )}
    </div>
  )
}
