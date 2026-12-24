import { restoreChat } from '../../agent/renderer/restoreChat'
import { Archive, X } from '@phosphor-icons/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Chat } from '../../shared/types'
import { ChatDate } from '../../agent/renderer/ChatDate'
import { useT } from '../i18n'
import { useHostWindow } from '../lib/hostWindow'
import { openChat } from '../lib/agent/openChat'

const action = 'h-8 min-w-8 rounded-lg px-2 text-[13px] hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]'

export function ArchivedChatsList({ chats, workspaceId, rootPath, onDelete, confirming }: {
  chats: Chat[]
  workspaceId: string
  rootPath: string
  onDelete: (chat: Chat) => void
  confirming: boolean
}) {
  const t = useT()
  const { doc, win } = useHostWindow()
  const entry = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  function close() {
    setOpen(false)
    entry.current?.focus()
  }
  useLayoutEffect(() => {
    const button = entry.current
    const card = list.current
    if (!open || !button || !card) return
    const position = () => {
      const side = button.closest('[data-nav-sidebar]') ?? button
      const left = Math.min(side.getBoundingClientRect().right + 4, win.innerWidth - card.offsetWidth - 12)
      const top = Math.min(button.getBoundingClientRect().top - 57, win.innerHeight - card.offsetHeight - 12)
      card.style.left = Math.max(12, left) + 'px'
      card.style.top = Math.max(12, top) + 'px'
    }
    position()
    if (!confirming && !card.contains(doc.activeElement)) card.querySelector<HTMLButtonElement>('[data-testid="archived-title"]')?.focus()
    const outside = (event: PointerEvent) => {
      if (!confirming && !card.contains(event.target as Node) && !button.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (!confirming && event.key === 'Escape') {
        event.stopPropagation()
        event.preventDefault()
        close()
      }
    }
    win.addEventListener('resize', position)
    doc.addEventListener('pointerdown', outside, true)
    doc.addEventListener('keydown', escape, true)
    return () => {
      win.removeEventListener('resize', position)
      doc.removeEventListener('pointerdown', outside, true)
      doc.removeEventListener('keydown', escape, true)
    }
  }, [open, confirming, chats.length, doc, win])
  return <div className="mx-0.5 mt-2.5 border-t border-subtle pt-1.5">
    <button ref={entry} type="button" data-testid="archived-entry" aria-expanded={open} onClick={() => setOpen(!open)}
      className="flex h-9 w-full items-center gap-2.5 rounded-lg pl-[22px] pr-3 text-[14.5px] text-secondary hover:bg-hover">
      <Archive size={15} className="text-muted"/>{t('workspace:sidebar.nav.archived')}
    </button>
    {open && createPortal(<div ref={list} data-testid="archived-list" role="dialog" aria-label={t('workspace:sidebar.nav.archivedList.title')}
      className="fixed z-[100000] max-h-[calc(100vh-24px)] w-[728px] max-w-[calc(100vw-48px)] overflow-y-auto rounded-[14px] border border-strong bg-surface-1 px-[22px] pb-3 pt-1.5 text-sm leading-normal text-primary shadow-[0_18px_48px_var(--shadow-node)]">
      <div className="flex h-[54px] items-center justify-between">
        <h3 className="text-base font-semibold">{t('workspace:sidebar.nav.archivedList.title')}</h3>
        <button type="button" aria-label={t('common:modal.close')} className={action + ' text-muted'} onClick={close}><X size={16}/></button>
      </div>
      {chats.map(chat => <div key={chat.id} data-testid={'archived-row-' + chat.id} className="flex items-center gap-2.5 border-t border-subtle py-3">
        <button type="button" data-testid="archived-title" className="flex-1 truncate text-left hover:underline"
          onClick={() => { setOpen(false); void openChat(workspaceId, rootPath, chat.id) }}>{chat.title}</button>
        <div className="w-32"><ChatDate at={chat.archivedAt!}/></div>
        <button type="button" data-testid="archived-restore" className={action + ' text-link'}
          onClick={() => { void restoreChat(workspaceId, rootPath, chat.id) }}>{t('workspace:sidebar.nav.archivedList.restore')}</button>
        <button type="button" data-testid="archived-delete" className={action + ' text-secondary'}
          onClick={() => onDelete(chat)}>{t('workspace:sidebar.nav.archivedList.delete')}</button>
      </div>)}
    </div>, doc.body)}
  </div>
}
