import { Tooltip } from '../../renderer/ui/Tooltip'
import { useEffect, useState } from 'react'
import type { ExternalToolActivity, ToolHealth } from '../../shared/externalTools/types'
import { Prohibit, WarningCircle } from '@phosphor-icons/react'
import { ExtensionIcon } from '../../renderer/extensions/extensionIcon'
import { activityResult, describeToolActivity } from '../../shared/agentActivity'
import { messageText } from '../../shared/i18n'
import { ToolFix } from '../../renderer/settings/ToolStatus'
import { useUIStore } from '../../renderer/stores/uiStore'
import { ExternalToolMark } from '../../renderer/ui/ExternalToolMark'
import './externalToolActivity.css'
import { ActivityRow } from './ActivityRow'
import type { ToolMessage } from './codingStore'
import { useActivityNavigation } from './activityNavigation'
import { activityDiffStats } from './activityGrouping'
import { useT } from '../../renderer/i18n'

export function DiffMeta({ additions, deletions }: { additions: number; deletions: number }) {
  return <><span className="text-success">+{additions}</span>{' '}<span className="text-danger">−{deletions}</span></>
}
export function ToolActivityRow({ msg, shimmer, expanded, onToggle }: { msg: ToolMessage; shimmer?: boolean; expanded?: boolean; onToggle?: () => void }) {
  const t = useT()
  const row = useActivityNavigation(msg)
  if (msg.name === 'extension_describe') {
    const result=activityResult(msg.result), args=activityResult(msg.args)
    const name=String(result.name ?? result.extensionName ?? result.extension ?? args.extension ?? '')
    const failed=msg.status==='error' || msg.status==='denied'
    const running=msg.status==='running' || msg.status==='pending'
    const detail=activityResult(msg.error)
    return <ActivityRow family={row.family} icon={<ExtensionIcon name={typeof result.icon === 'string' ? result.icon : undefined} size={12} />} verb={t('chat:activity.lookedUpExtension',{name})} running={running} failed={failed}
      meta={failed ? [detail.code,detail.message].filter(Boolean).join(': ') : undefined}
      sweep={running || shimmer} expanded={expanded} onToggle={onToggle}/>
  }
  if (msg.name === 'extension_call') {
    const running = msg.status === 'pending' || msg.status === 'running'
    const failed = msg.status === 'error' || msg.status === 'denied'
    const envelope = activityResult(msg.result || msg.error)
    const args = activityResult(msg.args)
    const activity = row.sourceAction
    const title = String(activity.title ?? args.action ?? '')
    const item = String(activity.itemName ?? args.item ?? '')
    const summary = item ? t('chat:activity.extensionActionInItem',{title,item}) : title
    const reason = envelope.code && envelope.message ? `${envelope.code}: ${envelope.message}` : msg.error
    return <ActivityRow {...row} verb={summary} icon={<ExtensionIcon name={typeof activity.icon === 'string' ? activity.icon : undefined} size={14} />}
      subject={row.onNavigate ? String(activity.record) : undefined} onNavigate={row.onNavigate}
      meta={failed ? reason : String(activity.summary ?? '')} running={running} failed={failed}
      sweep={running || shimmer} expanded={expanded} onToggle={onToggle} />
  }
  if (msg.externalTool) {
    const external = msg.externalTool
    const description = describeToolActivity(msg.name, {}, { externalTool: external })
    const failed = external.outcome === 'failed'
    const refused = external.outcome === 'refused'
    const openTool = () => useUIStore.getState().openSettings({ screen: 'global', section: 'external-tools',
      anchor: `tool:${external.toolId}${refused ? `?action=${encodeURIComponent(external.action)}` : ''}` })
    return <div data-external-tool-row={external.toolId} data-testid={`external-tool-row-${external.toolId}`}>
      <ActivityRow {...description} verb={description.doneVerb} failed={failed} expanded={expanded} onToggle={onToggle}
        icon={<span className="activity-external-icon"><ExternalToolMark {...external} /></span>} />
      {external.outcome === 'declined' && external.message?.key === 'externalTools:question.declined' &&
        <div className="activity-detail text-muted">{messageText(external.message)}</div>}
      {(failed || refused) && <div className="external-tool-banner" data-refused={refused || undefined}>
        {refused ? <Prohibit size={14} aria-hidden="true" /> : <WarningCircle size={14} aria-hidden="true" />}
        <span>{refused ? t('externalTools:chat.refusal') : external.message ? messageText(external.message) : t('externalTools:agent.failed', { service: external.service })}</span>
        {refused && <button type="button" onClick={openTool}>{t('externalTools:chat.change')}</button>}
        {failed && external.fix && <ExternalToolFix external={external} onOpen={openTool} />}
      </div>}
    </div>
  }
  const running = msg.status === 'pending' || msg.status === 'running'
  const failed = msg.status === 'error' || msg.status === 'denied'
  const stats = row.operation === 'edit' ? activityDiffStats(msg) : undefined
  const subject = row.links ? row.links.map((link, i) => <span key={i}>{i > 0 ? ', ' : ''}{link.onNavigate ? <Tooltip label={t('chat:activity.row.showOnCanvas')}><button type="button"  onClick={link.onNavigate} className="hover:underline focus-visible:underline">{link.label}</button></Tooltip> : <span title={t('chat:activity.unavailable.windowClosed')}>{link.label}</span>}</span>) : row.subject
  // PPTX Presentations REQ-017 AC1: a deck tool's refusal reads as its reason, not its code.
  const failure = (msg.error ?? '').split('\n').find(Boolean)?.replace(/^pptx\/[a-z-]+: /, '')
  const failedVerb = row.failedVerb ?? (row.family === 'command' ? t('chat:activity.failed.command')
    : row.operation === 'read' ? t('chat:activity.failed.read')
    : row.operation === 'write' ? t('chat:activity.failed.write')
    : row.operation === 'edit' ? t('chat:activity.failed.edit')
    : row.operation === 'outline' ? t('chat:activity.failed.outline')
    : t('chat:activity.failed.other', { verb: row.doneVerb }))
  const meta = failed ? failure || row.meta : stats && (stats.additions || stats.deletions) ? <DiffMeta {...stats} /> : row.meta
  return <>
    <ActivityRow {...row} subject={subject} subjectInteractive={!!row.path || !!row.links || !!row.unavailable} meta={meta}
      verb={failed ? failedVerb : running ? row.runningVerb : row.doneVerb}
      running={running} failed={failed} sweep={running || shimmer} expanded={expanded} onToggle={onToggle} />
    {row.error && <div role="alert" className="activity-detail text-[11px] text-danger">{row.error}</div>}
  </>
}
function ExternalToolFix({ external, onOpen }: { external: ExternalToolActivity; onOpen: () => void }) {
  const t = useT()
  const [current, setCurrent] = useState<ToolHealth>()
  useEffect(() => {
    const api = window.electronAPI?.externalTools
    if (!api) return
    let revision = 0
    const refresh = () => {
      const version = ++revision
      void api.health(external.toolId).then(health => {
        if (version === revision) setCurrent(health)
      }, () => {})
    }
    refresh()
    const stop = api.onChanged(refresh)
    return () => { revision++; stop() }
  }, [external.toolId])
  const health = current ?? external.fix
  if (!health || external.message?.key === 'externalTools:agent.unreachable') return null
  const openRegistration = () => useUIStore.getState().openSettings({
    screen: 'global', section: 'external-tools', anchor: `tool:${external.toolId}?registered=1`,
  })
  return <>
    {health.status === 'needs-sign-in' && <button type="button" onClick={() => { void window.electronAPI.externalTools.signIn(external.toolId).catch(onOpen) }}>{t('externalTools:chat.signIn', { service: external.service })}</button>}
    {health.status === 'connecting' && <span>{t('externalTools:gallery.waiting')}</span>}
    <ToolFix health={health} onKey={onOpen} onRegistration={openRegistration}
      onCancel={() => { void window.electronAPI.externalTools.cancelSignIn(external.toolId).catch(onOpen) }} />
    <button type="button" onClick={onOpen}>{t('externalTools:chat.open')}</button>
  </>
}

export function OpenActivityFileLink({ msg }: { msg: ToolMessage }) {
  const t = useT()
  const row = useActivityNavigation(msg)
  return row.onNavigate ? <button type="button" className="mt-2 text-[11px] text-accent hover:underline" onClick={row.onNavigate}>{t('chat:activity.row.openFile')}</button> : null
}
