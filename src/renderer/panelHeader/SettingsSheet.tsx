import type { CSSProperties, ReactNode } from 'react'
import { X } from '@phosphor-icons/react'
import { HeaderIconButton } from './HeaderIconButton'
/** `closeLabel` is the close button's whole accessible name ("Close board settings"). */
export function SettingsSheet({ title, closeLabel, accent, onClose, fill = false, children }: { title: string; closeLabel: string; accent: string; onClose: () => void; /** Cover the positioned parent instead of standing beside its content. */ fill?: boolean; children: ReactNode }) {
  return <aside data-settings-sheet {...(fill ? { 'data-fill': '', tabIndex: -1 } : {})} aria-label={title} style={{ ...(fill ? {} : { width: 330, boxShadow: '-14px 0 30px var(--shadow-node)' }), '--sheet-accent': accent } as CSSProperties} className={`flex min-h-0 flex-col bg-surface-1 ${fill ? 'absolute inset-0 z-30 outline-none' : 'shrink-0 border-l border-strong'}`} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() } }}>
    <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-subtle pl-[14px] pr-[10px] text-[12px] font-semibold">{title}<HeaderIconButton className="!text-muted" label={closeLabel} onClick={onClose}><X size={15} /></HeaderIconButton></div>
    <div className="min-h-0 flex-1 overflow-y-auto pb-[10px] pt-1">{children}</div>
  </aside>
}
export function SheetSection({ title, children, hideHeading = false }: { title: string; children: ReactNode; hideHeading?: boolean }) {
  return <section aria-label={title} className="border-b border-subtle px-[14px] py-3 last:border-0">{!hideHeading && <h3 className="mb-[9px] text-[10px] font-[650] uppercase tracking-[.07em] text-muted">{title}</h3>}{children}</section>
}
export const sheetInput = 'h-[31px] w-full rounded-[6px] border border-subtle bg-surface-0 px-2 py-[6px] text-[11.5px] text-primary outline-none focus:border-[var(--sheet-accent)]'
export function SheetField({ label, value, onSave, multiline = false }: { label: string; value: string; onSave?: (value: string) => void; multiline?: boolean }) {
  const props = { 'aria-label': label, defaultValue: value, className: sheetInput, onBlur: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (event.target.value !== value) onSave?.(event.target.value) } }
  return <label className="mb-[9px] block text-[10.5px] text-muted"><span className="mb-1 block">{label}</span>{!onSave ? <span className="text-[11.5px] text-primary">{value}</span> : multiline ? <textarea key={value} {...props} className={`${sheetInput} h-[44px] leading-[1.4] text-secondary`} /> : <input key={value} {...props} />}</label>
}
