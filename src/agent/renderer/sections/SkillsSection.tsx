import { useEffect } from 'react'
import { BookOpen, DotsThree } from '@phosphor-icons/react'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { useAgentOverview } from '../header/agentHeaderHooks'
import { FOCUS_RING } from '../header/focusRing'
import { fileMenu } from './FilesSection'
import { useT } from '../../../renderer/i18n'
import { openFile } from './navigation'
import { Section } from './Section'

/** Asks for the agent's skills while its details are open: a conversation from before they were recorded is
 *  read for them only then. Asked by the details, not the section, which isn't there while they are empty. */
export function useRequestSkills(workspaceId: string, actorId: string | undefined, host: string | undefined, open: boolean): void {
  useEffect(() => {
    if (open && actorId && host === 'pi') void window.electronAPI.agentOverviewSkills?.(workspaceId, actorId).catch(() => {})
  }, [workspaceId, actorId, host, open])
}

/** Successful instruction loads accumulated for this agent's conversation. */
export function SkillsSection({ actorId, workspaceId, showAgentName = false }: { actorId: string; workspaceId: string; showAgentName?: boolean }) {
  const t = useT()
  const overview = useAgentOverview(workspaceId, actorId)
  const skills = overview?.actor.host === 'pi' ? overview.skills ?? [] : []
  return (
    <Section kind="skills" title={t('overview:sections.skills.title')} count={skills.length} agentName={showAgentName ? overview?.actor.name : undefined}>
      {skills.map(skill => {
        const open = (asTab = false) => openFile(workspaceId, skill.path, overview?.actor.panelId, asTab, { markdownPreview: true })
        const menu = async () => {
          const choice = await window.electronAPI.showContextMenu(fileMenu())
          if (choice === 'open-on-canvas') await open()
          else if (choice === 'open-as-tab') await open(true)
        }
        return (
          <div key={skill.path} data-skill-row={skill.path} role="button" tabIndex={0}
            className={`pi-row flex min-w-0 cursor-pointer items-center ${FOCUS_RING}`} style={{ gap: 8, fontSize: 12 }}
            onClick={() => { void open() }}
            onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void menu() }}
            onKeyDown={event => {
              if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault(); event.stopPropagation(); void open()
              }
            }} data-testid={skill.path == null ? undefined : 'skill-row'}>
            <BookOpen size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <Tooltip label={skill.path}>
              <span data-skill-name className="min-w-0 flex-1 truncate" style={{ color: 'var(--text-primary)' }} data-testid="skill-name">{skill.name}</span>
            </Tooltip>
            <button type="button" aria-label={t('overview:sections.skills.more', { name: skill.name })} data-skill-more
              className={`pi-row-hover flex-shrink-0 items-center justify-center ${FOCUS_RING}`}
              onClick={event => { event.stopPropagation(); void menu() }}
              style={{ width: 22, height: 22, borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--surface-3)', color: 'var(--text-primary)' }}>
              <DotsThree size={12} />
            </button>
          </div>
        )
      })}
    </Section>
  )
}
