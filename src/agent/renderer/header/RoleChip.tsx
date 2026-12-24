import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useOwnerStore } from '../../../renderer/stores/ownerStore'
import { capabilityLines } from '../../../shared/capabilityLines'
import { useT } from '../../../renderer/i18n'

export function RoleChip({ workspaceId, actorId }: { workspaceId: string; actorId: string }) {
  const t = useT()
  const live = useOwnerStore(workspaceId)
  const actor = live.ownerActors?.find(item => item.id === actorId)
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  if (!actor?.role) return null
  const rect = ref.current?.getBoundingClientRect()
  return <>
    <button ref={ref} type="button" data-role-chip aria-label={t('overview:header.role', { role: actor.role })} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      className="inline-flex h-5 shrink-0 items-center rounded-[6px] border border-[var(--text-secondary)] px-2 text-[10.5px] capitalize text-primary">{actor.role}</button>
    {open && rect && createPortal(<div role="tooltip" data-browser-occluder data-role-popover className="fixed z-[9999] w-[200px] rounded-[8px] border border-strong bg-surface-4 p-[10px] text-[11px]" style={{ left: Math.min(rect.left, window.innerWidth - 208), top: rect.bottom + 4, boxShadow: '0 12px 28px var(--shadow-node)' }}>
      <div className="mb-1 font-semibold capitalize text-primary">{actor.role}</div>
      {/* eslint-disable-next-line i18next/no-literal-string -- check and cross glyphs */}
      {capabilityLines(actor.workerLaunch?.allowedTools ?? [], live.ownerGrants?.[actorId] ?? []).map(line => <div key={line.key} data-capability-line className={`mt-1 flex items-center gap-[7px] ${line.allowed ? 'text-secondary' : 'text-muted'}`}><span className="w-[10px]" style={{ color: line.allowed ? 'var(--status-working)' : undefined }}>{line.allowed ? '✓' : '✕'}</span>{line.label}</div>)}
    </div>, document.body)}
  </>
}
