// The notice above a terminal whose agent CLI isn't reporting its status here:
// it names the agent and links to that agent's row in Workspace → Terminal agents.
import { Warning } from '@phosphor-icons/react'
import { SecondaryButton } from '../settings/SettingsComponents'
import { useUIStore } from '../stores/uiStore'
import { useMissingAgentHookNotice } from '../hooks/useMissingAgentHookNotice'
import { t } from '../../shared/i18n'

interface TerminalSetupNoticeProps {
  /** The workspace that owns the terminal; a worktree terminal passes its parent's. */
  workspaceId: string
  panelId: string
  /** The terminal's checkout, where the agent's hook file is looked for. */
  rootPath: string | undefined
}

export function TerminalSetupNotice({ workspaceId, panelId, rootPath }: TerminalSetupNoticeProps) {
  const agent = useMissingAgentHookNotice(workspaceId, panelId, rootPath)
  if (!agent) return null
  const openSetup = () => useUIStore.getState().openSettings({
    screen: 'workspace', workspaceId, section: 'terminal-agents', anchor: agent.id,
  })
  return (
    <div data-terminal-setup-notice
      className={'flex shrink-0 items-center gap-3 min-h-[47px] px-[14px] py-[9px] bg-surface-2 '
        + 'border-b border-subtle text-[13px] leading-[19.5px] text-primary'}>
      <Warning size={15} className="shrink-0 text-status-waiting" />
      <span className="flex-1">{t('agent:hooks.missingNotice', { agent: agent.displayName })}</span>
      <SecondaryButton onClick={openSetup}>{t('panels:terminal.statusSetup')}</SecondaryButton>
    </div>
  )
}
