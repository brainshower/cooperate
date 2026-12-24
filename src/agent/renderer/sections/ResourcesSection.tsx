// Build Spec C-15 — the Resources section (REQ-034). One row per Cate surface
// the agent touched, most recent first: type glyph · "‹Type› · ‹name›" · access
// marker. A click goes there; a gone terminal or browser expands its record.

import { useState } from 'react'
import type { ResourceEntry } from '../../../shared/agentOverview'
import { PANEL_DEFINITIONS } from '../../../shared/panels'
import type { PanelType } from '../../../shared/types'
import { PANEL_ICONS, documentIconFor } from '../../../renderer/panels/panelIcons'
import { getDocumentType } from '../../../renderer/lib/fs/fileRouting'
import { useAppStore } from '../../../renderer/stores/appStore'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { FOCUS_RING } from '../header/focusRing'
import { useAgentOverview } from '../header/agentHeaderHooks'
import { AccessMarker } from './AccessMarker'
import { ExpandedRecord, resourceRecord } from './ExpandedRecord'
import { Section } from './Section'
import { performAction, resourceClickAction } from './navigation'
import { probeFile } from '../fileProbe'
import { panelLabel } from '../../../shared/i18n/labels'
import { useT } from '../../../renderer/i18n'

/** REQ-034 AC6: the panel type's own label ("Terminal", "Board", …). */
export function resourceTypeWord(type: string): string {
  return (PANEL_DEFINITIONS as Record<string, unknown>)[type] ? panelLabel(type) : type
}

export function ResourcesSection({ actorId, workspaceId, showAgentName = false, additional=[] }: { additional?:ResourceEntry[]; actorId: string; workspaceId: string; showAgentName?: boolean }) {
  const t = useT()
  const overview = useAgentOverview(workspaceId, actorId)
  const rootPath = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? '')
  const [expanded, setExpanded] = useState<string[]>([])
  // REQ-034 AC5: terminal-hosted agents have no Resources section.
  const direct = overview?.actor.host === 'pi' ? overview.resources : []
  const resources = [...direct,...additional.filter(item=>!direct.some(row=>row.key===item.key))]
  const live = resources.filter(entry => entry.live).length
  return (
    <Section kind="resources" title={t('overview:sections.resources.title')} count={resources.length} agentName={showAgentName ? overview?.actor.name : undefined}
      summary={live ? <><AccessMarker letter={resources.some(entry => entry.live === 'write') ? 'W' : 'R'} live />{t('overview:sections.resources.inUse', { amount: live })}</> : undefined}>
      {resources.map(entry => {
        const open = expanded.includes(entry.key)
        const toggle = () => setExpanded(current => current.includes(entry.key) ? current.filter(key => key !== entry.key) : [...current, entry.key])
        const activate = async () => {
          const action = resourceClickAction(entry, overview?.files)
          if (action.kind === 'open-file') {
            try {
              const probe = await probeFile(action.path, workspaceId)
              if (probe.status !== 'ok' || !probe.isFile) { toggle(); return }
            } catch { toggle(); return }
          }
          if (action.kind === 'record') toggle()
          else void performAction(action, { workspaceId, rootPath, agentPanelId: overview?.actor.panelId })
        }
        return (
          <div key={entry.key} data-resource-row={entry.key} data-testid={entry.key == null ? undefined : 'resource-row-' + String(entry.key)}>
            <ResourceRow entry={entry} record={resourceClickAction(entry, overview?.files).kind === 'record'} expanded={open} onActivate={activate} />
            {open && <ExpandedRecord record={resourceRecord(entry)} />}
          </div>
        )
      })}
    </Section>
  )
}

function ResourceRow({ entry, record, expanded, onActivate }: { entry: ResourceEntry; record: boolean; expanded: boolean; onActivate: () => void }) {
  const t = useT()
  // A video or audio file shows its own glyph, as its tab does (Video Support C-1).
  const Icon = entry.type === 'document' && entry.filePath ? documentIconFor(getDocumentType(entry.filePath) ?? undefined) : PANEL_ICONS[entry.type as PanelType]
  const text = t('overview:sections.resources.row', { type: resourceTypeWord(entry.type), name: entry.name })
  const liveLetter = entry.live === 'write' ? 'W' : entry.live === 'read' ? 'R' : undefined
  const history = entry.access === 'write' ? 'W' : 'R'
  return (
    <div
      role="button"
      data-testid="resource-action"
      tabIndex={0}
      aria-expanded={record ? expanded : undefined}
      data-live={entry.live ? 'true' : undefined}
      onClick={onActivate}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onActivate() } }}
      className={`pi-row relative flex min-w-0 cursor-pointer items-center ${FOCUS_RING}`}
      style={{ gap: 8, fontSize: 12, color: 'var(--text-primary)' }}
    >
      {entry.live && <span data-live-bar style={{ position: 'absolute', left: 0, width: 2, borderRadius: 2, background: 'var(--text-primary)' }} />}
      {Icon && <Icon size={13} style={{ color: `var(--panel-${entry.type}, var(--text-muted))`, flexShrink: 0 }} />}
      <Tooltip label={text}>
        {/* An artifact's type word is muted, so the label reads first (Artifacts Build Spec C-11). */}
        <span data-resource-name className="min-w-0 truncate" data-testid="resource-name">{entry.type === 'artifact'
          ? <><span data-resource-type style={{ color: 'var(--text-muted)' }}>{t('overview:sections.resources.typePrefix', { type: resourceTypeWord(entry.type) })}</span>{entry.name}</>
          : text}</span>
      </Tooltip>
      {!entry.open && <span data-resource-closed data-testid="resource-closed" style={{ flexShrink: 0, fontSize: 10.5, color: 'var(--text-muted)' }}>{t('overview:sections.resources.closed')}</span>}
      <span className="ml-auto flex flex-shrink-0 items-center" style={{ gap: 3 }}>
        {liveLetter && liveLetter !== history && <AccessMarker letter={liveLetter} live />}
        <AccessMarker letter={history} live={liveLetter === history} />
      </span>
    </div>
  )
}
