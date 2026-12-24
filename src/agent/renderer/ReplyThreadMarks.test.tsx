// Test Plan: agent-ui-redesign §5.2
import React, { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { ReplySelectionToolbar } from './ReplyThreadMarks'
import { useReplyCardsStore } from './replyCardsStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const voice = vi.hoisted(() => {
  let element: Element | null
  return {
    runVoiceAction: vi.fn(() => { element = document.activeElement }),
    voiceController: { cancel: vi.fn(), getSnapshot: () => ({ kind: 'recording', target: { target: { element } } }) },
  }
})
vi.mock('../../renderer/voice/voiceRuntime', () => voice)
vi.mock('../../renderer/chat/ComposerDictation', () => ({ ComposerDictation: () => null }))

function checkSelection(scenario: string) {
  vi.useFakeTimers()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const scrollRef = createRef<HTMLDivElement>()
  const onMouseDown = vi.fn()
  const onClick = vi.fn()
  const chatKey = 'reply-toolbar-portal'
  const quote = 'A passage to quote.'
  const selection = document.getSelection()!
  try {
    act(() => root.render(
      <div onMouseDown={onMouseDown} onClick={onClick}>
        <div ref={scrollRef}><p data-message-id="answer" data-message-role="assistant">{quote}</p></div>
        <ReplySelectionToolbar onAct={scenario === '2.09' ? vi.fn() : undefined} scrollRef={scrollRef} chatKey={scenario === '1.43' ? undefined : chatKey} />
      </div>,
    ))
    const passage = scrollRef.current!.querySelector('p')!
    Object.defineProperty(passage, 'clientWidth', { value: 640 })
    vi.spyOn(passage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,256,100))
    const range = document.createRange()
    range.selectNodeContents(passage)
    Object.defineProperty(range, 'getBoundingClientRect', { value: () => ({ bottom: 70, top: 50, left: 50 }) })
    selection.addRange(range)
    act(() => {
      passage.dispatchEvent(new Event('pointerup', { bubbles: true }))
      vi.advanceTimersToNextFrame()
    })

    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-reply-toolbar] button'))
    const labels = buttons.map(button => button.textContent)
    expect.soft(document.querySelector<HTMLElement>('[data-reply-toolbar]')!.style.width).toBe('520px')
    for (const button of buttons) expect.soft(button.classList.contains('focus-visible:ring-agent')).toBe(true)
    if (scenario === '2.09') {
      expect(document.querySelector('[aria-label="Tell the agent what to do with this"]')).toBeTruthy()
      expect(document.querySelector<HTMLButtonElement>('[aria-label="Do it"]')?.disabled).toBe(true)
      return
    }
    expect(document.querySelector('[aria-label="Do it"]')).toBeNull()
    if (scenario === '1.43') {
      expect(labels).toStrictEqual(['Copy'])
      return
    }
    if (scenario === '1.40') {
      expect(labels).toStrictEqual(['Reply', 'Reply by voice', 'Copy'])
      const writeText = vi.fn()
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable:true })
      act(() => buttons[2].click())
      expect(writeText).toHaveBeenCalledWith(quote)
      expect(document.querySelector('[data-reply-toolbar]')).toBeNull()
      return
    }
    if (scenario === '1.42') {
      act(() => buttons[1].click())
      expect(voice.runVoiceAction).toHaveBeenCalledWith('dictate')
      act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
      expect(voice.voiceController.cancel).toHaveBeenCalled()
      return
    }
    const reply = document.querySelector<HTMLButtonElement>('[data-reply-toolbar] button')!
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => { reply.dispatchEvent(press) })
    expect(press.defaultPrevented).toBe(true)
    expect(selection.toString()).toBe(quote)
    act(() => reply.click())

    const input = document.querySelector<HTMLTextAreaElement>('[data-reply-toolbar] textarea')!
    expect(input).toBeTruthy()
    expect(input.parentElement!.className.split(' ')).toStrictEqual(expect.arrayContaining(['flex','flex-col','gap-3','px-2.5','pt-3','pb-1.5']))
    const actions = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-reply-toolbar] button')).slice(-2)
    expect(actions.map(button => [button.textContent,button.disabled])).toStrictEqual([['Add to replies',true],['Send now',true]])
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'Answer')
      input.dispatchEvent(new Event('input',{bubbles:true}))
    })
    act(() => actions[0].click())
    expect(useReplyCardsStore.getState().cards(chatKey)).toMatchObject([{ reply:'Answer',quote, sourceMessageId: 'answer' }])
    expect(onMouseDown).not.toHaveBeenCalled()
    expect(onClick).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    host.remove()
    selection.removeAllRanges()
    useReplyCardsStore.getState().clear(chatKey)
    vi.useRealTimers()
  }
}

test('T-U-26.1.40 selection actions stay inside the portal', () => checkSelection('1.40'))
test('T-U-26.1.41 selection actions stay inside the portal', () => checkSelection('1.41'))
test('T-U-26.1.42 selection actions stay inside the portal', () => checkSelection('1.42'))
test('T-U-26.1.43 selection actions stay inside the portal', () => checkSelection('1.43'))
test('T-U-26.2.09 selection actions stay inside the portal', () => checkSelection('2.09'))
