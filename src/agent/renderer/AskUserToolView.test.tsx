// @vitest-environment jsdom
// Icon choices in an agent's question (Extensions REQ-001.4, Build Spec C-28):
// a question whose options all name a known icon shows them as tiles; any other
// question keeps its text options.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotePencil, PushPin } from '@phosphor-icons/react'
import type { Interrupt } from '../../shared/types'
import { askUserInterruptQuestions, readAskUserDetails } from '../../shared/askUserDetails'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { useAnswerSessions } from '../../renderer/interrupts/answerSessions'
import { answerValue } from '../../renderer/questionSlideout/answers'
import { SingleGroupSlideout } from '../../renderer/questionSlideout/singleGroupTestHarness'
import { AskUserToolView, tileIcons } from './AskUserToolView'
import { buildAskUserView } from './askUserView'
import type { ToolMessage } from './codingStore'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const iconQuestion = { question: 'Which icon?', options: [{ label: 'Note with a pencil', icon: 'note-pencil' }, { label: 'Push pin', icon: 'push-pin' }, { label: 'Lightbulb', icon: 'lightbulb' }] }
const storageQuestion = { question: 'Where should boards be saved?', options: [{ label: 'In the workspace' }, { label: 'Let me pick a folder' }] }
type Asked = { question: string; options?: { label: string; icon?: string }[]; multiSelect?: boolean }
const tool = (questions: Asked[], patch: Partial<ToolMessage> = {}): ToolMessage => ({ type: 'tool', id: 'ask', toolCallId: 'ask', name: 'ask_user', args: { questions }, status: 'running', ...patch })
/** The pending question as main records it (`codingManager`, through `askUserInterruptQuestions`):
 *  the labels, and the icons when every option of a question names one. */
const pendingFor = (questions: Asked[], patch: Partial<Interrupt> = {}): Interrupt => ({
  id: 'int-1', actor: { id: 'actor', displayName: 'Ada', color: '#123456', kind: 'agent' }, workspaceId: 'ws', askerPanelId: 'panel', source: 'ask_user', reason: 'disambiguate-input',
  blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true, decline: true, cancel: true },
  payload: { questions: askUserInterruptQuestions(questions) },
  state: 'pending', createdAt: 1, ...patch })

const interruptDraft = vi.fn(async (_request: { id: string; draft: unknown }) => undefined)
let host: HTMLDivElement; let root: ReturnType<typeof createRoot>
beforeEach(() => {
  interruptDraft.mockClear()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { interruptDraft }
  useInterruptStore.setState({ pending: [], resolvedIds: [], drafts: undefined })
  useAnswerSessions.setState({ sessions: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
function render(msg: ToolMessage) { act(() => root.render(<AskUserToolView msg={msg} />)) }
const open = () => act(() => host.querySelector<HTMLButtonElement>('.activity-chevron')!.click())
const tiles = () => [...host.querySelectorAll<HTMLElement>('[data-ask-tile]')]
const tile = (label: string) => tiles().find(el => el.getAttribute('aria-label') === label)!
const textOptions = () => [...host.querySelectorAll('[data-ask-option]')].map(el => el.textContent)
function present(record: Interrupt) {
  useInterruptStore.setState({ pending: [record], resolvedIds: [] })
  useAnswerSessions.setState({ sessions: [{ record, host: 'ws:panel', focusPending: false, cameraUnchanged: () => true, focusRequest: 0 }] })
}
const sessionDraft = () => useAnswerSessions.getState().sessions[0].draft!

describe('icon tiles', () => {
  it('T-U-143 every option with a known icon gives one 44×44 tile per option, named by its label, with the glyph in the extension colour', () => {
    act(() => present(pendingFor([iconQuestion])))
    render(tool([iconQuestion]))
    expect(tiles().map(el => el.getAttribute('aria-label'))).toStrictEqual(['Note with a pencil', 'Push pin', 'Lightbulb'])
    expect(textOptions()).toStrictEqual([])
    const first = tile('Note with a pencil')
    expect(first.tagName).toBe('BUTTON')
    expect(first.getAttribute('role')).toBe('radio')
    expect(first.getAttribute('class')).toContain('h-[44px] w-[44px]')
    expect(first.getAttribute('class')).toContain('rounded-[9px]')
    expect(first.style.border).toBe('1px solid var(--border-strong)')
    expect(first.style.color).toBe('var(--panel-extension)')
    // The label is the name, not text inside the tile; the tile holds only the glyph.
    expect(first.textContent).toBe('')
    const reference = document.createElement('div'); const referenceRoot = createRoot(reference)
    act(() => referenceRoot.render(<><NotePencil size={20} /><PushPin size={20} /></>))
    expect(first.querySelector('svg')!.innerHTML).toBe(reference.querySelectorAll('svg')[0].innerHTML)
    expect(tile('Push pin').querySelector('svg')!.innerHTML).toBe(reference.querySelectorAll('svg')[1].innerHTML)
    act(() => referenceRoot.unmount())
    // A wrapping row.
    const row = host.querySelector('[data-ask-tiles]')!
    expect(row.getAttribute('class')).toContain('flex-wrap')
    expect(row.getAttribute('role')).toBe('radiogroup')
    expect(row.getAttribute('aria-label')).toBe('Which icon?')
  })

  it('T-U-143 the label is the tile\'s tooltip', () => {
    act(() => present(pendingFor([iconQuestion])))
    render(tool([iconQuestion]))
    vi.useFakeTimers()
    try {
      act(() => { tile('Push pin').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); vi.advanceTimersByTime(1500) })
      expect(document.querySelector('[role=tooltip]')?.textContent).toBe('Push pin')
    } finally { vi.useRealTimers() }
  })

  it('T-U-143 choosing a tile answers with the option\'s label, exactly as choosing its tile in the question slide-out does', () => {
    const record = pendingFor([iconQuestion])
    act(() => present(record))
    render(tool([iconQuestion]))
    act(() => tile('Push pin').click())
    expect(interruptDraft).toHaveBeenCalledExactlyOnceWith({ id: 'int-1', draft: { selected: [['Push pin']], texts: [''], modelTouched: false } })
    expect(tile('Push pin').getAttribute('aria-checked')).toBe('true')
    expect(tile('Push pin').style.border).toBe('1px solid var(--focus-blue)')
    expect(tile('Note with a pencil').getAttribute('aria-checked')).toBe('false')
    // A second pick replaces the first (pick one), and what is sent is the label.
    act(() => tile('Lightbulb').click())
    expect(sessionDraft().selected).toStrictEqual([['Lightbulb']])
    expect(answerValue(record, sessionDraft())).toStrictEqual({ choices: [['Lightbulb']] })

    // The same pick made on the tile in the question slide-out leaves the same answer.
    const formHost = document.createElement('div'); document.body.append(formHost); const formRoot = createRoot(formHost)
    const respond = vi.fn()
    act(() => formRoot.render(<SingleGroupSlideout interrupt={record} onRespond={respond} />))
    act(() => formHost.querySelector<HTMLElement>('[data-question-tile][aria-label="Lightbulb"]')!.click())
    act(() => [...formHost.querySelectorAll('button')].find(el => el.textContent === 'Send')!.click())
    expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'int-1', resolution: 'accept', answer: answerValue(record, sessionDraft()) })
    act(() => formRoot.unmount()); formHost.remove()
  })

  it('T-U-143 with several questions a tile only changes its own question, and a pick-any question toggles', () => {
    const many = { ...iconQuestion, multiSelect: true }
    act(() => present(pendingFor([storageQuestion, many])))
    render(tool([storageQuestion, many]))
    expect(textOptions()).toStrictEqual(['In the workspace', 'Let me pick a folder'])
    expect(tiles()).toHaveLength(3)
    expect(tile('Push pin').getAttribute('role')).toBe('checkbox')
    act(() => tile('Push pin').click())
    act(() => tile('Lightbulb').click())
    expect(sessionDraft()).toStrictEqual({ selected: [[], ['Push pin', 'Lightbulb']], texts: ['', ''], modelTouched: false })
    act(() => tile('Push pin').click())
    expect(sessionDraft().selected).toStrictEqual([[], ['Lightbulb']])
  })

  it('T-U-143 once answered the tiles stay, with the pick marked, and no longer take a click', () => {
    render(tool([iconQuestion], { status: 'success', askUser: { resolution: 'answer', questions: [iconQuestion], answers: [['Push pin']] } }))
    expect(tiles()).toHaveLength(0)
    open()
    expect(tiles().map(el => el.getAttribute('data-ask-tile'))).toStrictEqual(['offered', 'picked', 'offered'])
    expect(tile('Push pin').tagName).toBe('SPAN')
    act(() => tile('Lightbulb').click())
    expect(interruptDraft).not.toHaveBeenCalled()
  })

  it('T-U-143 a waiting question with tiles starts open and can be closed; one with text options starts closed', () => {
    act(() => present(pendingFor([iconQuestion])))
    render(tool([iconQuestion]))
    expect(tiles()).toHaveLength(3)
    open()
    expect(tiles()).toHaveLength(0)
    act(() => root.unmount()); root = createRoot(host)
    render(tool([storageQuestion]))
    expect(host.querySelector('[data-ask-answers]')).toBeNull()
  })
})

describe('text options instead of tiles', () => {
  const cases: [string, Asked][] = [
    ['one option without an icon', { question: 'Which icon?', options: [{ label: 'Note', icon: 'note-pencil' }, { label: 'Pin' }] }],
    ['one option with an unknown icon name', { question: 'Which icon?', options: [{ label: 'Note', icon: 'note-pencil' }, { label: 'Pin', icon: 'no-such-icon' }] }],
    ['one option with a blank icon', { question: 'Which icon?', options: [{ label: 'Note', icon: 'note-pencil' }, { label: 'Pin', icon: '  ' }] }],
    ['an icon that is not a string', { question: 'Which icon?', options: [{ label: 'Note', icon: 'note-pencil' }, { label: 'Pin', icon: 7 as unknown as string }] }],
    ['no icons at all', { question: 'Which icon?', options: [{ label: 'Note' }, { label: 'Pin' }] }],
  ]
  it.each(cases)('T-U-144 %s gives text options for the whole question', (_name, question) => {
    act(() => present(pendingFor([question])))
    render(tool([question]))
    if (!host.querySelector('[data-ask-answers]')) open()
    expect(tiles()).toHaveLength(0)
    expect(host.querySelector('[data-ask-tiles]')).toBeNull()
    expect(textOptions()).toStrictEqual(['Note', 'Pin'])
    expect(host.querySelector('[data-ask-answers] svg[fill="currentColor"][width="20"]')).toBeNull()
  })

  it('T-U-144 one question falling back to text leaves another question\'s tiles alone', () => {
    const mixed = { question: 'Which badge?', options: [{ label: 'Star', icon: 'star' }, { label: 'None' }] }
    act(() => present(pendingFor([iconQuestion, mixed])))
    render(tool([iconQuestion, mixed]))
    expect(tiles()).toHaveLength(3)
    expect(textOptions()).toStrictEqual(['Star', 'None'])
  })

  it('T-U-144 a free-text question has neither tiles nor options', () => {
    expect(tileIcons(buildAskUserView(tool([{ question: 'Anything else?' }])).questions[0])).toBeNull()
  })

  it('T-U-144 tiles with no pending question to answer are shown but take no click', () => {
    render(tool([iconQuestion]))
    expect(tiles()).toHaveLength(3)
    expect(tile('Push pin').tagName).toBe('SPAN')
    // A question that cannot be accepted (already being resolved) is not answerable either.
    act(() => present(pendingFor([iconQuestion], { affordances: { cancel: true } })))
    expect(tile('Push pin').tagName).toBe('SPAN')
    // Nor is a different question that happens to be pending.
    act(() => present(pendingFor([storageQuestion])))
    expect(tile('Push pin').tagName).toBe('SPAN')
    expect(interruptDraft).not.toHaveBeenCalled()
  })

  it('T-U-144 the icon travels in the recorded details, trimmed, and is dropped when it is not a name', () => {
    const details = readAskUserDetails({ resolution: 'answer', answers: [['Note']], questions: [{ question: 'Which icon?', options: [{ label: 'Note', icon: ' note-pencil ' }, { label: 'Pin', icon: 7 }, { label: 'Bulb', icon: '' }] }] })
    expect(details!.questions[0].options).toStrictEqual([{ label: 'Note', icon: 'note-pencil' }, { label: 'Pin' }, { label: 'Bulb' }])
    const view = buildAskUserView(tool([iconQuestion]))
    expect(view.questions[0].icons).toStrictEqual(['note-pencil', 'push-pin', 'lightbulb'])
    expect(buildAskUserView(tool([storageQuestion])).questions[0].icons).toBeUndefined()
  })
})

describe('the question slide-out, where the answer is given', () => {
  let formHost: HTMLDivElement; let formRoot: ReturnType<typeof createRoot>
  const onRespond = vi.fn()
  beforeEach(() => { onRespond.mockClear(); formHost = document.createElement('div'); document.body.append(formHost); formRoot = createRoot(formHost) })
  afterEach(() => { act(() => formRoot.unmount()); formHost.remove() })
  const show = (questions: Asked[]) => act(() => formRoot.render(<SingleGroupSlideout interrupt={pendingFor(questions)} onRespond={onRespond} />))
  const formTiles = () => [...formHost.querySelectorAll<HTMLElement>('[data-question-tile]')]

  it('T-U-144 a question whose options all name a known icon shows them as tiles, named by their labels, and a tile can be picked', () => {
    show([iconQuestion])
    expect(formTiles().map(el => el.getAttribute('aria-label'))).toStrictEqual(['Note with a pencil', 'Push pin', 'Lightbulb'])
    expect(formTiles().every(el => el.getAttribute('role') === 'radio' && el.querySelector('svg') !== null && el.textContent === '')).toBe(true)
    // No text option is drawn beside the tiles.
    expect([...formHost.querySelectorAll('[role=radio]')].filter(el => !el.hasAttribute('data-question-tile'))).toStrictEqual([])
    act(() => formTiles()[1].click())
    expect(formHost.querySelector('[data-question-answer]')!.textContent).toContain('Push pin')
  })

  it('T-U-144 a question where one option has no icon, or names one the library does not have, keeps its text options', () => {
    const mixed = { question: 'Which icon?', options: [{ label: 'Note with a pencil', icon: 'note-pencil' }, { label: 'Something else' }] }
    show([mixed])
    expect(formTiles()).toStrictEqual([])
    expect([...formHost.querySelectorAll('[role=radio]')].map(el => el.textContent)).toStrictEqual(['Note with a pencil', 'Something else'])
    expect(formHost.querySelector('[role=radio] svg')).toBeNull()

    const unknown = { question: 'Which icon?', options: [{ label: 'Note with a pencil', icon: 'note-pencil' }, { label: 'Made up', icon: 'not-a-real-icon' }] }
    show([unknown])
    expect(formTiles()).toStrictEqual([])
    expect([...formHost.querySelectorAll('[role=radio]')].map(el => el.textContent)).toStrictEqual(['Note with a pencil', 'Made up'])
  })

  it('T-U-144 a question with no icons at all is the text form it always was', () => {
    show([storageQuestion])
    expect(formTiles()).toStrictEqual([])
    expect([...formHost.querySelectorAll('[role=radio]')].map(el => el.textContent)).toStrictEqual(['In the workspace', 'Let me pick a folder'])
  })
})
