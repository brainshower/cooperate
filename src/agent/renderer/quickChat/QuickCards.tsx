import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { useState, type ComponentProps, type ReactNode } from 'react'
import { useT } from '../../../renderer/i18n'
import { MessageRow } from '../ChatMessageRow'
import { ExtensionInstallCard } from '../ExtensionInstallCard'
import type { CodingMessage, ToolMessage } from '../codingStore'
import { FOCUS_RING } from '../header/focusRing'

export type PlanActions = Pick<ComponentProps<typeof MessageRow>, 'onImplementPlan' | 'onRefinePlan' | 'onClearAndImplement'>

// Decisions and explicit references must be reachable without opening Details.
export function inlineCard(message: CodingMessage) {
  return message.type === 'tool' && (message.status === 'error' || message.status === 'denied' ||
    ['extension_add', 'show_target', 'external_tools_propose', 'plan_complete', 'create_coding_agent',
      'media_frame', 'pptx_render'].includes(message.name))
}

export function QuickToolCard({ msg, running, last, ...actions }: PlanActions & {
  msg: ToolMessage; running: boolean; last: boolean
}) {
  if (msg.name === 'extension_add') return <ExtensionInstallCard msg={msg} hideResult/>
  return <MessageRow msg={msg} agentRunning={running} isLast={last && !!actions.onImplementPlan} {...actions}/>
}

export function QuickDetails({ children }: { children: ReactNode }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const Icon = open ? CaretDown : CaretRight
  return <div className="mb-3.5 min-w-0 space-y-3">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className={`${FOCUS_RING} inline-flex items-center gap-1 rounded text-sm text-muted hover:text-primary`}>
      <Icon aria-hidden size={12}/>{t('agent:view.detailsLabel')}
    </button>
    {open && children}
  </div>
}
