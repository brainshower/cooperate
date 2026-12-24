import { useRef } from 'react'
import { DotsThree } from '@phosphor-icons/react'
import { actionPolicy } from '../../shared/externalTools/actionGroups'
import type { ActionGroup, ActionInfo, ActionSetting, ToolRecord } from '../../shared/externalTools/types'
import { NodePopover, useNodePopover } from '../../agent/renderer/AgentPanelChrome'
import { useT } from '../i18n'

export const ACTION_GROUPS = ['reads', 'changes', 'sends'] as const
const SETTINGS = ['on', 'ask', 'off'] as const

export function ToolActionRow({ tool, action, onSetting, onMove }: {
  tool: ToolRecord
  action: ActionInfo
  onSetting: (setting: ActionSetting) => void
  onMove: (group: ActionGroup) => void
}) {
  const t = useT()
  const anchor = useRef<HTMLButtonElement>(null)
  const { open, setOpen, popoverRef, pos, portalTarget } = useNodePopover(anchor, rect => ({ left: rect.right - 180, gap: 6, height: 120 }))
  const { setting, group, forcedOff, catchAll } = actionPolicy(tool, action)
  const saved = Object.hasOwn(tool.actions, action.name) ? tool.actions[action.name] : undefined
  return (
    <div className="external-tools-action-row" role="group" aria-label={action.name} data-external-action={action.name}>
      <div className="external-tools-action-text">
        <div className="external-tools-action-name">
          <strong>{action.name}</strong>
          {catchAll && <span className="external-tools-action-tag" data-catch-all>{t('externalTools:actions.catchAll')}</span>}
          {saved?.isNew && <span className="external-tools-action-tag" data-action-new>{t('externalTools:attention.new')}</span>}
          {saved?.movedByUser && <span className="external-tools-action-tag">{t('externalTools:actions.moved')}</span>}
        </div>
        {action.description && <p>{action.description}</p>}
      </div>
      <div className="external-tools-action-controls">
        <div className="external-tools-tabs external-tools-action-settings" title={forcedOff ? t('externalTools:gallery.figma.readOnly') : undefined}>
          {SETTINGS.map(choice => <button type="button" key={choice} data-setting={choice} aria-pressed={setting === choice}
            disabled={forcedOff} onClick={() => onSetting(choice)}>{t(`externalTools:actions.${choice}`)}</button>)}
        </div>
        <button type="button" ref={anchor} className="external-tools-more" aria-haspopup="menu" aria-expanded={open}
          aria-label={t('externalTools:actions.moveAction', { action: action.name })}
          disabled={forcedOff} onClick={() => setOpen(!open)}><DotsThree size={16} weight="bold" /></button>
        {open && <NodePopover popoverRef={popoverRef} pos={pos} portalTarget={portalTarget} width={180} bodyClassName="external-tools-move">
          <div role="menu" aria-label={t('externalTools:actions.move')}>
            <p>{t('externalTools:actions.move')}</p>
            {ACTION_GROUPS.map(target => <button type="button" role="menuitem" key={target} disabled={group === target}
              onClick={() => { setOpen(false); onMove(target); anchor.current?.focus() }}>
              {t(`externalTools:actions.${target}`)}
            </button>)}
          </div>
        </NodePopover>}
      </div>
    </div>
  )
}
