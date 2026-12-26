import type { CSSProperties, ReactNode } from 'react'
import { useT } from '../../renderer/i18n'
import { FOCUS_RING } from './header/focusRing'

const hues = {
  document: 'var(--section-files)',
  map: 'var(--section-resources)',
  board: 'var(--section-resources)',
  artifact: 'var(--panel-artifact)',
  extension: 'var(--panel-extension)',
}

interface Props {
  kind: keyof typeof hues
  name: string
  sub: string
  missing?: boolean
  writing?: boolean
  icon: ReactNode
  open: () => void
  artifactId?: string
  itemId?: string
}

export function MadeCard({ kind, name, sub, missing, writing, icon, open, artifactId, itemId }: Props) {
  const t = useT()
  const state = missing ? 'not-found' : writing ? 'writing' : 'ready'
  const muted = missing ? 'text-[var(--text-muted)]' : ''
  const lightLabel = kind === 'map' || kind === 'board' || kind === 'document'
  return <button type="button" data-made-card={kind} data-testid="made-card"
    data-artifact-card={artifactId} data-artifact-card-state={artifactId ? state : undefined}
    data-item-card={itemId} data-item-card-state={itemId ? state : undefined}
    style={{ '--hue': hues[kind], borderColor: 'color-mix(in srgb,var(--hue) 45%,transparent)',
      background: 'color-mix(in srgb,var(--hue) 10%,transparent)' } as CSSProperties}
    disabled={missing || writing} onClick={open}
    aria-label={missing ? undefined : t('agent:answer.openName', { name })}
    className={`flex w-full max-w-[440px] items-center gap-3 rounded-xl border py-[10px] pl-[14px] pr-3 text-left text-primary enabled:hover:brightness-[1.08] focus-visible:outline-[var(--border-focus)] ${FOCUS_RING}`}>
    <span data-artifact-card-tile={artifactId} data-item-card-tile={itemId} className="shrink-0 text-[var(--hue)]">{icon}</span>
    <span className="flex-1 min-w-0">
      <span data-artifact-card-label={artifactId} data-item-card-label={itemId}
        className={`block truncate text-[14px] font-medium ${muted}`}>{name}</span>
      <span className="block truncate text-[12.5px] text-muted">{missing ? t('agent:answer.deleted') : sub}</span>
    </span>
    {!missing && <span data-made-open
      className={`inline-flex items-center h-[30px] px-[14px] rounded-lg bg-[var(--hue)] text-[13px] font-medium text-[#0e0e10] ${lightLabel ? '[[data-theme=light]_&]:text-white' : ''} ${writing ? 'opacity-50' : ''}`}>
      {t('agent:answer.open')}
    </span>}
  </button>
}
