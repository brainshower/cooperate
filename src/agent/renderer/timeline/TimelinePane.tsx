import { FOCUS_RING } from '../header/focusRing'
import { Fragment, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, X } from '@phosphor-icons/react'
import { useT } from '../../../renderer/i18n'
import DockResizeHandle from '../../../renderer/docking/DockResizeHandle'
import { formatPaneTime } from '../../../renderer/shared/paneTimestamp'
import { useUIStore } from '../../../renderer/stores/uiStore'
import type { ChatTimelineFile } from '../../../shared/timeline'
import { pauseLabel } from '../pauseLabel'
import { tint } from './TimelineShading'

export function useTimeline(root?: string, id?: string) {
  const [value, set] = useState<{root:string; file:ChatTimelineFile} | null>(null)
  useEffect(() => {
    if (!root || !id || !window.electronAPI?.projectTimelineLoad) return
    let version = 0
    const load = () => {
      const request = ++version
      void window.electronAPI.projectTimelineLoad(root, id).then(file => {
        if (request === version) set(file ? { root, file } : null)
      }).catch(() => { if (request === version) set(null) })
    }
    const unsubscribe = window.electronAPI.onProjectTimelineChanged((path, chat) => {
      if (root === path && chat === id) load()
    })
    load()
    return () => { ++version; unsubscribe() }
  }, [root, id])
  return value && value.root === root && value.file.chatId === id ? value.file : undefined
}

function dayName(date: Date, today: Date) {
  return date.toLocaleDateString('en-US',{ weekday:'long', month:'long', day:'numeric', year:date.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

const failureKey = {
  'no-key': 'agent:timeline.failed.noKey',
  'model-gone': 'agent:timeline.failed.modelGone',
  unreachable: 'agent:timeline.failed.unreachable',
  'no-answer': 'agent:timeline.failed.noAnswer',
} as const

import type { CodingMessage } from '../codingStore'
import { FAILURE_THRESHOLD } from '../../../shared/timeline/limits'

interface Props {
  messages?: CodingMessage[]
  data: ChatTimelineFile
  model: string
  active: number
  overlay: boolean
  onSelect: (index: number) => void
  onClose: () => void
}

export function TimelinePane({messages, data, model, active, overlay, onSelect, onClose}: Props) {
  const t = useT()
  const [width, resize] = useState(320)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate()-1)
  const same = (a:Date,b:Date) => a.toDateString() === b.toDateString()
  const { entries, failures } = data
  const priorEnd=new Map<string,number>()
  const priorByTurn = new Map<number, number>()
  let turn = 0
  let last:number|undefined
  for (const message of messages ?? []) {
    if (message.type === 'user' && message.text.trim()) {
      turn++
      if (last !== undefined) {
        priorByTurn.set(turn, last)
        if (message.entryId) priorEnd.set(message.entryId, last)
      }
    }
    if ('createdAt' in message && message.createdAt!==undefined) last=message.createdAt
  }
  return <aside data-timeline-pane aria-label={t('agent:timeline.title')}
    className="flex min-h-0 shrink-0 flex-col border-r border-subtle bg-surface-1 text-muted"
    style={{ width, maxWidth:'100%', position:overlay?'absolute':'relative', left:0, top:0, bottom:0,
      zIndex:overlay ? 21 : undefined, boxShadow:overlay ? '0 16px 40px var(--shadow-node)' : undefined }}>
    <div className="absolute -right-[3px] inset-y-0 z-10 w-[5px]">
      <DockResizeHandle direction="horizontal" onResize={delta => resize(old => Math.min(480, Math.max(240, old + delta)))} onDoubleClick={() => resize(320)}/>
    </div>
    <div className="flex shrink-0 items-center gap-1.5 border-b border-subtle px-2.5 py-2 text-[11px] uppercase tracking-[.6px]">
      {t('agent:timeline.title')}
      <button type="button" className={`${FOCUS_RING} ml-auto rounded hover:text-primary`} onClick={onClose} aria-label={t('agent:timeline.close')}><X size={13}/></button>
    </div>
    <div data-timeline-list className="flex-1 overflow-y-auto pb-2.5">
      {!entries.length && <p className="px-4 py-[18px] text-[13.5px] leading-[1.5]">{t('agent:timeline.empty')}</p>}
      {entries.map((entry,index) => {
        const date = new Date(entry.startedAt)
        const previous = entries[index-1]
        const newDay = !previous || !same(date,new Date(previous.startedAt))
        const gap = !newDay && pauseLabel(entry.startedAt - (priorEnd.get(entry.startEntryId) ?? priorByTurn.get(entry.start) ?? previous.startedAt), t)
        return <Fragment key={entry.id}>
          {newDay && <h3 className={'mx-4 mt-[22px] mb-2.5 border-b border-strong pb-2 text-center text-xs italic ' + (same(date,today) ? 'uppercase' : '')}>
            {same(date,today) ? t('agent:timeline.today') : same(date,yesterday) ? t('agent:timeline.yesterday') :
              dayName(date, today)}
          </h3>}
          {gap && <div className="flex flex-col items-center gap-1 p-3.5 pb-4 text-xs italic"><ArrowUp className="opacity-80" size={12}/>{gap}<ArrowDown className="opacity-80" size={12}/></div>}
          <button type="button" data-timeline-entry aria-current={index === active} style={tint(index,index === active)}
            className={`${FOCUS_RING} focus-visible:ring-inset block w-full py-[9px] pl-4 pr-3.5 text-left text-secondary hover:bg-hover aria-[current=true]:text-primary`}
            onClick={() => onSelect(index)} onKeyDown={event => {
              const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
              if (!delta) return
              event.preventDefault()
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[index+delta]?.focus()
            }}>
            <span className="block text-[13.5px] leading-[1.4]">{entry.label}</span>
            <time className="block text-xs text-muted tabular-nums">{formatPaneTime(date)}</time>
          </button>
        </Fragment>
      })}
    </div>
    {failures.count >= FAILURE_THRESHOLD && <div data-timeline-failure className="mx-3 mb-3 border-t border-subtle px-3 py-2.5 text-[12.5px] leading-[1.5] text-muted">
      {t(failureKey[failures.reason ?? 'no-answer'], { model })}{' '}
      <button type="button" className={`${FOCUS_RING} text-[var(--link)] underline underline-offset-[3px]`} onClick={() =>
        useUIStore.getState().openSettings({ screen:'global', section:'ai', anchor:'timeline-model' })}>{t('agent:timeline.failed.link')}</button>
    </div>}
  </aside>
}
