// Data on a connected MCP server in the question slide-out (REQ-007 c7, Build Spec C-2, board 17b).
// Test Plan: extension-sources §4.1.7
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { McpServerChoice } from '../../shared/extensionData'
import type { Interrupt, InterruptQuestion } from '../../shared/types'
import { applySharedDraft, presentAnswer, useAnswerSessions } from '../interrupts/answerSessions'
import { answerSummary } from './answers'
import { SlideoutContents } from './SlideoutContents'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const where: InterruptQuestion = { text: 'Which connected server has your contacts?', serverSource: { sourceId: 'contacts', extensionTitle: 'CRM', title: 'Contacts', meaning: 'The contact list',
  kind: 'mcp', access: 'read-write', tools: { read: ['list_contacts'], write: ['save_contact'] } } }
const asking = (questions: InterruptQuestion[] = [where]): Interrupt => ({
  id: 'ask', createdAt: 1, actor: { id: 'agent', displayName: 'Agent', kind: 'agent', color: '#123' }, workspaceId: 'w', source: 'ask_user', reason: 'disambiguate-input', state: 'pending',
  blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true, decline: true, cancel: true }, payload: { questions },
})
const sheets = (settings: McpServerChoice['settings'] = [], datasets = [{ id: 'ds_9c2', name: 'Spring contacts' }]): McpServerChoice => ({ id: 'srv_41f', name: 'Sheets', datasets, settings })
let root: Root, host: HTMLElement
const choices = vi.fn(), respond = vi.fn()
function Harness() { return <SlideoutContents sessions={useAnswerSessions(s => s.sessions)} form="outside" /> }
async function mount(servers: McpServerChoice[], record = asking()) {
  choices.mockResolvedValue(servers)
  await act(async () => { presentAnswer(record, 'w:board'); root.render(<Harness />) })
}
beforeEach(() => {
  useAnswerSessions.setState({ sessions: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  ;(window as any).electronAPI = { extensionItemAction: choices.mockReset(), interruptRespond: respond.mockReset().mockResolvedValue(undefined), interruptDraft: vi.fn().mockResolvedValue(undefined) }
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const blocks = () => [...host.querySelectorAll<HTMLElement>('[data-question]')]
const radio = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role=radio]')].find(b => b.textContent?.startsWith(label))
const pick = (label: string) => act(async () => { radio(label)!.click() })
const send = () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Send')!
const notes = () => [...host.querySelectorAll<HTMLElement>('[data-source-server-note]')]
const answers = () => [...host.querySelectorAll('[data-question-answer]')].map(a => a.textContent?.replace('✓', ''))

test('T-U-022 asks for the server, its data and the access as three numbered questions, each collapsing to its answer', async () => {
  await mount([sheets()])
  expect(host.textContent).toContain('0 of 3 answered')
  expect(blocks().map(b => b.querySelector('[data-question-number]')?.textContent)).toStrictEqual(['1'])
  expect(blocks()[0].textContent).toContain(where.text)
  // Only the question's own words: the source's name and meaning aren't repeated.
  expect(host.textContent).not.toContain('The contact list')
  await pick('Sheets')
  expect(host.textContent).toContain('1 of 3 answered')
  expect(blocks().map(b => b.dataset.collapsed)).toStrictEqual(['true', 'false'])
  expect(send().disabled).toBe(true)
  await pick('Spring contacts')
  expect(blocks().map(b => b.querySelector('[data-question-number]')?.textContent)).toStrictEqual(['1', '2', '3'])
  expect(answers()).toStrictEqual(['Sheets', 'Spring contacts'])
  expect([...blocks()[2].querySelectorAll('[role=radio]')].map(b => b.textContent)).toStrictEqual([
    "Read and change itChanges the CRM makes there can't be undone from CoOperate.", 'Only read it'])
  await pick('Read and change it')
  expect(host.textContent).toContain('3 of 3 answered')
  expect(blocks()[2].dataset).toMatchObject({ answered: 'true', collapsed: 'false' })
  await act(async () => { send().click() })
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept', answer: { choices: [[
    JSON.stringify({ serverId: 'srv_41f', serverName: 'Sheets', dataset: 'ds_9c2', dataName: 'Spring contacts', access: 'read-write' })]] } })
})

test('T-U-022 draws its choices as the slide-out draws any others, with nothing taken from a panel style sheet', async () => {
  await mount([sheets([{ tool: 'save_contact', write: true, group: 'changes', setting: 'ask' }])])
  expect(radio('Sheets')!.style).toMatchObject({ padding: '7px 9px', fontSize: '12.5px', borderRadius: '7px', marginLeft: '22px' })
  expect((radio('Sheets')!.firstElementChild as HTMLElement).style).toMatchObject({ width: '13px', border: '1.5px solid var(--text-muted)' })
  await pick('Sheets'); await pick('Spring contacts')
  expect(notes()[0].style).toMatchObject({ padding: '9px 10px', background: 'var(--surface-2)', fontSize: '11.5px', marginTop: '10px', marginLeft: '30px' })
  expect(host.querySelector('input, legend, h4')).toBeNull()
})

test('T-U-022 with Changes off, the note says so and Read and change it can’t be chosen', async () => {
  await mount([sheets([{ tool: 'save_contact', write: true, group: 'changes', setting: 'off' }])])
  await pick('Sheets'); await pick('Spring contacts')
  expect(notes()[0].querySelector('em')?.textContent).toBe('Spring contacts')
  expect(notes()[0].textContent).toContain('External tools')
  expect(radio('Read and change it')!.disabled).toBe(true)
  expect(radio('Read and change it')!.style.opacity).toBe('0.5')
  await pick('Read and change it')
  expect(send().disabled).toBe(true)
  await pick('Only read it')
  expect(send().disabled).toBe(false)
})

test('T-U-022 says once, with no tool named, that the settings ask before reading; another group\'s note names its tool in words', async () => {
  await mount([sheets([{ tool: 'list_contacts', group: 'reads', setting: 'ask' }, { tool: 'find_contacts', group: 'reads', setting: 'ask' }, { tool: 'save_contact', write: true, group: 'sends', setting: 'off' }])])
  await pick('Sheets'); await pick('Spring contacts')
  expect(notes().map(note => note.textContent)).toStrictEqual(['Your settings ask before the CRM reads from Sheets.', 'Your Sends & deletes setting blocks save contact.'])
})

test('T-U-022 a blocked read is said before one that asks', async () => {
  await mount([sheets([{ tool: 'list_contacts', group: 'reads', setting: 'ask' }, { tool: 'find_contacts', group: 'reads', setting: 'off' }])])
  await pick('Sheets'); await pick('Spring contacts')
  expect(notes().map(note => note.textContent)).toStrictEqual(['Your settings block the CRM from reading Sheets.'])
})

test('T-U-022 asks which data, and whether that data may be changed; the whole server goes by its name', async () => {
  await mount([sheets()])
  await pick('Sheets')
  expect(host.textContent).toContain('Which data should the CRM use?')
  await pick('Spring contacts')
  expect(host.textContent).toContain('May the CRM change Spring contacts?')
})

test('T-U-022 asks whether a whole server may be changed by the server\'s name', async () => {
  await mount([sheets([], [])])
  await pick('Sheets'); await pick('The whole server')
  expect(host.textContent).toContain('May the CRM change Sheets?')
})

test('T-U-022 picking another server starts the data and the access again; the same one keeps them', async () => {
  await mount([sheets(), { ...sheets(), id: 'srv_2', name: 'Tables', datasets: [{ id: 't', name: 'People' }] }])
  await pick('Sheets'); await pick('Spring contacts'); await pick('Only read it')
  const reopen = () => act(async () => { blocks()[0].querySelector<HTMLButtonElement>('.question-change')!.click() })
  await reopen(); await pick('Sheets')
  expect(host.textContent).toContain('3 of 3 answered')
  await reopen(); await pick('Tables')
  expect(host.textContent).toContain('1 of 3 answered')
  expect(send().disabled).toBe(true)
})

test('T-U-022 a server without data of its own offers the whole server, and warns only when that can be changed', async () => {
  await mount([sheets([], [])])
  await pick('Sheets')
  expect(host.textContent).not.toContain('Read and change it')
  await pick('The whole server'); await pick('Only read it')
  expect(notes()).toHaveLength(0)
  await pick('Read and change it')
  expect(notes().map(note => note.textContent)).toStrictEqual(['Writes could reach other datasets on this server.'])
  expect(useAnswerSessions.getState().sessions[0].draft?.selected).toStrictEqual([[JSON.stringify({ serverId: 'srv_41f', serverName: 'Sheets', dataset: null, access: 'read-write' })]])
})

test('T-U-022 numbers the questions after it, says when no server fits, and sends the others without its unfinished answer', async () => {
  await mount([], asking([where, { text: 'Which colour?', choices: ['Blue', 'Red'] }]))
  expect(blocks().map(b => b.querySelector('[data-question-number]')?.textContent)).toStrictEqual(['1', '4'])
  expect(host.textContent).toContain('0 of 4 answered')
  expect(blocks()[0].textContent).toContain('No connected server provides the tools this source needs.')
  act(() => applySharedDraft('ask', { selected: [[JSON.stringify({ serverId: 'srv_41f' })], []], texts: ['', ''], modelTouched: false }))
  await pick('Blue')
  await act(async () => { send().click() })
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept', answer: { choices: [[], ['Blue']] } })
})

test('T-U-165 an answered server question reads back the server and data the user picked by name, also when copied', async () => {
  await mount([sheets()])
  await pick('Sheets'); await pick('Spring contacts'); await pick('Only read it')
  await act(async () => { blocks()[2].querySelector<HTMLButtonElement>('[data-question-text] button')!.click() })
  expect(answers()).toStrictEqual(['Sheets', 'Spring contacts', 'Only read it'])
  expect(host.textContent).not.toMatch(/srv_41f|ds_9c2/)
  expect(answerSummary(asking(), useAnswerSessions.getState().sessions[0].draft!)).toBe(`1. ${where.text} — Sheets · Spring contacts · Only read it`)
})

test('T-U-165 a whole-server answer says the whole server; an answer saved without names still shows', async () => {
  await mount([sheets()])
  const draft = (answer: object) => act(() => applySharedDraft('ask', { selected: [[JSON.stringify(answer)]], texts: [''], modelTouched: false }))
  draft({ serverId: 'srv_41f', serverName: 'Sheets', dataset: null, access: 'read' })
  expect(answers()).toStrictEqual(['Sheets', 'The whole server', 'Only read it'])
  draft({ serverId: 'srv_41f', dataset: 'ds_9c2', access: 'read' })
  expect(answers()).toStrictEqual(['srv_41f', 'ds_9c2', 'Only read it'])
})
