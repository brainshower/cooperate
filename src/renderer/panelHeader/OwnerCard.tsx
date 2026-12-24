import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { Actor } from '../../shared/types'
import type { OwnerPresentation } from '../../shared/ownerPresentation'
import { capabilityLines } from '../../shared/capabilityLines'
import { contributors } from '../../shared/contributors'
import type { OwnerHistoryRow } from '../../shared/ownerHistory'
import { OwnerMark } from './OwnerDot'
import { InvitePicker } from './InvitePicker'
import { TitleControlPopup } from './TitleControlPopup'
import { useT } from '../i18n'

/** Glyphs, not text. */
const ALLOWED_GLYPH = '✓'
const DENIED_GLYPH = '✕'
/** Date formatting, out of scope for the string migration. */
const historyDate = (timestamp: string) => new Date(timestamp).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
const historyTime = (timestamp: string) => new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
export interface OwnerCardData {
  actors: Actor[]; presentation: OwnerPresentation; owner: string; creator?: string; createdAt?: string
  participants?: string[]; worked: string[]; invited?: string[]; visibility?: string; history: OwnerHistoryRow[]; grants?: string[]
  canManage?: boolean; assigned?: Record<string, number>
  onInvite?: (id: string) => Promise<unknown>; onRemove?: (id: string) => Promise<unknown>
}
export function OwnerCard({ data, onClose, trigger, titleTrigger, accent }: { data: OwnerCardData; onClose: () => void; trigger: HTMLElement | null; titleTrigger?: RefObject<HTMLElement>; accent?: CSSProperties }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [picker, setPicker] = useState(false)
  const [removing, setRemoving] = useState<Actor | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const outside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node) && !trigger?.contains(event.target as Node)) onClose() }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); if (picker) { setPicker(false); return }; if (removing) { setRemoving(null); return }; onClose(); (trigger?.querySelector('button') ?? trigger)?.focus() } }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape, true) }
  }, [onClose, trigger, picker, removing])
  const { actors, presentation } = data
  const owner = presentation.dot
  const rows = contributors({ ...data, actors })
  const candidates = actors.filter(actor => actor.kind === 'agent' && !actor.endedAt && actor.id !== data.owner && !data.participants?.includes(actor.id))
  const section = 'border-b border-subtle px-[14px] py-3 last:border-0'
  const heading = 'mb-[9px] flex justify-between text-[10px] font-[650] uppercase tracking-[.07em] text-muted'
  const name = (id?: string) => actors.find(actor => actor.id === id)?.displayName ?? id
  const starter = owner?.startedBy
  const starterName = starter?.kind === 'actor' ? name(starter.actorId) : starter?.kind === 'extension' || starter?.kind === 'background' ? undefined : name(owner?.parentActorId)
  const startedBy = starter?.kind === 'extension' ? t('context:owner.card.startedBy.extension') : starter?.kind === 'background' ? t('context:owner.card.startedBy.background') : starterName ? t('context:owner.card.startedBy.actor', { name: starterName }) : undefined
  async function remove(actor: Actor) {
    if (busy) return
    setBusy(true); setError('')
    try { await data.onRemove?.(actor.id); setRemoving(null) } catch (reason) { setError(String(reason)) } finally { setBusy(false) }
  }
  const card = <div ref={ref} role="dialog" aria-label={t('context:owner.card.label')} data-browser-occluder className={`${titleTrigger ? 'max-w-[calc(100vw-16px)] whitespace-normal' : 'absolute right-2 top-[39px] z-50 max-w-[calc(100%-16px)]'} w-[300px] overflow-y-auto rounded-[10px] border border-strong bg-surface-2 text-primary`} style={{ ...accent, maxHeight: titleTrigger ? 'min(540px, calc(100vh - 80px))' : 'calc(100% - 55px)', boxShadow: '0 18px 40px var(--shadow-node)' }}
    onMouseDown={titleTrigger ? event => event.stopPropagation() : undefined} onClick={titleTrigger ? event => event.stopPropagation() : undefined}>
    {owner && <>
      <section data-owner-section="Owner" className="flex items-center gap-[10px] border-b border-subtle p-3">
        <OwnerMark actor={owner} parent={presentation.parentDot} size={22} />
        <div className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]"><div className="mb-1.5 text-[12.5px] font-semibold">{owner.displayName}</div>
          <div className="text-[10.5px] text-muted">{owner.kind === 'human' ? t('context:owner.card.ownerPerson') : presentation.parentDot?.displayName !== undefined ? t('context:owner.card.ownerParent', { parent: presentation.parentDot.displayName }) : t('context:owner.card.ownerAgent')}</div>
          {startedBy && <div className="text-[10.5px] text-muted">{startedBy}</div>}
          {data.creator && <div className="text-[10.5px] text-muted">{t('context:owner.card.createdBy', { name: name(data.creator) })}</div>}
          {data.createdAt && <div className="text-[10.5px] text-muted">{t('context:owner.card.created', { date: new Date(data.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) })}</div>}
        </div>
      </section>
      {owner.role && <section data-owner-section="Role" className={section}><h3 className={heading}>{t('context:owner.card.role')}</h3><div data-role-name className="-mx-[2px] min-h-[28px] py-[5px] text-[11.5px] capitalize">{owner.role}</div>{capabilityLines(owner.workerLaunch?.allowedTools ?? [], data.grants ?? []).map((line, index) => <div data-capability-line key={line.key} className={`${index > 0 ? 'mt-1' : ''} flex items-center gap-[7px] text-[11px] ${line.allowed ? 'text-secondary' : 'text-muted'}`}><span className="w-[10px]" style={{ color: line.allowed ? 'var(--status-working)' : undefined }}>{line.allowed ? ALLOWED_GLYPH : DENIED_GLYPH}</span>{line.label}</div>)}</section>}
    </>}
    <section data-owner-section="Contributors" className={section}><h3 className={heading}>{t('context:owner.card.contributors')}<span className="font-normal normal-case tracking-normal">{data.visibility && (data.visibility === 'private' ? t('context:owner.card.visibility.private') : t('context:owner.card.visibility.workspace'))}</span></h3>
      {rows.map(({ actor, tags }) => <div key={actor.id} className="group flex h-[28px] items-center gap-2 rounded-[6px] px-[6px] text-[11.5px] hover:bg-surface-3"><OwnerMark actor={actor} parent={actors.find(a => a.id === actor.parentActorId)} size={10} /><span className="truncate">{actor.displayName}</span>{tags.length > 0 && <span className="ml-auto rounded border border-subtle px-[5px] text-[9.5px] text-muted" style={tags.some(tag => tag.id === 'invited') ? { color: 'var(--owner-accent)', borderColor: 'color-mix(in srgb, var(--owner-accent) 40%, transparent)' } : undefined}>{tags.map(tag => tag.id === 'chain' ? tag.text : t(`context:owner.tags.${tag.id}`)).join(' · ')}</span>}{data.canManage && data.onRemove && actor.id !== data.owner && data.participants?.includes(actor.id) && <button disabled={busy} aria-label={t('context:owner.card.removeContributor', { name: actor.displayName })} className="ml-2 text-[13px] opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => { if (data.assigned?.[actor.id]) setRemoving(actor); else void remove(actor) }}>×</button>}</div>)}
      {removing && <div className="my-1 rounded-[7px] bg-surface-3 p-2 text-[11px]">{t('context:owner.card.removeConfirm', { name: removing.displayName, count: data.assigned?.[removing.id] ?? 0 })}<div className="mt-2 flex justify-end gap-2"><button onClick={() => setRemoving(null)} className="h-[22px] rounded border border-subtle px-2 text-secondary">{t('context:owner.card.cancel')}</button><button disabled={busy} onClick={() => { void remove(removing) }} className="h-[22px] rounded contrast-fill [--contrast-fill:var(--status-failed)] px-2">{t('context:owner.card.remove')}</button></div></div>}
      {data.canManage && data.onInvite && candidates.length > 0 && <button className="h-[28px] px-[6px] text-[11.5px] text-muted" onClick={() => setPicker(!picker)}>{t('context:owner.card.invite')}</button>}
      {picker && data.onInvite && <InvitePicker actors={candidates} allActors={actors} onInvite={data.onInvite} onClose={() => setPicker(false)} />}
      {error && <p role="alert" className="text-[10.5px] text-[var(--status-failed)]">{error}</p>}
    </section>
    {owner && data.history.length > 0 && <section data-owner-section="History" className={section}><h3 className={heading}>{t('context:owner.card.history')}</h3>{data.history.slice(0, 20).map((row, index) => <div key={`${row.timestamp}:${index}`} data-owner-history-row className="-mx-[2px] flex min-h-[27px] items-center gap-[7px] py-[5px] text-[11.5px] text-secondary">{actors.find(actor => actor.id === row.actor) && <OwnerMark actor={actors.find(actor => actor.id === row.actor)!} size={9} />}<span className="min-w-0 flex-1">{row.label}</span><time dateTime={row.timestamp} title={historyDate(row.timestamp)} className="shrink-0 text-[10px] text-muted">{historyTime(row.timestamp)}</time></div>)}</section>}
  </div>
  return titleTrigger ? <TitleControlPopup trigger={titleTrigger} width={300} align="start">{card}</TitleControlPopup> : card
}
export const ownerAccent = (kind: 'board' | 'map'): CSSProperties => ({ '--owner-accent': `var(--panel-${kind === 'board' ? 'kanban' : 'map'})` } as CSSProperties)
