import { fileManagerLabel } from '../lib/fileManagerLabel'
import { SKILLS_CATALOG_ENABLED } from '../../shared/skillsCatalogSwitch'
import { useT } from '../i18n'
import { skillsKey } from './skillsText'
import { useState } from 'react'
import { DotsThree } from '@phosphor-icons/react'
import type { CheckedSkill, SkillTargetId } from '../../shared/skills'
import { SecondaryButton, Toggle } from './SettingsComponents'
import { SettingsNotice } from './SettingsNotice'
import { Tooltip } from '../ui/Tooltip'
import { SkillRowMenu } from './SkillRowMenu'
import { SkillAvailableTo } from './SkillAvailableTo'
import { refText } from './skillsError'
export function SkillNote({
  text,
  warning,
  action,
  onAction,
  block,
}: {
  text: string
  warning?: boolean
  action?: string
  onAction?: () => void
  block?: boolean
}) {
  const parts = text.split(/(`[^`]+`)/g).map((part, index) => part.startsWith('`') && part.endsWith('`') ? <code key={index}>{part.slice(1, -1)}</code> : part)
  // A whole-list failure is the C-8 notice above the list; per-row notes keep the compact Phase 16 paint.
  if (block)
    return (
      <SettingsNotice
        tone={warning ? 'warning' : 'error'}
        className="!mb-3.5"
        action={action ? <SecondaryButton onClick={() => onAction?.()}>{action}</SecondaryButton> : undefined}
      >
        {parts}
      </SettingsNotice>
    )
  return (
    <div
      className={`skill-note ${warning ? 'warning' : ''}`}
      onClick={(e) => e.stopPropagation()}
    >
      <span>{text.split(/(`[^`]+`)/g).map((part, index) => part.startsWith('`') && part.endsWith('`') ? <code key={index} className="font-mono text-[9.5px]">{part.slice(1, -1)}</code> : part)}</span>
      {action && <button onClick={onAction}>{action}</button>}
    </div>
  )
}
export function SkillRow({
  skill,
  globalTab,
  fromGlobal,
  remote,
  agents,
  targets,
  piDirect,
  overrides,
  expanded,
  error,
  errorRetry,
  onExpand,
  onSwitch,
  onAvailable,
  onAction,
  onRetry,
}: {
  skill: CheckedSkill
  globalTab: boolean
  fromGlobal?: boolean
  remote: boolean
  agents: SkillTargetId[]
  targets?: SkillTargetId[]
  piDirect: boolean
  overrides?: boolean
  expanded: boolean
  error?: string
  errorRetry?: boolean
  onExpand: () => void
  onSwitch: (enabled: boolean) => void
  onAvailable: (targets: SkillTargetId[]) => void
  onAction: (action: 'open' | 'reveal' | 'update') => void
  onRetry: () => void
}) {
  const t = useT()
  const screen = globalTab ? 'global' : 'workspace'
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const description = Array.from(skill.description ?? '')
  const expandable = description.length > 200
  const descriptionText =
    expandable && !expanded
      ? `${description.slice(0, 200).join('').trimEnd()}…`
      : skill.description
  const required = skill.scope === 'required' || skill.scope === 'extension'
  const failed = skill.problems.some((p) => p.severity === 'error')
  const blocked = failed || !!skill.overriddenBy
  const dim = !skill.enabled || !!skill.overriddenBy
  const chip = skill.overriddenBy
    ? fromGlobal && skill.overriddenBy.scope === 'workspace'
      ? t(skillsKey(screen, 'row.overriddenByWorkspace'))
      : t(skillsKey(screen, 'row.overriddenBySameName'))
    : null
  return (
    <div
      className="skill-row"
      data-skill={skill.filePath}
      data-enabled={skill.enabled}
      role={skill.scope === 'extension' ? 'button' : undefined}
      tabIndex={skill.scope === 'extension' ? 0 : undefined}
      onKeyDown={skill.scope === 'extension' ? event=>{if (event.key === 'Enter' || event.key === ' ') {event.preventDefault();onAction('open')}} : undefined}
      onClick={skill.scope === 'extension' ? ()=>onAction('open') : expandable ? onExpand : undefined}
    >
      <div className={`skill-left ${dim ? 'skill-dim' : ''}`}>
        <div className="skill-name">
          <Tooltip label={skill.filePath}>
            <button
              className={chip ? 'line-through' : ''}
              aria-expanded={expandable ? expanded : undefined}
            >
              {skill.name}
            </button>
          </Tooltip>
          {chip && <span className="skill-chip">{chip}</span>}
          {overrides && !globalTab && (
            <span className="skill-chip blue">{t(skillsKey(screen, 'row.overridesGlobal'))}</span>
          )}
          {skill.manualOnly && (
            <Tooltip
              label={t(skillsKey(screen, 'row.manualOnlyTooltip'), { name: skill.name })}
            >
              <span className="skill-chip amber">{t(skillsKey(screen, 'row.manualOnly'))}</span>
            </Tooltip>
          )}
          {failed && <span className="skill-chip red">{t(skillsKey(screen, 'row.notLoading'))}</span>}
        </div>
        {skill.description && (
          <div className="skill-description">
            {descriptionText}
            {expandable && (
              <>
                {' '}
                <button
                  className="skill-description-toggle"
                  aria-expanded={expanded}
                >
                  {expanded ? t(skillsKey(screen, 'row.showLess')) : t(skillsKey(screen, 'row.showMore'))}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="skill-controls" onClick={(e) => e.stopPropagation()}>
        {!globalTab && !fromGlobal && !required && !failed && (
          <SkillAvailableTo
            agents={agents}
            targets={targets}
            disabled={dim}
            piDirect={piDirect}
            onChange={onAvailable}
          />
        )}
        {!fromGlobal && skill.scope !== 'extension' && (
          <button
            className="skill-hover-button"
            aria-label={t(skillsKey(screen, 'row.more'))}
            aria-expanded={!!anchor}
            onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
          >
            <DotsThree size={14} />
          </button>
        )}
        <Toggle
          label={t(skillsKey(screen, 'row.use'), { name: skill.name })}
          checked={required || skill.enabled}
          state={
            required
              ? 'locked'
              : blocked
                ? 'blocked'
                : skill.enabled && skill.manualOnly
                  ? 'manual'
                  : undefined
          }
          onChange={onSwitch}
        />
      </div>
      {anchor && (
        <SkillRowMenu anchor={anchor} close={() => setAnchor(null)}>
          {!remote && skill.scope !== 'extension' && (
            <button
              onClick={() => {
                setAnchor(null)
                onAction('reveal')
              }}
            >
              {fileManagerLabel(t)}
            </button>
          )}
          <button
            onClick={() => {
              setAnchor(null)
              onAction('open')
            }}
          >
            {t(skillsKey(screen, 'row.open'))}
          </button>
          {SKILLS_CATALOG_ENABLED && skill.fromCatalog && !required && (
            <button
              onClick={() => {
                setAnchor(null)
                onAction('update')
              }}
            >
              {t(skillsKey(screen, 'row.update'))}
            </button>
          )}
        </SkillRowMenu>
      )}
      {[...skill.problems]
        .sort(
          (a, b) =>
            Number(b.severity === 'error') - Number(a.severity === 'error'),
        )
        .map((p, i) => (
          <SkillNote
            key={i}
            text={refText(p.messageRef, p.text)}
            warning={p.severity === 'warning' && p.kind !== 'copy-failed'}
            action={
              p.action === 'edit'
                ? t(skillsKey(screen, 'row.edit'))
                : p.action === 'retry'
                  ? t('common:actions.retry')
                  : undefined
            }
            onAction={p.action === 'edit' ? () => onAction('open') : onRetry}
          />
        ))}
      {error && <SkillNote text={error} action={errorRetry ? t('common:actions.retry') : undefined} onAction={onRetry} />}
    </div>
  )
}
