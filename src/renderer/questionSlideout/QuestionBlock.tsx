// The parts every question in the slide-out is built from (Panel Consistency C-26):
// the block, which collapses to its answer, and a choice row. Their paint is inline,
// so a question looks the same whether or not any panel's style sheet has loaded.
import type { CSSProperties, ReactNode } from 'react'
import { useT } from '../i18n'

/** A glyph, not text. */
export const CHECK = '✓'

/** How far under a numbered question its content starts: choice rows have their own 9px padding,
 *  so their text lines up with what starts at `text`. */
export const questionInset = (number?: number) => number === undefined ? { rows: 0, text: 0 } : { rows: 22, text: 30 }

export function QuestionBlock({ text, number, answered, open, answer, onOpen, onClose, children }: {
  text: ReactNode; number?: number; answered: boolean; open: boolean
  /** What the block collapses to once it is answered. */
  answer: ReactNode
  onOpen(): void; onClose(): void; children: ReactNode
}) {
  const t = useT()
  const collapsed = answered && !open
  return <div data-question data-answered={answered} data-collapsed={collapsed} onClick={collapsed ? onOpen : undefined} className="question-block" style={{ cursor: collapsed ? 'pointer' : undefined, padding: collapsed ? '12px 14px' : 14,
    borderBottom: '1px solid var(--border-subtle)', background: answered ? 'var(--question-answer-background, color-mix(in srgb, var(--status-working) 8%, transparent))' : undefined }}>
    <div data-question-text style={{ maxWidth: 680, display: 'flex', gap: 10, fontSize: 13, lineHeight: 1.45, color: 'var(--text-primary)', marginBottom: collapsed ? 5 : 9 }}>
      {number !== undefined && <span data-question-number className={answered ? 'contrast-fill [--contrast-fill:var(--status-working)]' : undefined}
        style={{ width: 20, height: 20, flexShrink: 0, marginTop: -1, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 650, fontVariantNumeric: 'tabular-nums',
          border: `1.5px solid ${answered ? 'var(--status-working)' : 'var(--border-strong)'}` }}>{number}</span>}
      <button type="button" className="text-left flex-1" onClick={() => collapsed ? onOpen() : answered ? onClose() : onOpen()}>{text}</button>
      {collapsed && <button type="button" className="question-change text-muted hover:text-agent" style={{ fontSize: 11, paddingLeft: 8 }} onClick={onOpen}>{t('context:questions.question.change')}</button>}
    </div>
    {collapsed ? <button type="button" data-question-answer className="text-left w-full" style={{ display: 'flex', gap: 6, paddingLeft: questionInset(number).text, fontSize: 12.5, color: 'var(--text-primary)' }} onClick={onOpen}>
      <span aria-hidden style={{ flexShrink: 0, color: 'var(--status-working)' }}>{CHECK}</span><span style={{ minWidth: 0 }}>{answer}</span>
    </button> : children}
  </div>
}

/** The mark on a choice the agent recommends. */
export function RecommendedTag({ style }: { style?: CSSProperties }) {
  const t = useT()
  return <span data-recommended style={{ flexShrink: 0, whiteSpace: 'nowrap', fontSize: 10.5, fontWeight: 600, color: 'var(--link)', ...style }}>{t('context:questions.question.recommended')}</span>
}

export function ChoiceRow({ checked, multi, inset, disabled, detail, recommended, onPick, children }: {
  checked: boolean; multi?: boolean; inset: number; disabled?: boolean
  /** A second line under the choice. */
  detail?: ReactNode
  recommended?: boolean
  onPick(): void; children: ReactNode
}) {
  return <button type="button" role={multi ? 'checkbox' : 'radio'} aria-checked={checked} disabled={disabled}
    className={`flex text-left ${detail ? 'items-start' : 'items-center'} ${disabled ? '' : 'hover:bg-surface-2'}`}
    style={{ width: `calc(100% - ${inset}px)`, marginLeft: inset, padding: '7px 9px', gap: 9, borderRadius: 7, fontSize: 12.5, lineHeight: 1.45,
      color: checked ? 'var(--text-primary)' : 'var(--text-secondary)', background: checked ? 'var(--surface-3)' : undefined, opacity: disabled ? .5 : undefined }}
    onClick={onPick}>
    <span aria-hidden className={checked && multi ? 'contrast-fill [--contrast-fill:rgb(var(--agent-rgb))]' : undefined}
      style={{ display: 'grid', placeItems: 'center', width: 13, height: 13, flexShrink: 0, marginTop: detail ? 2 : undefined, borderRadius: multi ? 3 : '50%', fontSize: 9,
        border: checked && !multi ? '4px solid rgb(var(--agent-rgb))' : `1.5px solid ${checked ? 'rgb(var(--agent-rgb))' : 'var(--text-muted)'}` }}>{checked && multi ? CHECK : null}</span>
    {detail || recommended ? <span style={{ flex: 1, minWidth: 0 }}>{recommended ? <span style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'baseline' }}><span style={{ minWidth: 0 }}>{children}</span>{' '}<RecommendedTag /></span> : children}{detail && <small style={{ display: 'block', fontSize: 11.5, color: 'var(--text-muted)' }}>{detail}</small>}</span> : children}
  </button>
}
