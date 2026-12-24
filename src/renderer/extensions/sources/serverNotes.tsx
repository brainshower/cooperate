// What the settings of a connected server mean for a source's access (REQ-007 c7, REQ-054 c3):
// shared by the agent's question and the form in the panel and the Data sources dialog. The
// notes' paint is inline: a question is shown in windows no extension panel has been drawn in.
import type { CSSProperties, ReactNode } from 'react'
import { Trans } from 'react-i18next'
import { Info } from '@phosphor-icons/react'
import type { McpServerChoice } from '../../../shared/extensionData'
import type { AppKey } from '../../../shared/i18n'
import { useT } from '../../i18n'

const NOTE: CSSProperties = { display: 'flex', alignItems: 'flex-start', marginTop: 10, padding: '9px 10px', gap: 8, borderRadius: 7,
  background: 'var(--surface-2)', color: 'var(--text-secondary)', fontSize: 11.5, lineHeight: '17.25px' }

function ServerNote({ inset, children }: { inset: number; children: ReactNode }) {
  return <p data-source-server-note style={{ ...NOTE, marginLeft: inset }}><Info size={14} aria-hidden style={{ flex: 'none', marginTop: 2 }} /><span>{children}</span></p>
}

/** Every tool the source may change data with is off: it can only be read. */
export function writesBlocked(server: McpServerChoice | undefined) {
  const writes = server?.settings.filter(s => s.write) ?? []
  return writes.length > 0 && writes.every(s => s.setting === 'off')
}

export function ServerNotes({ server, data, dataset, access, extensionName, inset = 0 }: {
  server: McpServerChoice; data: string; dataset: string | null; access?: 'read' | 'read-write'; extensionName: string; inset?: number
}) {
  const t = useT()
  const read = (['off', 'ask'] as const).find(setting => server.settings.some(s => !s.write && s.setting === setting))
  const changes = server.settings.find(s => s.write && s.group === 'changes' && s.setting !== 'on')
  return <>
    {dataset === null && access === 'read-write' && <ServerNote inset={inset}>{t('extensions:sources.wholeWarning')}</ServerNote>}
    {changes && <ServerNote inset={inset}><Trans ns="extensions" i18nKey={changes.setting === 'ask' ? 'sources.serverChangesAsk' : 'sources.serverChangesOff'}
      values={{ server: server.name, extension: extensionName, data }} components={{ em: <em /> }} /></ServerNote>}
    {read && <ServerNote inset={inset}>{t(read === 'ask' ? 'extensions:sources.serverReadsAsk' : 'extensions:sources.serverReadsOff', { extension: extensionName, server: server.name })}</ServerNote>}
    {server.settings.filter(s => s.setting !== 'on' && s.write && s.group !== 'changes').map(s => <ServerNote key={s.tool} inset={inset}>
      {/* A group by its name in Settings → External tools; a tool as the slide-out's other questions name one. */}
      {t(s.setting === 'ask' ? 'extensions:sources.serverAsk' : 'extensions:sources.serverOff', { tool: s.tool.replace(/[_-]+/g, ' '), group: t(`externalTools:actions.${s.group}` as AppKey) })}</ServerNote>)}
  </>
}
