import { CaretLeft, ClockCounterClockwise } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { previousQuickChats } from '../../../shared/chatHistory'
import { stripContextBlocks } from '../../../shared/contextCapture'
import type { Chat } from '../../../shared/types'
import { useT } from '../../../renderer/i18n'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { ConfirmDialog } from '../../../renderer/ui/ConfirmDialog'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { ChatDate } from '../ChatDate'
import type { CodingMessage } from '../codingStore'
import { deleteChat } from '../deleteChat'
import { FOCUS_RING } from '../header/focusRing'
import { QuickChatBody } from './QuickChatBody'

const icon = `${FOCUS_RING} grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-primary`

export function useQuickHistory(workspaceId: string, rootPath?: string, chatId?: string | null, tabs = false) {
  const t = useT()
  const chats = useChatsStore(state => rootPath ? state.chatsByRoot[rootPath] : undefined)
  const current = chats?.find(c => c.id === chatId)
  const rows = current && !current.archivedAt ? previousQuickChats(chats ?? [], current.quickSubject) : []
  const [view, setView] = useState<{ owner: string; selected?: string }>()
  const open = !!(rows.length && view && view.owner === chatId)
  const selected = open && rows.find(row => row.id === view?.selected)
  useEffect(() => {
    if (!open && view) setView(undefined)
  }, [open, view])
  const name = t('canvas:attachedChat.previous')
  const title = selected ? t('canvas:attachedChat.subject', { name: selected.quickSubject?.name }) : name
  const list = () => setView({ owner: chatId! })
  const exit = () => setView(undefined)
  const button = rows.length > 0 && <Tooltip label={name}>
    <button type="button" data-testid="quick-history" aria-label={name} aria-pressed={open}
      className={icon + ' aria-pressed:bg-surface-3 aria-pressed:text-primary'} onClick={open ? exit : list}>
      <ClockCounterClockwise size={15}/>
    </button>
  </Tooltip>
  const back = <button type="button" data-testid="previous-quick-back" className={icon + (tabs ? '' : ' -ml-2.5')}
    aria-label={selected ? t('canvas:attachedChat.backToList') : t('canvas:attachedChat.backToQuick')} onClick={selected ? list : exit}>
    <CaretLeft size={16}/>
  </button>
  const body = open && rootPath && <>
    {tabs && <div className="flex h-11 shrink-0 items-center gap-1.5 pl-2 pr-3 text-[13.5px] font-semibold text-primary">
      {back}<span className="truncate">{title}</span>
    </div>}
    {selected ? <QuickChatBody key={selected.id} chatId={selected.id} readOnly workspaceId={workspaceId} rootPath={rootPath} onClose={list}/>
      : <div data-testid="previous-quick-list" className={`min-h-0 flex-1 overflow-y-auto px-[18px] text-[15px] leading-[1.6] text-secondary ${tabs ? '' : 'pt-2 pb-1'}`}>
        {rows.map(row => <PreviousRow key={row.id} chat={row} workspaceId={workspaceId} rootPath={rootPath}
          select={() => setView({ owner: chatId!, selected: row.id })}/>)}
      </div>}
  </>
  return { open, title, button, back, body }
}

function PreviousRow({ chat, workspaceId, rootPath, select }: {
  chat: Chat; workspaceId: string; rootPath: string; select: () => void
}) {
  const t = useT()
  const [prompt, setPrompt] = useState(chat.title)
  const [confirming, confirm] = useState(false)
  useEffect(() => {
    let active = true
    if (chat.sessionFile) {
      void window.electronAPI.agentLoadSessionMessages(chat.sessionFile, workspaceId).then(messages => {
        const first = (messages as CodingMessage[]).find(m => m.type === 'user')
        if (active && first?.text) setPrompt(stripContextBlocks(first.text))
      }).catch(() => { /* A recovered transcript may only have its saved title. */ })
    }
    return () => { active = false }
  }, [chat.sessionFile, workspaceId])
  return <div data-testid="previous-quick-row" className="flex items-start gap-2.5 border-t border-subtle py-3 first:border-0">
    <div className="min-w-0 flex-1">
      <button type="button" data-testid="previous-quick-title" className={`${FOCUS_RING} block w-full truncate text-left text-primary hover:underline`} onClick={select}>{prompt}</button>
      <ChatDate at={chat.createdAt}/>
    </div>
    <button type="button" data-testid="previous-quick-delete" className={`${FOCUS_RING} h-8 rounded-lg px-2 text-[13px] hover:bg-hover`}
      onClick={() => confirm(true)}>{t('workspace:sidebar.nav.archivedList.delete')}</button>
    {confirming && <ConfirmDialog title={t('canvas:attachedChat.deleteQuickTitle')} confirmLabel={t('workspace:sidebar.nav.chatMenu.deleteConfirm')}
      onCancel={() => confirm(false)} onConfirm={() => { confirm(false); void deleteChat(workspaceId, rootPath, chat.id) }}>
      <p className="break-words">{t('canvas:attachedChat.deleteQuickBody', { prompt })} </p>
      <p className="mt-2.5">{t('workspace:sidebar.nav.chatMenu.deleteKept')}</p>
    </ConfirmDialog>}
  </div>
}
