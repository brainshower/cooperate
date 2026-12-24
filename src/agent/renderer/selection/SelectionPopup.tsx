import { FOCUS_RING } from '../header/focusRing'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, ArrowBendUpLeft, Copy, Microphone } from '@phosphor-icons/react'
import { useT } from '../../../renderer/i18n'
import { ComposerDictation } from '../../../renderer/chat/ComposerDictation'
import { runVoiceAction, voiceController } from '../../../renderer/voice/voiceRuntime'
import { useAutoGrowingTextarea } from '../../../renderer/lib/hooks/useAutoGrowingTextarea'
import type { ReplyCard } from '../replyCards'
import { useReplyCardsStore } from '../replyCardsStore'

interface Passage {
  quote: string
  sourceMessageId: string | null
  entryId?: string
  range: Range
  column: Element
}

interface Props {
  scrollRef: React.RefObject<HTMLElement>
  chatKey?: string
  onAct?: (entryId:string, quote:string, instruction:string)=>void
  sendReply?: (card: ReplyCard) => void
}

export function SelectionPopup({ scrollRef, chatKey, sendReply, onAct }: Props) {
  const t = useT()
  const [passage, select] = useState<Passage | null>(null)
  const [mode, setMode] = useState<'reply' | 'voice' | null>(null)
  const instructionField = useRef<HTMLTextAreaElement>(null)
  const [instruction, setInstruction] = useState('')
  const [reply, edit] = useState('')
  const popup = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  useAutoGrowingTextarea(field, reply, { maxHeight: 180 })

  function close() {
    setInstruction('')
    select(null)
    setMode(null)
    edit('')
  }

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    function read() {
      if (mode) return
      const selection = document.getSelection()
      const quote = selection?.toString().trim()
      if (!selection || !quote || !selection.rangeCount) return close()
      const range = selection.getRangeAt(0)
      const row = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)
        ?.closest<HTMLElement>('[data-message-id]')
      if (row?.dataset.messageRole !== 'assistant' || !row.contains(range.endContainer) || !scroller!.contains(row)) return close()
      select({ quote, entryId: row.dataset.entryId ?? row.dataset.messageId, sourceMessageId: row.dataset.messageId ?? null, range, column: row.closest('[data-reading-column]') ?? row })
    }
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read) }
    const changed = () => { if (!mode && document.activeElement !== instructionField.current && document.getSelection()?.isCollapsed) close() }
    const outside = (event: PointerEvent) => { if (!popup.current?.contains(event.target as Node)) close() }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !popup.current) return
      event.preventDefault()
      event.stopPropagation()
      document.getSelection()?.removeAllRanges()
      close()
    }
    scroller.addEventListener('pointerup', update)
    scroller.addEventListener('keyup', update)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    document.addEventListener('selectionchange', changed)
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('pointerup', update)
      scroller.removeEventListener('keyup', update)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('selectionchange', changed)
    }
  }, [mode, scrollRef])

  useLayoutEffect(() => {
    const box = popup.current
    if (!box || !passage) return
    function place() {
      const rect = passage!.range.getBoundingClientRect()
      const column = passage!.column.getBoundingClientRect()
      const width = Math.min(520, passage!.column.clientWidth - 24, innerWidth - 16)
      box!.style.width = width + 'px'
      box!.style.left = Math.max(8, Math.min(innerWidth - width - 8, column.left + Math.min(40, column.width - width))) + 'px'
      box!.style.top = Math.max(8, rect.bottom + 8 + box!.offsetHeight > innerHeight ? rect.top - box!.offsetHeight - 8 : rect.bottom + 8) + 'px'
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [passage, mode, reply])

  useLayoutEffect(() => {
    const input = field.current
    if (!mode || !input) return
    input.focus({ preventScroll: true })
    if (mode === 'voice') void runVoiceAction('dictate')
    return () => {
      const state = voiceController.getSnapshot()
      const target = state.kind === 'recording' ? state.target?.target : null
      if (target && 'element' in target && target.element === input) void voiceController.cancel()
    }
  }, [mode])

  if (!passage) return null
  const { quote, sourceMessageId } = passage
  const finish = () => { document.getSelection()?.removeAllRanges(); close() }
  function submit() {
    if (!instruction.trim() || !passage?.entryId || !onAct) return
    onAct(passage.entryId,quote,instruction.trim())
    finish()
  }
  const button = `${FOCUS_RING} flex items-center gap-1.5 h-8 rounded-lg px-2 text-[13px] text-secondary hover:bg-hover hover:text-primary aria-pressed:bg-surface-5 aria-pressed:text-primary`
  return createPortal(
    <div ref={popup} data-reply-toolbar role="toolbar" data-testid="toolbar"
      className="fixed z-[9999] rounded-[14px] border border-strong bg-surface-2 p-1.5 shadow-[0_16px_40px_var(--shadow-node)]"
      onMouseDown={event => {
        if (event.target !== field.current && event.target !== instructionField.current) event.preventDefault()
        event.stopPropagation()
      }}
      onClick={event => event.stopPropagation()}>
      <div className="flex flex-wrap gap-0.5">
        {chatKey && <>
          <button type="button" className={button} aria-pressed={mode === 'reply'} onClick={() => setMode('reply')}>
            <ArrowBendUpLeft size={15}/>{t('chat:replies.reply')}
          </button>
          <button type="button" className={button} aria-pressed={mode === 'voice'} onClick={() => setMode('voice')}>
            <Microphone size={15}/>{t('chat:replies.replyVoice')}
          </button>
        </>}
        <button type="button" className={button} onClick={() => { void navigator.clipboard.writeText(quote); finish() }}>
          <Copy size={15}/>{t('chat:replies.copy')}
        </button>
      </div>
      {!mode && onAct && chatKey && <div className={`mx-0.5 mb-0.5 mt-2 flex items-center gap-2 rounded-[11px] border bg-surface-0 p-1.5 pl-[14px] focus-within:border-[var(--focus-blue)] ${instruction.trim() ? 'border-[var(--focus-blue)]' : 'border-strong'}`}>
        <textarea ref={instructionField} rows={1} wrap="off" value={instruction}
          aria-label={t('chat:selection.instruction')} placeholder={t('chat:selection.placeholder')}
          className="min-w-0 flex-1 resize-none truncate bg-transparent text-[14.5px] text-primary outline-none placeholder:text-muted"
          onChange={event=>setInstruction(event.target.value.replace(/[\r\n]+/g,' '))}
          onKeyDown={event=>{if(event.key==='Enter' && !event.nativeEvent.isComposing){event.preventDefault(); submit()}}}/>
        <ComposerDictation textareaRef={instructionField} disabled={false}/>
        <button type="button" aria-label={t('chat:selection.submit')} disabled={!instruction.trim()} onClick={submit}
          className={`${FOCUS_RING} grid size-8 place-items-center rounded-full bg-[var(--primary-fill)] text-[var(--text-inverse)] disabled:bg-surface-3 disabled:text-muted`}>
          <ArrowUp size={17}/>
        </button>
      </div>}
      {mode && chatKey && <div className="mt-1.5 flex flex-col gap-3 border-t border-subtle px-2.5 pt-3 pb-1.5">
        <textarea ref={field} rows={1} placeholder={t('chat:replies.placeholder')} value={reply} onChange={event => edit(event.target.value)}
          className="w-full resize-none bg-transparent text-[14.5px] leading-[1.55] text-primary caret-[var(--focus-blue)] outline-none placeholder:text-muted"/>
        <div className="flex items-center gap-2 text-[13px]">
          <ComposerDictation textareaRef={field} disabled={false}/>
          <button type="button" className={`${FOCUS_RING} ml-auto h-8 rounded-lg border border-strong px-3 text-secondary hover:bg-hover disabled:opacity-45 disabled:cursor-default`}
            disabled={!reply.trim()} onClick={() => {
              const store = useReplyCardsStore.getState()
              store.setReply(chatKey, store.add(chatKey, { quote, sourceMessageId }), reply)
              finish()
            }}>{t('chat:replies.addReplies')}</button>
          <button type="button" className={`${FOCUS_RING} h-8 rounded-lg bg-[var(--primary-fill)] px-3.5 font-medium text-[var(--text-inverse)] disabled:opacity-45 disabled:cursor-default`}
            disabled={!reply.trim()} onClick={() => {
              sendReply?.({ id: crypto.randomUUID(), quote, sourceMessageId, reply })
              finish()
            }}>{t('chat:replies.sendNow')}</button>
        </div>
      </div>}
    </div>, document.body,
  )
}
