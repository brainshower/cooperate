import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import { groupFileActivities, groupWorkRuns, toolTarget, unfixedFailures } from './activityGrouping'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import type { CodingMessage, ToolMessage } from './codingStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const bash = (id: string, command: string, status: ToolMessage['status'] = 'success'): ToolMessage =>
  ({ type: 'tool', id, toolCallId: `call-${id}`, name: 'bash', args: { command }, status, ...(status === 'error' ? { error: 'exit 2' } : {}) })
const edit = (id: string, path: string, status: ToolMessage['status'] = 'success'): ToolMessage =>
  ({ type: 'tool', id, toolCallId: `call-${id}`, name: 'edit', args: { path, oldText: 'a', newText: 'b' }, status })
const thought = (id: string, text = ''): CodingMessage => ({ type: 'assistant', id, text, thinking: 'hmm', streaming: false, stopReason: text ? 'stop' : 'toolUse' })

const turn: CodingMessage[] = [
  { type: 'user', id: 'u1', text: 'Does the voice agent have the skills?' },
  thought('a1'),
  bash('t1', 'cd /repo && grep -rn "voice:" src'),
  bash('t2', 'sed -n 1,60p src/voiceSession.ts'),
  thought('a2', 'Yes, it has the same skills.'),
]

let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useSettingsStore.setState({ agentCollapseFinishedWork: true })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

const render = (messages: CodingMessage[], running = false) => act(() => root.render(<ChatThread messages={messages} running={running} scrollKey="runs" />))
const run = () => host.querySelector<HTMLElement>('[data-work-run]')!
const head = () => run().querySelector<HTMLButtonElement>('.work-run-head')!
const shown = (id: string) => { const row = host.querySelector(`[data-message-id="${id}"]`); return !!row && !row.closest('[hidden]') }

test('groups thoughts and tool calls between replies into one run, moving the reply thought into it', () => {
  const items = groupWorkRuns(groupFileActivities(turn), () => false)
  expect(items.map(item => item.kind)).toStrictEqual(['entry', 'run', 'entry'])
  const runItem = items[1] as Extract<typeof items[number], { kind: 'run' }>
  expect(runItem.steps.map(step => [step.entry.messages[0].id, !!step.thinkingOnly])).toStrictEqual([['a1', false], ['t1', false], ['t2', false], ['a2', true]])
  expect(items[2]).toMatchObject({ kind: 'entry', hideThinking: true })
})

test('keeps a lone step as an ordinary row and leaves a lone thought inside its reply', () => {
  const items = groupWorkRuns(groupFileActivities([{ type: 'user', id: 'u', text: 'hi' }, thought('a', 'Hello')]), () => false)
  expect(items.map(item => item.kind)).toStrictEqual(['entry', 'entry'])
  expect(items[1]).toMatchObject({ hideThinking: false })
})

test('ends a run at a card that stands on its own', () => {
  const ask: ToolMessage = { type: 'tool', id: 'q', toolCallId: 'q', name: 'ask_user', args: {}, status: 'running' }
  const items = groupWorkRuns(groupFileActivities([bash('1', 'ls'), bash('2', 'ls'), ask, bash('3', 'ls')]), m => m.type === 'tool' && m.name === 'ask_user')
  expect(items.map(item => item.kind)).toStrictEqual(['run', 'entry', 'entry'])
})

test('treats a failure as fixed when a later call succeeds on the same file or program', () => {
  expect(toolTarget(bash('x', 'cd /repo && FOO=1 grep -n x a.ts'))).toBe('cmd:grep')
  const tools = [bash('1', 'grep -rn "voice:" src', 'error'), bash('2', 'grep -rn voice src'), edit('3', '/repo/a.ts', 'error'), bash('4', 'npm test', 'error'), edit('5', '/repo/b.ts')]
  expect([...unfixedFailures(tools)]).toStrictEqual(['3', '4'])
})

test('stays open while Pi works, then folds to one line when the reply starts', () => {
  render(turn.slice(0, 4), true)
  expect(head().getAttribute('aria-expanded')).toBe('true')
  expect(head().textContent).toContain('Working')
  expect(shown('t1') && shown('t2')).toBe(true)
  render(turn, false)
  expect(head().getAttribute('aria-expanded')).toBe('false')
  expect(head().textContent).toContain('Worked · 2 thoughts · 2 commands')
  expect(shown('t1')).toBe(false)
  expect(shown('a2')).toBe(true)
  act(() => head().click())
  expect(shown('t1')).toBe(true)
})

test('keeps an unfixed failure visible under the folded line, and hides a fixed one', () => {
  render([turn[0], bash('f1', 'grep -rn x src', 'error'), bash('ok', 'grep -rn y src'), edit('f2', '/repo/a.ts', 'error'), thought('done', 'I could not edit a.ts.')])
  expect(head().getAttribute('aria-expanded')).toBe('false')
  expect(head().textContent).toContain('1 failed')
  expect(shown('f1')).toBe(false)
  expect(shown('ok')).toBe(false)
  expect(shown('f2')).toBe(true)
})

test('leaves finished runs open when the setting is off', () => {
  useSettingsStore.setState({ agentCollapseFinishedWork: false })
  render(turn)
  expect(head().getAttribute('aria-expanded')).toBe('true')
  expect(shown('t1')).toBe(true)
})

const disabled = '{"error":"browser-control-disabled: enable Browser → Control in Cate Global Settings → Terminal agents","method":"cate.browser.command"}'
const clickFail = (id: string, ref: string, error = disabled): ToolMessage =>
  ({ type: 'tool', id, toolCallId: `call-${id}`, name: 'browser_click', args: { ref }, status: 'error', error })

test('folds back-to-back identical failures into one row with a count, folded or open', () => {
  render([{ type: 'user', id: 'u', text: 'research' }, thought('a1'), clickFail('c1', 'e12'), clickFail('c2', 'e13'), thought('a2'), clickFail('c3', 'e14'), bash('b1', 'ls'), thought('a3', 'Done.')])
  // Folded: one failed row, marked ×3; the summary still counts each failure.
  expect(head().textContent).toContain('3 failed')
  expect([shown('c1'), shown('c2'), shown('c3')]).toStrictEqual([true, false, false])
  const row = host.querySelector('[data-message-id="c1"]')!
  expect(row.querySelector('[data-activity-repeat]')!.textContent).toBe('×3')
  expect(row.querySelector('[data-activity-repeat]')!.getAttribute('title')).toBe('Failed the same way 3 times in a row')
  // Open: still one row; the thought between them stays.
  act(() => head().click())
  expect([shown('c1'), shown('c2'), shown('c3'), shown('b1')]).toStrictEqual([true, false, false, true])
  expect(host.querySelectorAll('[data-activity-repeat]')).toHaveLength(1)
})

test('keeps failures apart when the error differs or another step comes between', async () => {
  const { repeatedFailures } = await import('./activityGrouping')
  const steps = (messages: CodingMessage[]) => messages.map(message => ({ entry: { messages: [message] }, thinkingOnly: message.type === 'assistant' }))
  const other = clickFail('x2', 'e1', '{"error":"stale-ref: The page changed."}')
  expect(repeatedFailures(steps([clickFail('x1', 'e1'), other, clickFail('x3', 'e1')]) as never).folded.size).toBe(0)
  expect(repeatedFailures(steps([clickFail('y1', 'e1'), bash('y2', 'ls'), clickFail('y3', 'e1')]) as never).folded.size).toBe(0)
  const same = repeatedFailures(steps([clickFail('z1', 'e1'), thought('z2'), clickFail('z3', 'e2')]) as never)
  expect([...same.counts]).toStrictEqual([['z1', 2]])
  expect([...same.folded]).toStrictEqual(['z3'])
})
