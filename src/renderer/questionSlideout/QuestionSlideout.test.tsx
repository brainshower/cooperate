import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi, test } from 'vitest'
import type { Interrupt } from '../../shared/types'
import { presentAnswer, updateAnswer, useAnswerSessions } from '../interrupts/answerSessions'
import { SlideoutContents } from './SlideoutContents'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
const respond = vi.fn().mockResolvedValue(undefined)
const record = (id: string): Interrupt => ({ id, createdAt: 1, actor: { id, displayName: id, kind: 'agent', color: '#123' }, workspaceId: 'w', source: 'ask_user', reason: 'disambiguate-input', state: 'pending', blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true, decline: true, cancel: true }, payload: { questions: [{ text: `Question ${id}`, choices: ['A', 'B'] }] } })
beforeEach(() => { useAnswerSessions.setState({ sessions: [] }); respond.mockClear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); (window as any).electronAPI = { interruptRespond: respond, interruptClear: vi.fn().mockResolvedValue(undefined) } })
afterEach(() => { act(() => root.unmount()); host.remove() })
function Harness() { const sessions = useAnswerSessions(s => s.sessions); return <SlideoutContents sessions={sessions} form="outside" /> }
function render() { act(() => root.render(<Harness />)) }
function button(text: string) { return [...host.querySelectorAll('button')].find(b => b.textContent === text)! }
test('T-I-077 / T-I-090 shows all groups, sends answered groups only, and has no Hide or Escape dismissal', async () => {
  presentAnswer(record('Joe'), 'w:board'); presentAnswer(record('Ann'), 'w:board'); render()
  expect(button('Send').disabled).toBe(true)
  expect(host.querySelectorAll('[data-question-group]')).toHaveLength(2)
  expect(host.querySelectorAll('[data-question-number]')).toHaveLength(2)
  expect(host.textContent).not.toContain('Hide')
  act(() => host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(host.querySelectorAll('[data-question-group]')).toHaveLength(2)
  act(() => (host.querySelector('[role=radio]') as HTMLElement).click())
  await act(async () => button('Send').click())
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'Joe', resolution: 'accept', answer: { choices: [['A']] } })
})
test('T-I-094 confirms skip inside the slideout only with a draft and Keep preserves it', () => {
  presentAnswer(record('Joe'), 'w:board'); updateAnswer('Joe', { draft: { selected: [['A']], texts: [''], modelTouched: false } }); render()
  act(() => host.querySelector<HTMLButtonElement>('[aria-label=More]')!.click()); act(() => button('Skip for now').click())
  expect(host.textContent).toContain('Discard your answers and skip?')
  act(() => button('Keep').click()); expect(host.textContent).not.toContain('Discard your answers and skip?')
  expect(useAnswerSessions.getState().sessions[0].draft?.selected).toStrictEqual([['A']])
})

test('T-U-072 / T-I-086 header counts only waiting agents and renders only explicit time limits', () => {
  vi.useFakeTimers(); vi.setSystemTime(100000)
  try {
    presentAnswer({ ...record('Joe'), createdAt: 100000, timeoutMs: 252000 }, 'w:board')
    presentAnswer({ ...record('Ann'), createdAt: 100001 }, 'w:board'); presentAnswer({ ...record('Sal'), createdAt: 100002 }, 'w:board')
    render()
    expect(host.textContent).toContain('Joe and 2 others are asking')
    expect(host.textContent).toContain('0 of 3 answered')
    expect(host.textContent).toContain('Joe carries on without answers in 4:12')
    expect(host.textContent).not.toContain('Ann carries on')
    act(() => updateAnswer('Ann', { draft: { selected: [['B']], texts: [''], modelTouched: false } }))
    expect(host.textContent).toContain('1 of 3 answered')
  } finally { vi.useRealTimers() }
})
test('T-I-091 failed Send preserves answers and allows a successful retry', async () => {
  presentAnswer(record('Joe'), 'w:board'); updateAnswer('Joe', { draft: { selected: [['B']], texts: ['because'], modelTouched: false } }); render()
  respond.mockRejectedValueOnce(new Error('Disconnected'))
  await act(async () => button('Send').click())
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Disconnected')
  expect(useAnswerSessions.getState().sessions[0].draft?.texts).toStrictEqual(['because'])
  await act(async () => button('Send').click())
  expect(respond).toHaveBeenCalledTimes(2)
  expect(host.querySelector('[role=alert]')).toBeNull()
})
test('T-I-090 command-enter sends a partially answered group without fabricating its blank answer', async () => {
  presentAnswer({ ...record('Joe'), payload: { questions: [{ text: 'First?' }, { text: 'Second?' }] } }, 'w:board')
  updateAnswer('Joe', { draft: { selected: [[], []], texts: ['', 'Second answer'], modelTouched: false } }); render()
  await act(async () => host.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })))
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'Joe', resolution: 'accept', answer: { choices: [[], []], text: 'Second?\nSecond answer', notes: ['', 'Second answer'] } })
})
test('T-I-095 Skip uses one clear operation and never sends a second response', async () => {
  presentAnswer(record('Joe'), 'w:board'); render()
  act(() => host.querySelector<HTMLButtonElement>('[aria-label=More]')!.click())
  await act(async () => button('Skip for now').click())
  expect(window.electronAPI.interruptClear).toHaveBeenCalledExactlyOnceWith({ id: 'Joe' })
  expect(respond).not.toHaveBeenCalled()
})
test('T-I-096 / T-I-097 stopped drafts are read-only, copyable and removable without affecting waiting groups', async () => {
  const stopped = { ...record('Joe'), state: 'expired' as const, resolution: 'timeout' as const, timeoutMs: 120000 }
  presentAnswer(stopped, 'w:board'); updateAnswer('Joe', { draft: { selected: [['A']], texts: ['kept note'], modelTouched: false } })
  presentAnswer(record('Ann'), 'w:board')
  const copy = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  render()
  expect(host.textContent).toContain('Ann is asking')
  expect(host.textContent).toContain('No answer within 2 minutes, so Joe carried on without them.')
  expect(host.querySelector('[data-question-group=Joe] textarea')).toBeNull()
  await act(async () => button('Copy').click())
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('kept note'))
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Remove Joe\'s stopped answers"]')!.click())
  expect(host.querySelectorAll('[data-question-group]')).toHaveLength(1)
  expect(respond).not.toHaveBeenCalled()
})
test.each([
  ['acquire', { site: 'archive.test', panelId: 'browser' }, 'Done'],
  ['join-request', { boardId: 'board', boardName: 'Plan' }, 'Accept'],
  ['claim-return-request', { panelId: 'terminal', initialClaim: true }, 'Grant ownership'],
  ['claim-return-request', { panelId: 'browser' }, 'Give it back'],
] as const)('T-I-098 / T-I-102 / T-I-104 / T-I-105 %s places the request before the note and preserves its response contract', async (reason, payload, label) => {
  presentAnswer({ ...record('Joe'), reason, payload, narrative: 'I need your decision.' }, 'w:target'); render()
  const group = host.querySelector('[data-question-group]')!
  const note = group.querySelector('[data-agent-note]')!
  expect(note.textContent).toBe('I need your decision.')
  expect(note.previousElementSibling?.textContent).toContain(reason === 'acquire' ? 'needs you to log in' : 'asks')
  await act(async () => button(label).click())
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'Joe', resolution: 'accept' })
})

test('T-I-085 asker links use chat or terminal only where an asker can be opened', () => {
  const open=vi.fn()
  for (const [id,source] of [['chat','ask_user'],['terminal','cate-ask'],['closed-terminal','cate-ask']] as const) presentAnswer({...record(id),source,askerPanelId:id},'w:board')
  act(()=>root.render(<SlideoutContents sessions={useAnswerSessions.getState().sessions} form="outside" canOpenAsker={r=>r.id!=='closed-terminal'} onAsker={open}/>))
  expect(host.textContent?.match(/Open chat ↗/g)).toHaveLength(1)
  expect(host.textContent?.match(/Open terminal ↗/g)).toHaveLength(1)
  expect(host.querySelector('[data-question-group="closed-terminal"]')!.textContent).not.toContain('Open ')
  act(()=>button('Open chat ↗').click());expect(open).toHaveBeenCalledWith(expect.objectContaining({id:'chat'}))
})
test('T-I-097 removing an earlier stopped group preserves the later question number', () => {
  presentAnswer(record('Joe'),'w:board');presentAnswer(record('Ann'),'w:board')
  updateAnswer('Joe',{draft:{selected:[['A']],texts:[''],modelTouched:false}})
  const sessions=useAnswerSessions.getState().sessions
  useAnswerSessions.setState({sessions:sessions.map(s=>s.record.id==='Joe'?{...s,record:{...s.record,state:'expired',resolution:'timeout'}}:s)})
  render()
  expect(host.querySelector('[data-question-group="Ann"] [data-question-number]')?.textContent).toBe('2')
  act(()=>host.querySelector<HTMLButtonElement>('[aria-label="Remove Joe\'s stopped answers"]')!.click())
  expect(host.querySelector('[data-question-group="Ann"] [data-question-number]')?.textContent).toBe('2')
})

test('T-I-091 one group failing does not prevent another group from sending, and the failed draft stays', async () => {
  for (const id of ['Joe','Ann']) {presentAnswer(record(id),'w:board');updateAnswer(id,{draft:{selected:[['A']],texts:[''],modelTouched:false}})}
  respond.mockRejectedValueOnce(new Error('Joe offline')).mockResolvedValueOnce(undefined)
  render(); await act(async()=>button('Send').click())
  expect(respond.mock.calls.map(call=>call[0].id)).toStrictEqual(['Joe','Ann'])
  expect(useAnswerSessions.getState().sessions.find(s=>s.record.id==='Joe')).toMatchObject({error:'Joe offline',draft:{selected:[['A']]}})
  expect(useAnswerSessions.getState().sessions.find(s=>s.record.id==='Ann')?.error).toBeUndefined()
  expect(button('Send').disabled).toBe(false)
})
test.each(['Skip for now','Decline to answer'])('T-I-094 %s confirms once, keeps all drafts, then applies to every waiting group', async label => {
  for (const id of ['Joe','Ann']) {presentAnswer(record(id),'w:board');updateAnswer(id,{draft:{selected:[['A']],texts:[''],modelTouched:false}})}
  render()
  const openMenu=()=>act(()=>host.querySelector<HTMLButtonElement>('[aria-label=More]')!.click())
  openMenu();act(()=>button(label).click());act(()=>button('Keep').click())
  expect(useAnswerSessions.getState().sessions.every(s=>s.draft?.selected[0][0]==='A')).toBe(true)
  expect(respond).not.toHaveBeenCalled();expect(window.electronAPI.interruptClear).not.toHaveBeenCalled()
  openMenu();act(()=>button(label).click());await act(async()=>button('Discard').click())
  const calls=label==='Skip for now' ? vi.mocked(window.electronAPI.interruptClear).mock.calls : respond.mock.calls
  expect(calls.map(call=>call[0].id)).toStrictEqual(['Joe','Ann'])
})

// REQ-033: the slideout takes keyboard focus once, and only when that cannot interrupt the user.
test.each(['in view', 'typing elsewhere', 'out of view', 'pointer outside', 'key outside', 'camera move'] as const)('T-I-083 focus rule: %s', async scene => {
  const { QuestionSlideoutHost } = await import('./QuestionSlideout')
  const { useInterruptStore } = await import('../interrupts/interruptStore')
  const { useAppStore } = await import('../stores/appStore')
  const { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } = await import('../stores/canvasStore')
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const canvas = getOrCreateCanvasStoreForPanel('t-i-083')
  const composer = document.createElement('textarea'), terminal = document.createElement('div')
  document.body.append(composer)
  terminal.dataset.terminalPanelId = 'terminal-a'; terminal.dataset.workspaceId = 'w'
  const left = scene === 'out of view' ? -900 : 40
  vi.spyOn(terminal, 'getBoundingClientRect').mockReturnValue({ x: left, y: 40, left, top: 40, right: left + 300, bottom: 340, width: 300, height: 300 } as DOMRect)
  useAppStore.setState({ selectedWorkspaceId: 'w', workspaces: [{ id: 'w', name: 'W', color: '#999', rootPath: '/w', panels: { 'terminal-a': { id: 'terminal-a', type: 'terminal', title: 'Terminal', isDirty: false } } }] } as never)
  const spent = scene === 'pointer outside' || scene === 'key outside' || scene === 'camera move'
  try {
    // A spent focus is decided before the window is on screen; the others meet a visible window.
    if (!spent) document.body.append(terminal)
    if (scene === 'typing elsewhere') composer.focus()
    act(() => root.render(<QuestionSlideoutHost />))
    act(() => useInterruptStore.setState({ pending: [{ ...record('focus'), askerPanelId: 'terminal-a', source: 'cate-ask' }], resolvedIds: [] }))
    expect(useAnswerSessions.getState().sessions).toHaveLength(1)
    if (scene === 'pointer outside') act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    if (scene === 'key outside') act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    if (scene === 'camera move') act(() => canvas.getState().setViewportOffset({ x: 100, y: 0 }))
    if (spent) document.body.append(terminal)
    act(() => vi.advanceTimersByTime(32))
    const slideout = document.querySelector<HTMLElement>('[data-question-slideout]')!
    expect(slideout).not.toBeNull()
    expect(slideout.contains(document.activeElement)).toBe(scene === 'in view')
    if (scene === 'typing elsewhere') expect(document.activeElement).toBe(composer)
  } finally {
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['focus'] }))
    composer.remove(); terminal.remove(); releaseCanvasStoreForPanel('t-i-083'); vi.useRealTimers(); vi.restoreAllMocks()
  }
})

// REQ-030 c3: the slideout is window chrome outside the panel, so the one-right-pane rule
// (INV-09) does not count it. A Kanban or Map window with a question showing still opens
// and closes its own right-side panes, and the question stays out the whole time.
const rightPanes = [
  ['Kanban card pane', 'kanban', '[data-card-id]', '[aria-label="Card details"]', 'Close card details'],
  ['Map node pane', 'map', '[data-node-id="alpha"]', '[aria-label="Node details"]', 'Close node details'],
  ['Kanban settings sheet', 'kanban', '[aria-label="Board settings"]', '[data-settings-sheet]', 'Close board settings'],
] as const
test.each(rightPanes)('T-I-078 the %s opens and closes beside the slideout', async (_pane, kind, open, shown, close) => {
  const { QuestionSlideoutHost } = await import('./QuestionSlideout')
  const { useInterruptStore } = await import('../interrupts/interruptStore')
  const { useAppStore } = await import('../stores/appStore')
  const { useBoardStore } = await import('../kanban/boardStore')
  const { default: KanbanPanel } = await import('../panels/KanbanPanel')
  const { default: MapView } = await import('../map/MapView')
  const { payload, detail } = await import('../kanban/fixtures.test-support')
  const { mapActors, mapSnapshot } = await import('../map/fixtures.test-support')
  HTMLElement.prototype.scrollIntoView ??= () => {}
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  Object.assign(window.electronAPI, { boardState: vi.fn().mockResolvedValue(payload()), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()), boardOp: vi.fn().mockResolvedValue({ ok: true }) })
  useBoardStore.setState({ workspaces: { ws: payload() } })
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'W', color: '#999', rootPath: '/ws', panels: { panel: { id: 'panel', type: kind, title: 'Window', isDirty: false } } }] } as never)
  // The window the question is about, on screen; its content is the real Kanban or Map view.
  const panelWindow = document.createElement('div')
  panelWindow.dataset.panelHost = 'panel'; panelWindow.dataset.workspaceId = 'ws'
  document.body.append(panelWindow)
  vi.spyOn(panelWindow, 'getBoundingClientRect').mockReturnValue({ x: 40, y: 40, left: 40, top: 40, right: 640, bottom: 540, width: 600, height: 500 } as DOMRect)
  const windowRoot = createRoot(panelWindow)
  const slideout = () => document.querySelector('[data-question-slideout]')
  try {
    await act(async () => {
      windowRoot.render(kind === 'kanban'
        ? <KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />
        : <MapView snapshot={mapSnapshot()} actors={mapActors} writable sessionKey="map" onAction={vi.fn()} onMarkRead={vi.fn()} />)
      await Promise.resolve()
    })
    act(() => root.render(<QuestionSlideoutHost />))
    act(() => useInterruptStore.setState({ pending: [{ ...record('pane'), workspaceId: 'ws', source: 'cate-ask', surfaceId: 'panel' }], resolvedIds: [] }))
    const question = slideout()
    expect(question?.getAttribute('data-question-slideout')).toBe('ws:panel')

    await act(async () => panelWindow.querySelector<HTMLElement>(open)!.click())
    expect(panelWindow.querySelector(shown)).not.toBeNull()
    expect(slideout()).toBe(question)

    act(() => panelWindow.querySelector<HTMLButtonElement>(`[aria-label="${close}"]`)!.click())
    expect(panelWindow.querySelector(shown)).toBeNull()
    expect(slideout()).toBe(question)
  } finally {
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['pane'] }))
    act(() => windowRoot.unmount()); panelWindow.remove(); vi.restoreAllMocks()
  }
})

// A terminal's own permission prompt (a terminal-hook record) is answered in the terminal:
// it gets no slideout, while a `cooperate ask` from the same terminal does.
test('T-I-078 a terminal-hook record gets no slideout', async () => {
  const { QuestionSlideoutHost } = await import('./QuestionSlideout')
  const { useInterruptStore } = await import('../interrupts/interruptStore')
  const { useAppStore } = await import('../stores/appStore')
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  useAppStore.setState({ selectedWorkspaceId: 'w', workspaces: [{ id: 'w', name: 'W', color: '#999', rootPath: '/w', panels: { 'terminal-a': { id: 'terminal-a', type: 'terminal', title: 'Terminal', isDirty: false } } }] } as never)
  const terminal = document.createElement('div')
  terminal.dataset.terminalPanelId = 'terminal-a'; terminal.dataset.workspaceId = 'w'
  document.body.append(terminal)
  vi.spyOn(terminal, 'getBoundingClientRect').mockReturnValue({ x: 40, y: 40, left: 40, top: 40, right: 340, bottom: 340, width: 300, height: 300 } as DOMRect)
  try {
    act(() => root.render(<QuestionSlideoutHost />))
    const hook = { ...record('hook'), source: 'terminal-hook' as const, askerPanelId: 'terminal-a' }
    act(() => useInterruptStore.setState({ pending: [hook], resolvedIds: [] }))
    expect(document.querySelector('[data-question-slideout]')).toBeNull()
    expect(useAnswerSessions.getState().sessions).toHaveLength(0)
    // The same terminal asking with `cooperate ask` gets one, so the window could show a slideout.
    act(() => useInterruptStore.setState({ pending: [hook, { ...hook, id: 'asked', source: 'cate-ask' }], resolvedIds: [] }))
    expect(document.querySelector('[data-question-slideout]')?.getAttribute('data-interrupt-floating')).toBe('asked')
  } finally {
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['hook', 'asked'] }))
    terminal.remove(); vi.restoreAllMocks()
  }
})
