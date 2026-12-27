// =============================================================================
// Settings › Extensions and External tools while a joined workspace is in front
// (Always-On Server REQ-026 AC1, AC6; run log Parked 30, option B): the server's
// lists, read through the join channel, read-only here. One line says where they
// change ("Change this at {{server}}."); every control is disabled. Working
// locally (or with an older server app), the sections are this computer's own.
// =============================================================================

import { useEffect, useState } from 'react'
import type { ServedListsAnswer } from '../../shared/types'
import { useT } from '../i18n'
import { ExternalToolMark } from '../ui/ExternalToolMark'
import { Toggle } from './SettingsComponents'
import { ServerMark, useServedSettings } from './SideMark'

/** The joined server's lists for the workspace in front (`answer` undefined while
 *  they are read: this computer's are never shown meanwhile); null when working
 *  locally or the server has no `lists` service (this computer's own then). */
export function useServedLists(): { server: string; answer: ServedListsAnswer | undefined } | null {
  const served = useServedSettings()
  const workspaceId = served?.workspaceId
  const [answer, setAnswer] = useState<ServedListsAnswer | null | undefined>(undefined)
  useEffect(() => {
    setAnswer(undefined)
    if (!workspaceId) return
    let active = true
    void window.electronAPI.servedListsGet?.(workspaceId)
      .then(next => { if (active) setAnswer(next ?? null) }, () => { if (active) setAnswer({ reachable: false }) })
    return () => { active = false }
  }, [workspaceId])
  return served && answer !== null ? { server: served.serverName, answer } : null
}

function ChangeAt({ server }: { server: string }) {
  const t = useT()
  return <p data-served-change-at className="m-0 text-[12.5px] text-[var(--text-muted)]">{t('settings:serverSide.changeAt', { server })}</p>
}

function Unreachable({ server }: { server: string }) {
  const t = useT()
  return <p data-served-unreachable className="m-0 text-[12.5px] text-[var(--text-muted)]">{t('settings:serverSide.listsUnreachable', { server })}</p>
}

/** The server's installed extensions, each with Remove… disabled. */
export function ServedExtensionsList({ server, answer }: { server: string; answer: ServedListsAnswer | undefined }) {
  const t = useT()
  return <div data-anchor="extensions" data-served-list="extensions" className="flex flex-col gap-[18px]">
    <ChangeAt server={server} />
    {!answer ? null : !answer.reachable ? <Unreachable server={server} /> : <>
      {answer.extensions.map(extension => <div key={extension.id} data-served-extension={extension.id} data-testid="served-extension" className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <strong className="text-[13px] text-primary">{extension.name}</strong>
          <button type="button" disabled className="ml-auto text-[12px] text-[var(--text-muted)] disabled:opacity-50">{t('settings:extensions.remove')}</button>
        </div>
        {extension.whenToUse && <p className="m-0 text-[12px] text-[var(--text-muted)]">{extension.whenToUse}</p>}
      </div>)}
      {answer.extensions.length === 0 && <p data-extensions-empty className="m-0 text-[12.5px] text-[var(--text-muted)]">{t('settings:extensions.empty')}</p>}
    </>}
  </div>
}

/** The server's external tools, each with its switch disabled. */
export function ServedExternalToolsList({ server, answer }: { server: string; answer: ServedListsAnswer | undefined }) {
  const t = useT()
  return <div className="external-tools-home" data-anchor="external-tools" data-served-list="external-tools">
    <div className="mb-[18px]"><ChangeAt server={server} /></div>
    {!answer ? null : !answer.reachable ? <Unreachable server={server} /> : <section>
      <div className="external-tools-section-heading">
        <h3 className="external-tools-section-label">{t('externalTools:section.yourTools')}</h3>
      </div>
      {answer.externalTools.map(tool => <div key={tool.id} data-served-tool={tool.id} className="external-tools-list-row" data-off={!tool.enabled || undefined}>
        <ExternalToolMark toolId={tool.id} galleryId={tool.galleryId} service={tool.name} icon={tool.icon} />
        <div className="external-tools-row-text">
          <strong>{tool.name}</strong>
          {!tool.enabled && <p>{t('externalTools:section.off')}</p>}
        </div>
        <Toggle checked={tool.enabled} disabled label={t('externalTools:section.toolSwitch', { tool: tool.name })} onChange={() => {}} />
      </div>)}
      {answer.externalTools.length === 0 && <div className="external-tools-empty"><h4>{t('externalTools:section.empty')}</h4></div>}
    </section>}
  </div>
}

/** Extensions' and External tools' title mark: every row of theirs is the server's
 *  while joined (run log Parked 28, option A), so one "On {{server}}" by the title. */
export function ServedListsMark() {
  const served = useServedLists()
  return served ? <ServerMark server={served.server} /> : null
}
