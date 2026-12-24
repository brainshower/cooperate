import { useState, type ReactNode } from 'react'
import { Check, Clock, Info, Users } from '@phosphor-icons/react'
import type { ToolMessage } from './codingStore'
import { ActivityRow } from './ActivityRow'
import { buildAskUserView, type AskUserState, type AskUserView, type AskUserViewQuestion } from './askUserView'
import { useT } from '../../renderer/i18n'
import { Tooltip } from '../../renderer/ui/Tooltip'
import { phosphorIconByName } from '../../renderer/extensions/extensionIcon'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { updateAnswer, useAnswerSessions } from '../../renderer/interrupts/answerSessions'
import { initialAnswer, questionsFor, type AnswerDraft } from '../../renderer/questionSlideout/answers'
import type { Interrupt } from '../../shared/types'

/** Option lists longer than this show the picks first, with the rest behind "Show all". */
const OPTION_LIMIT = 6

type Tone = 'ok' | 'muted' | 'warn' | 'bad'
const TONE: Record<Tone, string> = {
  ok: 'var(--status-working)',
  muted: 'var(--text-secondary)',
  warn: 'var(--activity-orange)',
  bad: 'var(--status-failed)',
}

function Pill({ tone, icon, children }: { tone: Tone; icon?: ReactNode; children: ReactNode }) {
  const color = TONE[tone]
  return <span data-ask-pill={tone} className="inline-flex items-center gap-1 rounded-full px-2 text-[11px] leading-[18px] tabular-nums"
    style={{ color, background: `color-mix(in srgb, ${color} ${tone === 'muted' ? 10 : 14}%, transparent)` }}>{icon}{children}</span>
}

function usePill(view: AskUserView): ReactNode {
  const t = useT()
  const total = view.questions.length
  switch (view.state) {
    case 'waiting': return <Pill tone="warn">{t('chat:tool.askUser.pill.waiting')}</Pill>
    case 'reply': return <Pill tone="muted">{t('chat:tool.askUser.pill.reply')}</Pill>
    case 'cancel': return <Pill tone="muted">{t('chat:tool.askUser.pill.cancel')}</Pill>
    case 'decline': return <Pill tone="warn">{t('chat:tool.askUser.pill.decline')}</Pill>
    case 'timeout': return <Pill tone="warn" icon={<Clock size={10} weight="bold" aria-hidden />}>{t('chat:tool.askUser.pill.timeout')}</Pill>
    case 'stopped': return <Pill tone="bad">{t('chat:tool.askUser.pill.stopped')}</Pill>
    case 'closed': return <Pill tone="muted">{t('chat:tool.askUser.pill.closed')}</Pill>
    case 'failed': return <Pill tone="bad">{t('chat:tool.askUser.pill.failed')}</Pill>
    case 'answer': {
      const check = <Check size={10} weight="bold" aria-hidden />
      if (view.raw || total === 0) return null
      if (view.answeredCount === total || (total === 1 && view.overallNote)) return <Pill tone="ok" icon={check}>{total === 1 ? t('chat:tool.askUser.pill.answeredOne') : t('chat:tool.askUser.pill.answeredAll', { count: total })}</Pill>
      return <Pill tone="ok" icon={check}>{t('chat:tool.askUser.pill.partial', { answered: view.answeredCount, total })}</Pill>
    }
  }
}

function Banner({ tone, icon, children }: { tone: Tone; icon: ReactNode; children: ReactNode }) {
  const color = TONE[tone]
  return <div data-ask-banner={tone} className="flex items-start gap-2 rounded-md px-2.5 py-1.5 text-[12px] text-primary"
    style={{ background: tone === 'muted' ? 'var(--surface-hover)' : `color-mix(in srgb, ${color} 12%, transparent)` }}>
    <span className="mt-[2px] shrink-0" style={{ color: tone === 'muted' ? 'var(--text-muted)' : color }}>{icon}</span>
    <span className="min-w-0">{children}</span>
  </div>
}

function useBanner(view: AskUserView): ReactNode {
  const t = useT()
  const info = <Info size={14} aria-hidden />
  switch (view.state) {
    case 'reply': return <Banner tone="muted" icon={info}>{view.answeredCount ? t('chat:tool.askUser.banner.replyPicked') : t('chat:tool.askUser.banner.reply')}</Banner>
    case 'cancel': return <Banner tone="muted" icon={info}>{t('chat:tool.askUser.banner.cancel')}</Banner>
    case 'decline': return <Banner tone="warn" icon={info}>{t('chat:tool.askUser.banner.decline')}</Banner>
    case 'timeout': {
      const seconds = view.timeoutSeconds ?? 0
      const time = seconds >= 60 && seconds % 60 === 0 ? t('chat:tool.askUser.minutes', { count: seconds / 60 }) : t('chat:tool.askUser.seconds', { count: seconds })
      const plan = view.onTimeout === 'proceed' || view.onTimeout === 'abandon' || view.onTimeout === 'escalate' ? t(`chat:tool.askUser.plan.${view.onTimeout}`) : view.onTimeout
      return <Banner tone="warn" icon={<Clock size={14} aria-hidden />}>{plan ? t('chat:tool.askUser.banner.timeout', { time, plan }) : t('chat:tool.askUser.banner.timeoutNoPlan', { time })}</Banner>
    }
    case 'stopped': return <Banner tone="bad" icon={info}>{t('chat:tool.askUser.banner.stopped')}</Banner>
    case 'closed': return <Banner tone="muted" icon={info}>{t('chat:tool.askUser.banner.closed')}</Banner>
    case 'failed': return <Banner tone="bad" icon={info}>{view.error ?? t('chat:tool.askUser.banner.failed')}</Banner>
    default: return null
  }
}

function Mark({ multi, on }: { multi: boolean; on: boolean }) {
  const agent = 'rgb(var(--agent-rgb))'
  // Picked options get a check in both shapes: a circle for pick-one, a rounded square for pick-any.
  return <span aria-hidden className={`mt-[3px] grid h-[13px] w-[13px] shrink-0 place-items-center ${on ? 'contrast-fill [--contrast-fill:rgb(var(--agent-rgb))]' : ''}`}
    style={{ borderRadius: multi ? 3 : '50%', border: `1.5px solid ${on ? agent : 'var(--border-strong)'}` }}>
    {on && <Check size={9} weight="bold" />}
  </span>
}

function Options({ q, waiting }: { q: AskUserViewQuestion; waiting: boolean }) {
  const t = useT()
  const [all, setAll] = useState(false)
  const long = q.options.length > OPTION_LIMIT
  const shown = long && !all ? q.options.filter(o => q.picked.includes(o)) : q.options
  return <div className="grid gap-0.5">
    <ul className="m-0 grid list-none gap-0.5 p-0" aria-label={q.question}>
      {shown.map((label, i) => {
        const on = q.picked.includes(label)
        return <li key={`${i}-${label}`} data-ask-option={on ? 'picked' : 'offered'} aria-checked={on} role={q.multi ? 'checkbox' : 'radio'}
          className="flex min-w-0 items-start gap-2 rounded-[5px] px-2 py-[3px] text-[12.5px]"
          style={{ color: on ? 'var(--text-primary)' : waiting ? 'var(--text-secondary)' : 'var(--text-muted)', background: on ? 'rgb(var(--agent-rgb) / 0.10)' : undefined }}>
          <Mark multi={q.multi} on={on} />
          <span className="min-w-0 break-words">{label}</span>
        </li>
      })}
    </ul>
    {long && <button type="button" className="justify-self-start rounded px-2 py-0.5 text-[11.5px] text-agent hover:underline" onClick={() => setAll(v => !v)}>
      {all ? t('chat:tool.askUser.showFewer') : t('chat:tool.askUser.showAll', { count: q.options.length })}
    </button>}
  </div>
}

/** Icon choices (Extensions REQ-001.4, Build Spec C-28): the icons to draw, one per
 *  option, when every option names one the icon library knows; otherwise null and
 *  the question shows its usual text options. */
export function tileIcons(q: Pick<AskUserViewQuestion, 'options' | 'icons'>) {
  if (!q.icons || !q.options.length || q.icons.length !== q.options.length) return null
  const icons = q.icons.map(phosphorIconByName)
  return icons.every(icon => icon !== null) ? icons.map(icon => icon!) : null
}

/** The pending question this row is waiting on, with its answer so far. The row
 *  holds the tool call and the question holds no tool call id, so they are matched
 *  on what was asked; the oldest wins when two chats ask the very same thing. */
function usePendingAsk(view: AskUserView): { record: Interrupt; draft: AnswerDraft } | undefined {
  const waiting = view.state === 'waiting'
  const pending = useInterruptStore(state => state.pending)
  const same = (record: Interrupt) => {
    const asked = questionsFor(record)
    return record.source === 'ask_user' && record.state === 'pending' && asked.length === view.questions.length
      && asked.every((q, i) => q.text === view.questions[i].question && (q.choices ?? []).join('\n') === view.questions[i].options.join('\n'))
  }
  const found = waiting ? pending.filter(same).sort((a, b) => a.createdAt - b.createdAt)[0] : undefined
  // One answer serves every agent that asked the same question; it is given on the record they were merged into.
  const record = found?.mergedInto ? pending.find(other => other.id === found.mergedInto && other.state === 'pending') : found
  const id = record?.id
  const local = useAnswerSessions(state => state.sessions.find(session => session.record.id === id)?.draft)
  const shared = useInterruptStore(state => id ? state.drafts?.[id] : undefined)
  return record?.affordances.accept ? { record, draft: local ?? shared ?? initialAnswer(record) } : undefined
}

/** Picks or unpicks an option in the answer being written, the way the answer form's own options do. */
function pickOption(ask: { record: Interrupt; draft: AnswerDraft }, index: number, label: string, multi: boolean): void {
  const count = questionsFor(ask.record).length
  const current = ask.draft.selected[index] ?? []
  const next = !multi ? [label] : current.includes(label) ? current.filter(value => value !== label) : [...current, label]
  updateAnswer(ask.record.id, { draft: { ...ask.draft,
    selected: Array.from({ length: count }, (_, i) => i === index ? next : ask.draft.selected[i] ?? []),
    texts: Array.from({ length: count }, (_, i) => ask.draft.texts[i] ?? '') } })
}

/** One icon choice: 44×44, named by its label. A button only while the question can still be answered here. */
function Tile({ label, on, multi, onPick, children }: { label: string; on: boolean; multi: boolean; onPick?: () => void; children: ReactNode }) {
  const style = { border: `1px solid ${on ? 'var(--focus-blue)' : 'var(--border-strong)'}`, background: 'var(--surface-0)', color: 'var(--panel-extension)' }
  return onPick
    ? <button type="button" onClick={onPick} data-ask-tile={on ? 'picked' : 'offered'} role={multi ? 'checkbox' : 'radio'} aria-checked={on} aria-label={label}
        className="grid h-[44px] w-[44px] shrink-0 cursor-pointer place-items-center rounded-[9px] p-0" style={style}>{children}</button>
    : <span data-ask-tile={on ? 'picked' : 'offered'} role={multi ? 'checkbox' : 'radio'} aria-checked={on} aria-label={label}
        className="grid h-[44px] w-[44px] shrink-0 place-items-center rounded-[9px] p-0" style={style}>{children}</span>
}

function IconTiles({ q, icons, picked, onPick }: { q: AskUserViewQuestion; icons: NonNullable<ReturnType<typeof tileIcons>>; picked: string[]; onPick?: (label: string) => void }) {
  return <div data-ask-tiles role={q.multi ? 'group' : 'radiogroup'} aria-label={q.question} className="flex flex-wrap gap-2">
    {q.options.map((label, i) => {
      const Glyph = icons[i]
      const on = picked.includes(label)
      return <Tooltip key={`${i}-${label}`} label={label}>
        <Tile label={label} on={on} multi={q.multi} onPick={onPick ? () => onPick(label) : undefined}><Glyph size={20} aria-hidden /></Tile>
      </Tooltip>
    })}
  </div>
}

function Note({ label, text }: { label: string; text: string }) {
  return <div className="grid gap-0.5" data-ask-note>
    <span className="text-[10px] uppercase tracking-[.06em] text-muted">{label}</span>
    <span className="whitespace-pre-wrap break-words border-l-2 pl-2.5 text-[12.5px] text-primary" style={{ borderColor: 'rgb(var(--agent-rgb))' }}>{text}</span>
  </div>
}

function Question({ q, index, solo, state, ask }: { q: AskUserViewQuestion; index: number; solo: boolean; state: AskUserState; ask?: { record: Interrupt; draft: AnswerDraft } }) {
  const t = useT()
  const waiting = state === 'waiting'
  const icons = tileIcons(q)
  const kind = q.options.length ? q.multi ? t('chat:tool.askUser.kind.any') : t('chat:tool.askUser.kind.one') : t('chat:tool.askUser.kind.text')
  // Only an answered or replied ask has gaps worth flagging; skipped, declined and stopped asks say so in the banner.
  const gap = !q.answered && (state === 'answer' || state === 'reply')
  return <li data-ask-question={q.answered ? 'answered' : 'open'} className="grid gap-x-2.5 border-t border-subtle py-3 first:border-t-0 first:pt-0 last:pb-0"
    style={{ gridTemplateColumns: solo ? 'minmax(0,1fr)' : '18px minmax(0,1fr)' }}>
    {!solo && <span aria-hidden className={`mt-px grid h-[18px] w-[18px] place-items-center rounded-full text-[10px] font-semibold tabular-nums ${q.answered ? 'contrast-fill [--contrast-fill:var(--status-working)]' : ''}`}
      style={q.answered
        ? { border: '1.5px solid var(--status-working)' }
        : { border: '1.5px solid var(--border-strong)', color: 'var(--text-muted)' }}>{index + 1}</span>}
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-[12.5px] text-secondary">{q.question}</span>
        <span className="whitespace-nowrap text-[10.5px] text-muted">{kind}</span>
        {gap && <span className="whitespace-nowrap text-[10.5px]" style={{ color: 'var(--activity-orange)' }}>
          {state === 'reply' ? t('chat:tool.askUser.answeredInChat') : t('chat:tool.askUser.notAnswered')}
        </span>}
      </div>
      {icons
        ? <IconTiles q={q} icons={icons} picked={ask ? ask.draft.selected[index] ?? [] : q.picked} onPick={ask ? label => pickOption(ask, index, label, q.multi) : undefined} />
        : q.options.length > 0 && <Options q={q} waiting={waiting} />}
      {q.typed && <div className="grid gap-0.5" data-ask-typed>
        <span className="text-[10px] uppercase tracking-[.06em] text-muted">{t('chat:tool.askUser.yourAnswer')}</span>
        <span className="whitespace-pre-wrap break-words rounded-md border border-subtle px-2.5 py-1 text-[12.5px] text-primary" style={{ background: 'var(--surface-hover)' }}>{q.typed}</span>
      </div>}
      {q.note && <Note label={t('chat:tool.askUser.yourNote')} text={q.note} />}
    </div>
  </li>
}

export function AskUserToolView({ msg, shimmer, defaultOpen }: { msg: ToolMessage; shimmer?: boolean; defaultOpen?: boolean }) {
  const t = useT()
  const view = buildAskUserView(msg)
  const [toggled, setToggled] = useState<boolean>()
  const ask = usePendingAsk(view)
  const pill = usePill(view)
  const banner = useBanner(view)
  const running = view.state === 'waiting'
  const first = view.questions[0]?.question ?? ''
  const more = view.questions.length - 1
  const subject = first ? <>{first}{more > 0 && <span className="text-muted"> {t('chat:tool.askUser.more', { count: more })}</span>}</> : undefined
  const hasDetails = view.questions.length > 0 || !!view.raw || !!banner
  const solo = view.questions.length === 1
  // Icon choices are picked here, so a waiting question that has them starts open.
  const expanded = toggled ?? defaultOpen ?? (running && view.questions.some(q => tileIcons(q) !== null))

  return <div className="text-[12px] cate-fade-in" data-tool-name="ask_user" data-ask-state={view.state}>
    <ActivityRow family="question" verb={running ? t('chat:activity.verb.ask.running') : t('chat:activity.verb.ask.done')}
      subject={subject} meta={pill} running={running} sweep={running || shimmer}
      expanded={expanded} onToggle={hasDetails ? () => setToggled(!expanded) : undefined} />
    {/* A light tint sets the answers apart from the chat; built from theme tokens so it holds in every theme. */}
    {expanded && hasDetails && <div data-ask-answers className="mt-1.5 grid cursor-text select-text gap-2.5 rounded-lg border border-subtle px-3.5 py-3"
      style={{ marginLeft: 22, background: 'color-mix(in srgb, var(--text-primary) 3.5%, transparent)' }}>
      {view.raw
        ? <pre className="whitespace-pre-wrap break-words font-sans text-[11px] text-primary/80">{view.raw}</pre>
        : <>
          {banner}
          {/* With one question, a decline or timeout banner already says everything the list would. */}
          {!(solo && !view.questions[0].options.length && banner && !view.questions[0].answered) &&
            <ol className="m-0 grid list-none p-0">{view.questions.map((q, i) => <Question key={i} q={q} index={i} solo={solo} state={view.state} ask={ask} />)}</ol>}
          {view.overallNote && <Note label={t('chat:tool.askUser.yourNotes')} text={view.overallNote} />}
          {view.mergedNames?.length ? <Banner tone="muted" icon={<Users size={14} aria-hidden />}>{t('chat:tool.askUser.banner.merged', { names: view.mergedNames.join(', ') })}</Banner> : null}
        </>}
    </div>}
  </div>
}
