import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { Interrupt } from '../../shared/types'
import { askUserInterruptQuestions } from '../../shared/askUserDetails'
import { applySharedDraft, presentAnswer, useAnswerSessions } from '../interrupts/answerSessions'
import { SlideoutContents } from './SlideoutContents'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const file = { title: 'Contacts sheet', extensionTitle: 'CRM', formats: ['xlsx', 'csv', 'ods', 'numbers'], changeDescription: 'Adds and edits contacts.', readDescription: 'Shows contacts.' }
const questions = askUserInterruptQuestions([{ question: 'Which contacts file?', file }, { question: 'Where should leads go?', file: { ...file, title: 'Leads' } }])
const asking: Interrupt = {
  id: 'ask', createdAt: 1, actor: { id: 'agent', displayName: 'Agent', kind: 'agent', color: '#123' }, workspaceId: 'w', source: 'ask_user', reason: 'disambiguate-input', state: 'pending',
  blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true, decline: true, cancel: true }, payload: { questions },
}
let root: Root, host: HTMLElement
const choose = vi.fn(), respond = vi.fn(), share = vi.fn()
function Harness() { return <SlideoutContents sessions={useAnswerSessions(s => s.sessions)} form="outside" /> }
function mount(record = asking) {
  act(() => { presentAnswer(record, 'w:board'); root.render(<Harness />) })
}
beforeEach(() => {
  useAnswerSessions.setState({ sessions: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  ;(window as any).electronAPI = { chooseSourceFile: choose.mockReset(), interruptRespond: respond.mockReset().mockResolvedValue(undefined), interruptDraft: share.mockReset().mockResolvedValue(undefined) }
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const question = (index: number) => host.querySelectorAll<HTMLElement>('[data-question]')[index]
const button = (label: string, where = host) => [...where.querySelectorAll('button')].find(b => b.textContent?.startsWith(label))!
const click = async (label: string, where = host) => act(async () => { button(label, where).click() })

test('T-U-020 a grouped file question opens native pickers and collapses completed answers with the path', async () => {
  mount()
  expect(button('Send').disabled).toBe(true)
  expect(question(0).textContent).toContain('Contacts sheet')
  // Under the question's words, as any numbered question's content is (board 17b).
  expect(['.question-file-label', '.question-file-buttons', '.question-file-access'].map(part => question(0).querySelector<HTMLElement>(part)!.style.marginLeft)).toStrictEqual(['30px', '30px', '22px'])
  expect(question(0).querySelectorAll('[role=radio]')).toHaveLength(2)
  choose.mockResolvedValueOnce('/data/people.csv')
  await click('Choose file…', question(0))
  expect(choose).toHaveBeenCalledWith('open', file.formats)
  expect(question(0).textContent).toContain('/data/people.csv')
  expect(button('Send').disabled).toBe(true)
  await click('Only read it', question(0))
  expect(question(0).dataset).toMatchObject({ answered: 'true', collapsed: 'false' })
  choose.mockResolvedValueOnce('/data/contacts.csv')
  await click('Change…', question(0))
  choose.mockResolvedValueOnce('/data/leads.xlsx')
  await click('Create new file…', question(1))
  expect(choose).toHaveBeenLastCalledWith('create', ['xlsx', 'csv'])
  expect(question(0).dataset.collapsed).toBe('true')
  expect(question(0).textContent).toContain('contacts.csv · only read')
  expect(question(0).querySelector('.question-file-path')?.textContent).toBe('/data/contacts.csv')
  expect(question(1).textContent).toContain('New file')
  expect(question(1).textContent).toContain('The CRM will read and change this file.')
  expect(question(1).querySelector('[role=radio]')).toBeNull()
  choose.mockResolvedValueOnce('/data/new-leads.xlsx')
  await click('Change…', question(1))
  expect(choose).toHaveBeenLastCalledWith('create', ['xlsx', 'csv'])
  await click('Send')
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: asking.id, resolution: 'accept', answer: { choices: [
    ['/data/contacts.csv', 'read', 'open'], ['/data/new-leads.xlsx', 'read-write', 'create'],
  ] } })
})

test('T-U-021 a cancelled picker keeps the answer, partial and finished answers survive restoration, and a subsequent ask starts fresh', async () => {
  mount()
  choose.mockResolvedValueOnce(null)
  await click('Choose file…')
  expect(question(0).dataset.answered).toBe('false')
  expect(share).not.toHaveBeenCalled()
  choose.mockResolvedValueOnce('/data/refused.csv')
  await click('Choose file…')
  const partial = share.mock.lastCall![0].draft
  act(() => { root.unmount(); useAnswerSessions.setState({ sessions: [] }) })
  root = createRoot(host); mount()
  act(() => applySharedDraft(asking.id, partial))
  expect(question(0).textContent).toContain('/data/refused.csv')
  expect(button('Send').disabled).toBe(true)
  await click('Read and change it')
  const finished = share.mock.lastCall![0].draft
  act(() => { root.unmount(); useAnswerSessions.setState({ sessions: [] }) })
  root = createRoot(host); mount()
  act(() => applySharedDraft(asking.id, finished))
  expect(question(0).textContent).toContain('refused.csv · read and change')
  await click('Send')
  expect(respond.mock.lastCall![0].answer.choices[0]).toStrictEqual(['/data/refused.csv', 'read-write', 'open'])
  act(() => useAnswerSessions.setState({ sessions: [] }))
  mount({ ...asking, id: 'ask-again', narrative: 'The required Email column is missing. Please choose the contacts export.' })
  expect(host.textContent).toContain('The required Email column is missing.')
  expect(question(0).dataset.answered).toBe('false')
  expect(button('Choose file…')).toBeDefined()
})

test('T-U-021 an ODS answer is read only and unsupported formats explain how to choose another file', async () => {
  mount()
  choose.mockResolvedValueOnce('/data/contacts.numbers')
  await click('Choose file…')
  expect(question(0).querySelector('[role=alert]')?.textContent).toContain('In Numbers, choose File ▸ Export To ▸ Excel…')
  choose.mockResolvedValueOnce('/data/contacts.pdf')
  await click('Choose file…')
  expect(question(0).querySelector('[role=alert]')?.textContent).toContain('xlsx, csv, ods, numbers')
  expect(button('Send').disabled).toBe(true)
  choose.mockResolvedValueOnce('/data/contacts.ods')
  await click('Choose file…')
  expect(question(0).querySelectorAll('[role=radio]')).toHaveLength(1)
  expect(question(0).querySelector('[aria-checked=true]')?.textContent).toContain('Only read it')
  expect(question(0).textContent).toContain('contacts.ods can be read but not changed.')
  await click('Send')
  expect(respond.mock.lastCall![0].answer.choices[0]).toStrictEqual(['/data/contacts.ods', 'read', 'open'])
})

test.each([['json', 'jsonc'], ['yaml', 'yml']])('offers and accepts the %s format family in the native picker', async (format, alias) => {
  const questions = askUserInterruptQuestions([{ question: 'Which file?', file: { ...file, kind: 'records-file', formats: [format] } }])
  mount({ ...asking, payload: { questions } })
  const selected = '/data/contacts.' + alias
  choose.mockResolvedValueOnce(selected)
  await click('Choose file…')
  expect(choose).toHaveBeenCalledWith('open', [format, alias])
  await click('Only read it')
  await click('Send')
  expect(respond.mock.lastCall![0].answer.choices[0]).toStrictEqual([selected, 'read', 'open'])
})

// REQ-007 c9: files the agent suggests.
const A = '/data/orders-2026.xlsx', B = '/data/orders-2025.xlsx', C = '/data/Backups/orders-2026.xlsx'
const existing = vi.fn()
async function mountSuggested(suggestions: string[], there = suggestions, more = {}) {
  ;(window as any).electronAPI.interruptSuggestedFiles = existing.mockReset().mockResolvedValue(there)
  mount({ ...asking, payload: { questions: askUserInterruptQuestions([{ question: 'Is this the spreadsheet with your orders?', file: { ...file, ...more, suggestions } }]) } })
  await act(async () => {})
}
const cards = () => [...host.querySelectorAll<HTMLElement>('.question-file-suggestions [role=radio]')]

test('T-U-168 one suggested file is filled in; only its access is chosen, then Send', async () => {
  await mountSuggested([A])
  expect(existing).toHaveBeenCalledWith(asking.id, 0)
  expect(host.querySelector('.question-file-card')?.textContent).toContain(A)
  expect(button('Choose another file…')).toBeDefined(); expect(button('Create new file…')).toBeDefined()
  expect(button('Change…')).toBeUndefined()
  expect(host.querySelector('[role=radio][aria-checked=true]')).toBeNull()
  expect(button('Send').disabled).toBe(true)
  expect(share).not.toHaveBeenCalled()
  await click('Read and change it')
  await click('Send')
  expect(choose).not.toHaveBeenCalled()
  expect(respond.mock.lastCall![0].answer.choices).toStrictEqual([[A, 'read-write', 'open']])
})

test('T-U-168 another file replaces the suggestion and has Change…; a cancelled dialog keeps it', async () => {
  await mountSuggested([A])
  choose.mockResolvedValueOnce(null)
  await click('Choose another file…')
  expect(host.textContent).toContain(A)
  choose.mockResolvedValueOnce('/else/contacts.csv')
  await click('Choose another file…')
  expect(host.textContent).toContain('/else/contacts.csv'); expect(host.textContent).not.toContain(A)
  expect(button('Change…')).toBeDefined(); expect(button('Choose another file…')).toBeUndefined()
})

test('T-U-168 several are offered likeliest first with none picked, and paths tell same names apart', async () => {
  await mountSuggested([A, B, C])
  expect(cards().map(card => card.querySelector('.question-file-path')!.textContent)).toStrictEqual([A, B, C])
  expect(cards().map(card => !!card.querySelector('[data-recommended]'))).toStrictEqual([true, false, false])
  expect(cards().every(card => card.getAttribute('aria-checked') === 'false')).toBe(true)
  await click('Only read it')
  expect(button('Send').disabled).toBe(true)
  await act(async () => { cards()[2].click() })
  expect(cards()[2].getAttribute('aria-checked')).toBe('true')
  await click('Send')
  expect(respond.mock.lastCall![0].answer.choices).toStrictEqual([[C, 'read', 'open']])
})

test('T-U-168 a suggestion that goes while the question waits, picked or not, leaves the plain question and says so', async () => {
  vi.useFakeTimers()
  try {
    await mountSuggested([A])
    await click('Read and change it')
    existing.mockResolvedValue([])
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(host.querySelector('[role=alert]')?.textContent).toBe("orders-2026.xlsx can't be found.")
    expect(button('Choose file…')).toBeDefined()
    expect(button('Send').disabled).toBe(true)
    expect(host.textContent).not.toContain(A)
  } finally { vi.useRealTimers() }
})

test('T-U-168 an ODS suggestion can only be read', async () => {
  await mountSuggested(['/data/a.ods', A])
  await click('Read and change it')
  await act(async () => { cards()[0].click() })
  expect(host.textContent).toContain('a.ods can be read but not changed.')
  await click('Send')
  expect(respond.mock.lastCall![0].answer.choices).toStrictEqual([['/data/a.ods', 'read', 'open']])
})
