import { useRef, useState } from 'react'
import type { Actor } from '../../shared/types'
import { actorChain } from '../../shared/ownerPresentation'
import { OwnerMark } from './OwnerDot'
import { useT } from '../i18n'
export function InvitePicker({ actors, allActors, onInvite, onClose }: { actors: Actor[]; allActors: Actor[]; onInvite: (id: string) => Promise<unknown>; onClose: () => void }) {
  const t = useT()
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  return <div data-browser-occluder className="mt-[6px] mb-[2px] rounded-[9px] border border-strong bg-surface-2 p-[6px]" style={{ boxShadow: '0 12px 28px var(--shadow-node)' }}>
    <input autoFocus aria-label={t('context:owner.invite.filterLabel')} placeholder={t('context:owner.invite.filterPlaceholder')} value={filter} onChange={event => setFilter(event.target.value)} className="w-full rounded-[6px] border bg-surface-0 px-2 py-[5px] text-[11.5px]" style={{ borderColor: 'var(--owner-accent)' }} />
    <div className="px-[6px] pb-[3px] pt-2 text-[9.5px] font-[650] tracking-[.07em] text-muted">{t('context:owner.invite.agents')}</div>
    {actors.filter(actor => actor.displayName.toLowerCase().includes(filter.toLowerCase())).map(actor => <button key={actor.id} disabled={busy} className="flex h-[28px] w-full items-center gap-2 rounded-[6px] px-[6px] text-[11.5px] hover:bg-surface-4" onClick={async () => {
      if (locked.current) return
      locked.current = true; setBusy(true); setError('')
      try { await onInvite(actor.id); onClose() } catch (reason) { setError(String(reason)); locked.current = false; setBusy(false) }
    }}><OwnerMark actor={actor} parent={allActors.find(a => a.id === actor.parentActorId)} size={10} />{actor.displayName}<span className="ml-auto text-[10px] text-muted">{actor.parentActorId ? actorChain(actor, allActors) : ''}</span></button>)}
    {error && <p role="alert" className="text-[10.5px] text-[var(--status-failed)]">{error}</p>}
  </div>
}
