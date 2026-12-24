// Test Plans: external-tools §4.4.7, external-tools §4.4.8, external-tools §4.4.11, external-tools §4.5.3, external-tools §4.5.4, optimization-capture §4.7.9
import { toolArgumentError } from '../../shared/externalTools/validation'
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ToolApproval } from '../../shared/externalTools/types'
import type { Interrupt } from '../../shared/types'
import { ToolApprovalCard } from '../../agent/renderer/ToolApprovalCard'
import { ReviewBody } from './ReviewBody'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const toolApproval: ToolApproval = {
  toolId: 'gmail', service: 'Gmail', action: 'send_email', group: 'sends', catchAll: false, callerKind: 'agent',
  items: [{ id: 'one', summary: '', args: { to: 'hello@example.invalid', subject: 'Subject text', body: 'Original message' },
    schemaRef: { type: 'object', properties: { to: { type: 'string', format: 'email' }, subject: { type: 'string' }, body: { type: 'string' } } } }],
}
const record: Interrupt = {
  id: 'approval', workspaceId: 'workspace', actor: { id: 'actor', kind: 'agent', displayName: 'Agent 1', color: '#337abc' },
  createdAt: 1, state: 'pending', source: 'external-tool', reason: 'authorize', blocking: true,
  reversibility: 'irreversible', tier: 'timeSensitive', affordances: { accept: true, decline: true, cancel: true }, payload: { toolApproval },
}
let host: HTMLDivElement, root: Root
const respond = vi.fn(async () => {})
const close = vi.fn()
beforeEach(async () => {
  respond.mockClear()
  close.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  vi.stubGlobal('electronAPI', { interruptRespond: respond, interruptValidateTool: async (_id: string, args: Record<string, unknown>) => toolArgumentError(toolApproval.items[0].schemaRef, args) })
  await act(async () => { root.render(<ReviewBody record={record} approval={toolApproval} onClose={close} />) })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })
const button = (text: string, within: ParentNode = host) => [...within.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text)!
const group = (name: string) => host.querySelector(`[data-review-group="${name}"]`)!
const press = (key: string, controls: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...controls }))
async function fill(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value')!.set!
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}

test('T-I-21a.4.13 uses the window name and agent colour and Escape closes without answering', () => {
  expect(host.querySelector('[data-slideout-header]')?.textContent).toBe('Agent 1 wants to send an email')
  expect(host.querySelector<HTMLElement>('[data-tool-review]')?.style.getPropertyValue('--review-accent')).toBe('#337abc')
  expect(host.querySelector('[data-slideout-footer]')?.textContent).toContain('⌘↵ to allow')
  act(() => { press('Escape') })
  expect(close).toHaveBeenCalledOnce()
  expect(respond).not.toHaveBeenCalled()
})

test('T-I-21a.4.14 Gmail subject and body render in the Message group', () => {
  expect(group('content').textContent).toContain('Message')
  expect(group('content').textContent).toContain('Subject text')
  expect(group('content').textContent).toContain('Original message')
  expect(button("Exactly what's sentJSON").getAttribute('aria-expanded')).toBe('false')
})

test('T-I-21a.4.15 confirms an edit and Undo restores the original version', async () => {
  act(() => button('Edit', group('content')).click())
  await fill(group('content').querySelector('textarea')!, 'Revised message')
  act(() => button('Done', group('content')).click())
  expect(group('content').textContent).toContain('Edited by you')
  expect(button('Send with my edits').disabled).toBe(false)
  await act(async () => { button('Undo my edits').click() })
  expect(group('content').textContent).toContain('Original message')
  expect(group('content').textContent).not.toContain('Edited by you')
  expect(button('Allow')).toBeTruthy()
})

test('T-I-21a.4.16 an invalid email shows the field error and prevents sending', async () => {
  act(() => button('Edit', group('goesTo')).click())
  await fill(group('goesTo').querySelector('input')!, 'invalid')
  expect(group('goesTo').textContent).toContain('Gmail expects an email address here.')
  expect(host.textContent).toContain('1 field needs fixing before it can be sent')
  expect(button('Send with my edits').disabled).toBe(true)
})

test('T-I-21a.4.19 the menu exposes turn allowance and Skip, and Command Enter invokes Allow', async () => {
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="More answers"]')!.click())
  expect(button('Allow for the rest of this request')).toBeTruthy()
  await act(async () => button('Skip for now').click())
  expect(respond).toHaveBeenCalledWith({ id: record.id, resolution: 'cancel' })
  respond.mockClear()
  await act(async () => { root.render(<ReviewBody key="reopen" record={record} approval={toolApproval} onClose={close} />) })
  await act(async () => { press('Enter', { metaKey: true }) })
  expect(respond).toHaveBeenCalledWith({ id: record.id, resolution: 'accept', answer: { toolApproval: { choice: 'allow-once' } } })
})

test('T-I-21a.4.20 Escape closes the menu first and keyboard Allow is disabled when invalid', async () => {
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="More answers"]')!.click())
  expect(host.querySelector('[role="menu"]')?.textContent).not.toContain('Change what Gmail may do')
  act(() => { press('Escape') })
  expect(host.querySelector('[role="menu"]')).toBeNull()
  expect(close).not.toHaveBeenCalled()
  act(() => button('Edit', group('goesTo')).click())
  await fill(group('goesTo').querySelector('input')!, 'invalid')
  act(() => { press('Enter', { ctrlKey: true }) })
  expect(respond).not.toHaveBeenCalled()
  act(() => { press('Escape') })
  expect(close).toHaveBeenCalledOnce()
})

test('T-I-21b.1.04 a batch keeps item edits while stepping and sends only the kept items', async () => {
  const first = toolApproval.items[0]
  const approval = { ...toolApproval, items: [
    first,
    { ...first, id: 'two', args: { ...first.args, to: 'second@example.invalid' } },
    { ...first, id: 'three', args: { ...first.args, to: 'third@example.invalid' } },
  ] }
  const batchRecord = { ...record, id: 'batch-approval', payload: { toolApproval: approval } }
  await act(async () => root.render(<ReviewBody key="batch" record={batchRecord} approval={approval} onClose={close} />))
  expect(host.textContent).toContain('1 of 3 opened')
  expect(host.textContent).toContain('2 not opened yet')
  await act(async () => { press('ArrowLeft') })
  expect(host.textContent).toContain('Email 3 of 3')
  expect(host.textContent).not.toContain('⌘↵ to allow')
  await act(async () => { button('See all 3').click() })
  expect(host.textContent).toContain('What differs')
  const entries = [...host.querySelectorAll<HTMLButtonElement>('.review-batch-item')]
  expect(entries.map(entry => entry.querySelector('span')?.textContent)).toStrictEqual(['✓', '○', '✓'])
  await act(async () => entries[1].click())
  expect(host.textContent).toContain('Email 2 of 3')
  await act(async () => { press('ArrowRight') })
  expect(host.textContent).toContain('Email 3 of 3')
  await act(async () => { button("Don't send this one").click() })
  await act(async () => { button('Edit', group('content')).click() })
  await fill(group('content').querySelector('textarea')!, 'Revised')
  await act(async () => { button('Done', group('content')).click() })
  await act(async () => { press('ArrowRight'); })
  expect(host.textContent).not.toContain('Revised')
  await act(async () => { press('ArrowLeft'); })
  expect(host.textContent).toContain('Revised')
  await act(async () => button("Don't send any").click())
  expect(respond).toHaveBeenCalledWith({ id: batchRecord.id, resolution: 'decline' })
  await act(async () => root.render(<ReviewBody key="edited-batch" record={batchRecord} approval={approval} onClose={close} />))
  await act(async () => { button('Allow all 2').click() })
  expect(respond).toHaveBeenCalledWith({ id: batchRecord.id, resolution: 'accept', answer: {
    toolApproval: { choice: 'allow-once', items: [
      { id: 'one', args: { ...first.args, body: 'Revised' } }, { id: 'two' }, { id: 'three', dropped: true },
    ] },
  } })
})

test('T-I-21b.1.03 a terminal approval does not appear as a chat card', async () => {
  await act(async () => root.render(<ToolApprovalCard record={{
    ...record, payload: { toolApproval: { ...toolApproval, callerKind: 'terminal' } },
  }} />))
  expect(host.childElementCount).toBe(0)
})

test('T-I-24.2.08 the journal review is read-only and can allow a turn or skip', async () => {
  const approval: ToolApproval = {
    ...toolApproval, variant: 'journal', callerKind: 'terminal', toolId: 'cooperate-journal',
    action: 'read-journal', group: 'reads', service: 'CoOperate',
    items: [{ id: 'journal', summary: 'cooperate dev journal summary',
      args: { command: 'summary', folders: ['Synthetic Journal'], filters: { last: '2d' } },
      schemaRef: { type: 'object' } }]
  }
  const journalRecord: Interrupt = { ...record, payload: { toolApproval: approval } }
  await act(async () => { root.render(<ReviewBody key="journal" record={journalRecord} approval={approval} onClose={close} />) })
  expect(host.querySelector('.review-request')?.textContent).toBe('Agent 1 wants to read the optimization journal')
  expect(host.textContent).toContain('The optimization journal covers every workspace on this computer. Nothing is read until you choose.')
  expect([...group('details').querySelectorAll('dt')].map(label => label.textContent)).toStrictEqual(['Command', 'Folders', 'Filters'])
  expect(button('Edit')).toBeUndefined()
  expect(button('Exactly what will runJSON')).toBeDefined()
  expect(button("Don't allow")).toBeDefined()
  expect(host.textContent).not.toMatch(/\bsend\b/)
  await act(async () => { host.querySelector<HTMLButtonElement>('.review-more')?.click() })
  expect(host.textContent).toContain('Every read of the journal until the agent finishes this reply.')
  expect(host.textContent).toContain('Agent 1 carries on without the journal and may ask again.')
  await act(async () => { button('Allow for the rest of this request').click() })
  expect(respond).toHaveBeenLastCalledWith({ id: record.id, resolution: 'accept', answer: { toolApproval: { choice: 'allow-turn' } } })
})

test('T-I-24.2.08 on a joined screen the journal review names the server whose journal is read', async () => {
  const approval: ToolApproval = {
    ...toolApproval, variant: 'journal', callerKind: 'agent', toolId: 'cooperate-journal',
    action: 'read-journal', group: 'reads', service: 'CoOperate',
    items: [{ id: 'journal', summary: 'cooperate dev journal summary',
      args: { command: 'summary', folders: [], filters: {} }, schemaRef: { type: 'object' } }]
  }
  const journalRecord: Interrupt = { ...record, workspaceId: 'joined-ws', payload: { toolApproval: approval } }
  const joined = vi.fn(async (workspaceId: string) => workspaceId === 'joined-ws' ? { server: 'Synthetic Studio' } : null)
  vi.stubGlobal('electronAPI', { ...window.electronAPI, serveJoinedServer: joined })
  await act(async () => { root.render(<ReviewBody key="joined" record={journalRecord} approval={approval} onClose={close} />) })
  expect(joined).toHaveBeenCalledWith('joined-ws')
  expect(host.textContent).toContain('The optimization journal covers every workspace on Synthetic Studio. Nothing is read until you choose.')
  expect(host.textContent).not.toContain('this computer')
})

const journalApproval = (callerKind: 'agent' | 'terminal'): ToolApproval => ({
  variant: 'journal', callerKind, toolId: 'cooperate-journal', service: 'CoOperate', action: 'read-journal', group: 'reads', catchAll: false,
  items: [{ id: 'journal', summary: 'cooperate dev journal summary /tmp/made-up/Synthetic Journal --out /tmp/made-up/review --since-mark /tmp/made-up/review.mark',
    args: { command: 'summary', folders: ['/tmp/made-up/Synthetic Journal'], filters: { out: '/tmp/made-up/review', sinceMark: '/tmp/made-up/review.mark' } },
    schemaRef: { type: 'object' } }],
})
const textNodes = (node: Node): string[] => [...node.childNodes].flatMap(child => child.nodeType === Node.TEXT_NODE ? [child.textContent ?? ''] : textNodes(child))

test('T-I-24.2.08 the journal review shows the output path and mark file, and Don\'t allow and Skip for now answer decline and cancel', async () => {
  const approval = journalApproval('terminal')
  const journalRecord: Interrupt = { ...record, payload: { toolApproval: approval } }
  await act(async () => { root.render(<ReviewBody key="journal-decline" record={journalRecord} approval={approval} onClose={close} />) })
  expect(group('details').textContent).toContain('/tmp/made-up/review')
  expect(group('details').textContent).toContain('/tmp/made-up/review.mark')
  await act(async () => { button('Exactly what will runJSON').click() })
  const exact = JSON.parse([...host.querySelectorAll('pre.review-json')].at(-1)!.textContent!)
  expect(exact.filters).toStrictEqual({ out: '/tmp/made-up/review', sinceMark: '/tmp/made-up/review.mark' })
  expect(textNodes(host).filter(text => /\bsend\b/i.test(text))).toStrictEqual([])
  await act(async () => { button("Don't allow").click() })
  expect(respond).toHaveBeenLastCalledWith({ id: record.id, resolution: 'decline' })

  respond.mockClear()
  await act(async () => { root.render(<ReviewBody key="journal-skip" record={journalRecord} approval={approval} onClose={close} />) })
  await act(async () => { host.querySelector<HTMLButtonElement>('.review-more')?.click() })
  expect(button('Allow')).toBeDefined()
  await act(async () => { button('Skip for now').click() })
  expect(respond).toHaveBeenLastCalledWith({ id: record.id, resolution: 'cancel' })
})

test('T-I-24.2.08 the journal chat card says no "send", and Don\'t allow declines', async () => {
  const approval = journalApproval('agent')
  await act(async () => { root.render(<ToolApprovalCard record={{ ...record, payload: { toolApproval: approval } }} />) })
  expect(textNodes(host).filter(text => /\bsend\b/i.test(text))).toStrictEqual([])
  expect([...host.querySelectorAll('button')].map(item => item.textContent)).toStrictEqual(['Review…', 'Allow this once', "Don't allow"])
  await act(async () => { button("Don't allow").click() })
  expect(respond).toHaveBeenLastCalledWith({ id: record.id, resolution: 'decline' })
})
