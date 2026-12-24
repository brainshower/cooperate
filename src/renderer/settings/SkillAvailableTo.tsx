import { useT } from '../i18n'
import { useState } from 'react'
import { CaretDown } from '@phosphor-icons/react'
import { getSkillTarget, type SkillTargetId } from '../../shared/skills'
import { Tooltip } from '../ui/Tooltip'
import { SkillRowMenu } from './SkillRowMenu'
import { APP_AGENT_TARGET_ID } from '../../shared/agents'
const CHECK_MARK = '✓'
const APP_CHAT_TARGET: SkillTargetId = APP_AGENT_TARGET_ID

export function SkillAvailableTo({
  agents,
  targets,
  disabled,
  piDirect,
  onChange,
}: {
  agents: SkillTargetId[]
  targets?: SkillTargetId[]
  disabled: boolean
  piDirect: boolean
  onChange: (targets: SkillTargetId[]) => void
}) {
  const t = useT()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const all: SkillTargetId[] = [APP_AGENT_TARGET_ID, ...agents]
  const selected = targets ?? all
  const label = !targets
    ? t('workspaceConfig:skills.availableTo.allAgents')
    : selected.length === 1
      ? selected[0] === APP_AGENT_TARGET_ID
        ? t('workspaceConfig:skills.availableTo.appOnly')
        : getSkillTarget(selected[0]).label
      : t('workspaceConfig:skills.availableTo.agentCount', { count: selected.length })
  const item = (id: SkillTargetId) => {
    const locked = id === 'pi-native' && piDirect
    const checked = locked || selected.includes(id)
    const button = (
      <button
        key={id}
        role="menuitemcheckbox"
        aria-checked={checked}
        disabled={locked || (checked && selected.length === 1)}
        onClick={() =>
          onChange(
            checked ? selected.filter((t) => t !== id) : [...selected, id],
          )
        }
      >
        <span
          aria-hidden="true"
          className={`skill-check ${checked ? 'checked' : ''}`}
        >
          {checked ? CHECK_MARK : ''}
        </span>
        {id === APP_AGENT_TARGET_ID ? t('workspaceConfig:skills.availableTo.appChatAndVoice') : getSkillTarget(id).label}
      </button>
    )
    return locked ? <Tooltip key={id} label={t('workspaceConfig:skills.availableTo.piDirect')}><span>{button}</span></Tooltip> : button
  }
  return (
    <>
      <button
        className={`skill-available ${disabled ? 'skill-dim' : ''}`}
        disabled={disabled}
        aria-label={t('workspaceConfig:skills.availableTo.label')}
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        {label}
        <CaretDown size={8} />
      </button>
      {anchor && !disabled && (
        <SkillRowMenu anchor={anchor} close={() => setAnchor(null)}>
          <div className="skill-menu-heading">{t('workspaceConfig:skills.availableTo.builtIn')}</div>
          {item(APP_CHAT_TARGET)}
          {agents.length > 0 && (
            <>
              <div className="skill-menu-heading">{t('workspaceConfig:skills.availableTo.runInTerminal')}</div>
              {agents.map(item)}
            </>
          )}
        </SkillRowMenu>
      )}
    </>
  )
}
