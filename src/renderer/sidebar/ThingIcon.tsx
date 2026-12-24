// The icon of an artifact or an extension item in Files and Changes: the
// extension's own icon for an item (muted when it is gone or its extension
// was removed), the artifact icon for an artifact.
import { Kanban, PresentationChart, TreeStructure } from '@phosphor-icons/react'
import { ExtensionIcon } from '../extensions/extensionIcon'
import { useExtensionIdentity } from '../extensions/extensionIdentity'
import type { Thing } from '../nav/workspaceThings'

function ItemIcon({ extensionId, muted }: { extensionId?: string; muted: boolean }) {
  const identity = useExtensionIdentity(extensionId)
  return <ExtensionIcon name={identity.icon} size={14} muted={muted || identity.removed} className="flex-shrink-0" />
}

export function ThingIcon({ thing }: { thing: Pick<Thing, 'kind' | 'extensionId' | 'missing'> }) {
  if (thing.kind === 'item') return <span data-thing-icon className="flex flex-shrink-0"><ItemIcon extensionId={thing.extensionId} muted={thing.missing} /></span>
  const Icon = thing.kind === 'board' ? Kanban : thing.kind === 'map' ? TreeStructure : PresentationChart
  const color = thing.kind === 'board' ? 'var(--panel-kanban)' : thing.kind === 'map' ? 'var(--panel-map)' : 'var(--panel-artifact)'
  return <span data-thing-icon className="flex flex-shrink-0" style={{ color: thing.missing ? 'var(--text-muted)' : color }}>
    <Icon size={14} />
  </span>
}
