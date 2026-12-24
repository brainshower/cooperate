import { ChatCircle, TerminalWindow } from '@phosphor-icons/react'
import type { ServerWorkItem } from '../../shared/types'
import { useT } from '../i18n'

// The work running on a server too old to join (Always-On Server REQ-005 AC2,
// AC3; Build Spec C-2), listed on the update card (C-1) so the person sees what
// an update would stop: chats first, then terminals, at most four rows and then
// "and N more". Names are the person's own titles; nothing internal (INV-11).

export const WORK_ROWS_SHOWN = 4

/** Chats before terminals, each in the order the server gave (most recent first). */
export function orderedWork(work: readonly ServerWorkItem[]): ServerWorkItem[] {
  return [...work.filter(item => item.kind === 'chat'), ...work.filter(item => item.kind === 'terminal')]
}

export function ServerUpdateChoice({ work }: { work: readonly ServerWorkItem[] }): JSX.Element | null {
  const t = useT()
  if (work.length === 0) return null
  const ordered = orderedWork(work)
  const shown = ordered.slice(0, WORK_ROWS_SHOWN)
  const more = ordered.length - shown.length
  const state = (item: ServerWorkItem) => {
    if (item.kind === 'terminal') {
      return item.process ? t('common:runtimeLock.workTerminal', { process: item.process }) : t('common:runtimeLock.workRunning')
    }
    return item.state === 'waitingForYou' ? t('common:runtimeLock.workWaitingForYou') : t('common:runtimeLock.workAnswering')
  }
  const name = (item: ServerWorkItem) => item.name || t(item.kind === 'chat' ? 'common:panels.cateAgent.label' : 'common:panels.terminal.label')
  return (
    <div data-card-work className="w-full flex flex-col gap-1.5 px-3 py-2.5 rounded-lg bg-surface-2 border border-subtle text-left text-[11px] leading-[16.5px]">
      {shown.map((item, index) => (
        <div key={`${item.kind}-${index}`} data-work-row={item.kind} className="flex items-center gap-2 min-w-0">
          {item.kind === 'chat'
            ? <ChatCircle size={13} className="flex-none text-muted" />
            : <TerminalWindow size={13} className="flex-none text-muted" />}
          <span data-work-name className="flex-1 min-w-0 truncate text-primary">{name(item)}</span>
          <span data-work-state className="flex-none text-muted">{state(item)}</span>
        </div>
      ))}
      {more > 0 && (
        <div data-work-row="more" className="flex items-center gap-2 min-w-0 text-muted">
          {t('common:runtimeLock.workMore', { count: more })}
        </div>
      )}
    </div>
  )
}
