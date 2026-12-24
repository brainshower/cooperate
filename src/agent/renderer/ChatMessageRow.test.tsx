import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import type { AssistantMessage } from './codingStore'
import { frameTimeFromName, MessageRow, ThreadPanelContext } from './ChatMessageRow'
import { buildContextToken, encodePromptedText as encodeText, type ContextEnvelope as Envelope } from '../../shared/contextCapture'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('assistant thinking presentation', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('keeps live thinking text outside the transparent shimmer container', () => {
    const msg: AssistantMessage = {
      type: 'assistant',
      id: 'assistant-thinking',
      text: '',
      thinking: 'Reasoning remains readable while it streams.',
      streaming: true,
    }

    act(() => root.render(<MessageRow msg={msg} shimmer />))

    const row = host.firstElementChild as HTMLElement
    expect(row.className).not.toContain('cate-notif-pulse')
    expect(host.querySelector('.activity-text')?.className).toContain('cate-notif-pulse')

    act(() => {
      host.querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(host.querySelector('pre')?.textContent).toContain('Reasoning remains readable')
  })
})

// -----------------------------------------------------------------------------
// T-I-017 (REQ-037, Build Spec C-11/C-12) — a sent user message with context
// blocks renders pills, hover shows the tooltip, an unmatched token renders
// the dashed "text only" pill, and Copy message copies the typed text only.
// -----------------------------------------------------------------------------
import { vi, test } from 'vitest'
import { encodePromptedText, type ContextEnvelope } from '../../shared/contextCapture'
import type { UserMessage } from './codingStore'

describe('user rows with context references (REQ-037)', () => {
  let host: HTMLDivElement
  let root: Root
  const writeText = vi.fn(() => Promise.resolve())
  const envelope: ContextEnvelope = {
    capturedAt: '2026-09-22T14:03:09.000Z',
    path: [
      { kind: 'workspace', id: 'ws', label: 'Cate' },
      { kind: 'board', id: 'b-1', label: 'Plan' },
      { kind: 'column', id: 'doing', label: 'Doing' },
      { kind: 'card', id: 'k-73', label: 'Wire PTT turn boundary', detail: { truncated: false } },
    ],
    rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' }, location: null },
  }
  const cursor: ContextEnvelope = {
    capturedAt: '2026-09-22T14:04:00.000Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'file', id: '/a/voice.md', label: 'voice.md' }, { kind: 'cursor', id: null, label: 'L142:C3', position: { line: 142, column: 3 }, detail: { truncated: false } }],
    rendering: { windowId: 1, panel: { id: 'p-2', type: 'editor', mode: 'source' }, location: null },
  }

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    writeText.mockClear()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

  const render = (text: string): void => {
    const msg: UserMessage = { type: 'user', id: 'u-1', text, createdAt: Date.UTC(2026, 8, 22, 14, 5) }
    act(() => root.render(<MessageRow msg={msg} />))
  }
  const bubble = (): HTMLElement => host.querySelector('[data-testid="user-message-text"]')!
  const pills = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-testid="context-pill"]')]

  it('T-I-017 strips trailing blocks and renders each matched token as a pill with kind and display label; no framing line or JSON is visible', () => {
    const typed = 'Look at @context[card:k-73 "Wire PTT turn boundary"] and @context[cursor "voice.md L142"] please'
    render(encodePromptedText(typed, [envelope, cursor]))
    expect(bubble().textContent).not.toContain('cate-context')
    expect(bubble().textContent).not.toContain('Format: Cate context capture')
    expect(bubble().textContent).not.toContain('"capturedAt"')
    expect(bubble().textContent?.startsWith('Look at ')).toBe(true)
    expect(bubble().textContent?.endsWith(' please')).toBe(true)
    expect(pills()).toHaveLength(2)
    expect(pills()[0].dataset.attached).toBe('true')
    expect(pills()[0].dataset.ref).toBe('card:k-73')
    expect(pills()[0].querySelector('.ctx-kind')?.textContent).toBe('card')
    expect(pills()[0].querySelector('.ctx-label')?.textContent).toBe('Wire PTT turn boundary')
    expect(pills()[0].querySelector('.ctx-icon')?.getAttribute('data-panel')).toBe('kanban')
    // The null-id token matches its block by label recomputed from the envelope.
    expect(pills()[1].dataset.attached).toBe('true')
    expect(pills()[1].querySelector('.ctx-label')?.textContent).toBe('voice.md L142')
    // Not clickable: no handler, default cursor (the stylesheet sets it; no role/button here).
    expect(pills()[0].tagName).toBe('SPAN')
    expect(pills()[0].querySelector('button, a')).toBeNull()
  })

  it('T-I-017 hovering an attached pill shows "Context attached", the capture time and the breadcrumb; a text-only pill shows none', () => {
    render(encodePromptedText('see @context[card:k-73 "Wire PTT turn boundary"]', [envelope]))
    act(() => { pills()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(300) })
    const tooltip = document.querySelector<HTMLElement>('[data-testid="context-pill-tooltip"]')
    expect(tooltip).not.toBeNull()
    expect(tooltip!.textContent).toContain('Context attached')
    const at = new Date('2026-09-22T14:03:09.000Z')
    const pad = (n: number): string => String(n).padStart(2, '0')
    expect(tooltip!.textContent).toContain(`captured ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`)
    const crumbs = tooltip!.querySelector('[data-testid="context-pill-breadcrumb"]')!
    expect(crumbs.textContent).toBe('Cate›Plan›Doing›Wire PTT turn boundary')
    expect(crumbs.querySelector('.ctx-tooltip-focus')?.textContent).toBe('Wire PTT turn boundary')
    expect(crumbs.querySelectorAll('.ctx-tooltip-sep')).toHaveLength(3)
    act(() => { pills()[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    expect(document.querySelector('[data-testid="context-pill-tooltip"]')).toBeNull()

    render('typed @context[card:k-99 "Gone"] only')
    expect(pills()[0].dataset.attached).toBe('false')
    act(() => { pills()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(300) })
    expect(document.querySelector('[data-testid="context-pill-tooltip"]')).toBeNull()
  })

  it('T-I-017 an unmatched token renders the dashed "text only" pill; text resembling a block mid-message or a malformed token stays as typed', () => {
    render('typed @context[card:k-99 "Gone"] only')
    expect(pills()).toHaveLength(1)
    expect(pills()[0].dataset.attached).toBe('false')
    expect(pills()[0].querySelector('.ctx-kind')?.textContent).toBe('text only')
    expect(pills()[0].querySelector('.ctx-label')?.textContent).toBe('Gone')
    const mid = `<cate-context ref="card:k-73" capturedAt="x">\nframing\n{"not":"env"}\n</cate-context>\n\nand more @context[nonsense]`
    render(mid)
    expect(pills()).toHaveLength(0)
    expect(bubble().textContent).toBe(mid)
  })

  it('T-I-017 Copy message copies the typed text with tokens as text and no blocks', () => {
    const typed = 'Look at @context[card:k-73 "Wire PTT turn boundary"] please'
    render(encodePromptedText(typed, [envelope]))
    act(() => { host.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click() })
    expect(writeText).toHaveBeenCalledWith(typed)
    // A plain message copies unchanged.
    render('plain text')
    act(() => { host.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click() })
    expect(writeText).toHaveBeenLastCalledWith('plain text')
    expect(bubble().textContent).toBe('plain text')
  })
})

test('T-U-014 reopens a saved legacy subagent call with its rich subagent card', () => {
  const host = document.createElement('div'); const root = createRoot(host)
  const msg = JSON.parse('{"type":"tool","id":"old","toolCallId":"old","name":"subagent","status":"done","args":{},"subagent":{"results":[{"agent":"Researcher","task":"Find the source","text":"Saved result","exitCode":0,"parts":[],"usage":{"input":0,"output":0,"totalTokens":0,"cost":0}}]}}')
  try {
    act(() => root.render(<MessageRow msg={msg} />))
    expect(host.textContent).toContain('subagent')
    expect(host.textContent).toContain('1 task')
    expect(host.textContent).toContain('Researcher')
    expect(host.textContent).toContain('Find the source')
  } finally { act(() => root.unmount()) }
})

test('T-U-092 a Cate tool call the host refused renders as failed: status error, an error line in the danger colour and the text of the refusal', async () => {
  const { handleCodingEvent, useCodingStore } = await import('./codingStore')
  const panel = 'refused-panel'
  useCodingStore.getState().init(panel)
  handleCodingEvent(panel, { type: 'tool_execution_start', toolCallId: 'm1', toolName: 'map_apply', args: { map: 'map_123abc', ops: [{ op: 'add', parent: null, title: 'Bugs' }] } })
  // What Pi sends for a tool that threw: isError, with the thrown text as the content.
  handleCodingEvent(panel, { type: 'tool_execution_end', toolCallId: 'm1', isError: true, result: { content: [{ type: 'text', text: '{"ok":false,"code":"no-such-map","message":"Map not found"}' }] } })
  const msg = useCodingStore.getState().panels[panel].messages.find(message => message.type === 'tool')!
  expect(msg).toMatchObject({ status: 'error', error: 'Tool reported an error' })
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    act(() => root.render(<MessageRow msg={msg} />))
    expect(host.querySelector('[data-tool-name="map_apply"]')!.getAttribute('data-tool-status')).toBe('error')
    // The row says it failed in plain words; the host's own text stays under Raw output.
    expect(host.querySelector('.activity-row')!.hasAttribute('data-activity-failed')).toBe(true)
    expect(host.querySelector('.activity-verb')!.textContent).toBe("Couldn't update map")
    expect(host.querySelector('[data-activity-meta]')!.textContent).toBe('Not found')
    act(() => { host.querySelector('.activity-chevron')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(host.querySelector('[data-canvas-failure="no-such-map"]')!.textContent).toBe("The agent asked for a board, map, card or column that doesn't exist.")
    act(() => { host.querySelector('[data-search-raw-toggle]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(host.querySelector('[data-search-raw]')!.textContent).toContain('Map not found')
  } finally { act(() => root.unmount()) }
})


describe('steering delivery badges', () => {
  let host: HTMLDivElement
  let root: Root
  const writeText = vi.fn(async () => {})
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    writeText.mockClear()
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  })
  afterEach(() => { act(() => root.unmount()); host.remove() })

  it.each(['sending', 'queued', 'delivered', 'cancelled', 'failed'] as const)('shows %s outside the copied message', delivery => {
    const msg: UserMessage = { type: 'user', id: 'u', text: 'Cate, not Kate', createdAt: 1, delivery }
    act(() => root.render(<MessageRow msg={msg} />))
    const badge = host.querySelector<HTMLElement>('[data-steering-delivery]')!
    expect(badge.textContent?.trim()).toBe(delivery[0].toUpperCase() + delivery.slice(1))
    expect(badge.getAttribute('role')).toBe('status')
    expect(badge.getAttribute('aria-live')).toBe('polite')
    expect(host.querySelector('[data-testid="user-message-text"]')?.textContent).toBe('Cate, not Kate')
    if (delivery === 'queued') expect(badge.title).toBe('Waiting for the current response and its tool calls to finish')
    if (delivery === 'delivered') expect(badge.title).toBe('Added to the conversation for the next model response')
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
    expect(writeText).toHaveBeenCalledWith('Cate, not Kate')
  })

  it('shows error notices as an expandable row and leaves other notices centred', () => {
    const raw = '400 {"type":"error","error":{"type":"invalid_request_error","message":"Update required."},"request_id":"req_1"}'
    act(() => root.render(<MessageRow msg={{ type: 'system', id: 'e', text: raw, kind: 'error' }} />))
    const row = host.querySelector('.activity-row[data-activity-family="error"][data-activity-failed]')!
    expect(row.querySelector('.activity-verb')?.textContent).toBe('Error')
    expect(row.querySelector('[data-activity-subject]')?.textContent).toBe('Agent response stopped')
    expect(host.textContent).toContain('The agent stopped for an unknown reason. Review the technical details, then try again.')
    expect(host.textContent).not.toContain('request_id')
    act(() => row.querySelector<HTMLButtonElement>('[aria-label="Expand details"]')!.click())
    expect(host.querySelector('pre.select-text')?.textContent).toBe(raw)
    act(() => row.querySelector<HTMLButtonElement>('[data-activity-subject]')!.click())
    expect(host.querySelector('pre')).toBeNull()
    for (const kind of ['info', 'warning'] as const) {
      act(() => root.render(<MessageRow msg={{ type: 'system', id: kind, text: 'Context compacted.', kind }} />))
      expect(host.querySelector('.activity-row')).toBeNull()
      expect(host.querySelector('.text-center')?.textContent).toBe('Context compacted.')
    }
  })

  it('updates the same badge and leaves ordinary messages without one', () => {
    const msg: UserMessage = { type: 'user', id: 'u', text: 'correction', delivery: 'queued' }
    act(() => root.render(<MessageRow msg={msg} />))
    const badge = host.querySelector('[role="status"]')
    act(() => root.render(<MessageRow msg={{ ...msg, delivery: 'delivered' }} />))
    expect(host.querySelector('[role="status"]')).toBe(badge)
    expect(badge?.textContent?.trim()).toBe('Delivered')
    act(() => root.render(<MessageRow msg={{ type: 'user', id: 'normal', text: 'ordinary' }} />))
    expect(host.querySelector('[role="status"]')).toBeNull()
  })
})

describe('sent reply quotes (Smart Agent Replies)', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
  afterEach(() => { act(() => root.unmount()); host.remove() })

  const envelope = (type: 'kanban' | 'cateAgent', panelId: string): Envelope => ({
    capturedAt: '2026-11-03T10:00:00.000Z',
    path: type === 'kanban'
      ? [{ kind: 'workspace', id: 'ws', label: 'acme-site' }, { kind: 'board', id: 'b-3', label: 'Plan' }, { kind: 'card', id: 'k-1', label: 'Alpha' }]
      : [{ kind: 'workspace', id: 'ws', label: 'acme-site' }, { kind: 'session', id: 'ch-1', label: 'Chat' }, { kind: 'message', id: 'm34', label: 'assistant, 18:30' }],
    rendering: { windowId: 1, panel: { id: panelId, type }, location: null },
  })
  const sent = (env: Envelope, hostPanelId: string) => {
    const token = buildContextToken(env)
    const text = encodeText(`> The quoted passage\n> — ${token}\n\nMy answer`, [env])
    act(() => root.render(<ThreadPanelContext.Provider value={hostPanelId}><MessageRow msg={{ type: 'user', id: 'u', text }} /></ThreadPanelContext.Provider>))
  }

  it('a quote from another window shows its source label beside the number, above the quote', () => {
    sent(envelope('kanban', 'p-board'), 'p-pi')
    const item = host.querySelector('[data-reply-quote="1"]')!
    expect(item.textContent).toContain('Plan › Alpha')
    expect(item.textContent).toContain('The quoted passage')
    expect(host.querySelector('[data-testid="context-pill"]')).toBeNull()
  })

  it('a quote of this same chat shows as a plain Pi quote', () => {
    sent(envelope('cateAgent', 'p-pi'), 'p-pi')
    const item = host.querySelector('[data-reply-quote="1"]')!
    expect(item.tagName).toBe('BUTTON')
    expect(item.textContent).toBe('1The quoted passage')
    expect(host.querySelector('[data-testid="context-pill"]')).toBeNull()
  })

  it('renders the general comments boundary after the numbered quotes', () => {
    const text = '> One\n\nAnswer one\n\n> Two\n\nAnswer two\n\n---\n\n## General comments\n\nOne more thing.'
    act(() => root.render(<MessageRow msg={{ type: 'user', id: 'u', text }} />))
    const divider = host.querySelector('hr')!
    expect(divider.parentElement?.previousElementSibling?.textContent).toBe('Answer two')
    expect(divider.parentElement?.textContent).toBe('General comments')
    expect(divider.parentElement?.nextElementSibling?.textContent).toBe('One more thing.')
    expect(host.querySelector('[data-reply-quote="2"]')?.textContent).toBe('2Two')
  })

  it('keeps a standalone Markdown rule as message text', () => {
    const text = '> One\n\nAnswer one\n\n---\n\nMore detail.'
    act(() => root.render(<MessageRow msg={{ type: 'user', id: 'u', text }} />))
    expect(host.querySelector('hr')).toBeNull()
    expect(host.textContent).toContain('Answer one\n\n---\n\nMore detail.')
  })
})

// -----------------------------------------------------------------------------
// T-U-149 (Extensions REQ-011.10) — the `extension_open` that makes an extension
// ready adds no card (the install card reads Ready); a later one adds an item
// link card.
// -----------------------------------------------------------------------------
import type { ToolMessage } from './codingStore'
import { useExtensionsStore } from '../../renderer/stores/extensionsStore'
import { AnswerLinks } from './AnswerLinks'
import { ActivityNavigationProvider } from './activityNavigation'
import { t as translate } from '../../shared/i18n'

vi.mock('../../renderer/extensions/openExtensionItem', () => ({ showExtension: vi.fn(async () => {}), openExtensionItemAsUser: vi.fn(async () => {}) }))

describe('extension cards in the thread (REQ-011.10)', () => {
  let host: HTMLDivElement
  let root: Root
  const add: ToolMessage = { type: 'tool', id: 'add', toolCallId: 'add', name: 'extension_add', args: {}, status: 'success',
    result: JSON.stringify({ status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board', icon: 'note' }, installedVersion: null, newVersion: 1, access: [], accessEntries: [], moreAccess: [], requestId: 'req-1' }) }
  const open = (id: string, extra: Record<string, unknown> = {}): ToolMessage => ({ type: 'tool', id, toolCallId: id, name: 'extension_open', args: { extension: 'sticky-board' }, status: 'success',
    result: JSON.stringify({ panelId: 'p1', item: { id: 'itm_1a2b3c', name: 'Vendor renewal' }, record: null, focused: false, alreadyOpen: false, ...extra }) })
  const thread = async (...messages: ToolMessage[]) => {
    await act(async () => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws" sourcePanelId="chat-panel">
      {messages.map(msg => <div key={msg.id} data-row={msg.id}><MessageRow msg={msg} /></div>)}
      <AnswerLinks messages={messages} records={[]} />
    </ActivityNavigationProvider>))
  }

  beforeEach(() => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: {
      extensionItem: vi.fn(async () => ({ id: 'itm_1a2b3c', name: 'Vendor renewal', kind: 'board', extension: 'sticky-board', savedIn: 'workspace', path: 'x', archived: false, missing: false, readOnly: null })),
      onExtensionItemsChanged: vi.fn(() => () => {}), extensionList: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}),
    } })
    useExtensionsStore.setState({ entries: [], installedLoaded: true, refresh: async () => {},
      installed: [{ id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 1, state: 'ready', origin: 'agent', removed: false, whenToUse: '', howTo: 'Double-click to add a note.', serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Sticky Board', icon: 'note', whenToUse: '' }, itemKinds: [], recordKinds: [] }],
      approvals: [{ ...JSON.parse(add.result as string), requestId: 'req-1', state: 'approved' }] })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('T-U-149 the open that made the extension ready adds no card, and the install card reads Ready', async () => {
    await thread(add, open('first-open', { madeReady: true }))
    expect(host.querySelector('[data-install-card]')?.getAttribute('data-install-card-state')).toBe('ready')
    expect(host.querySelector('[data-install-card-title]')?.textContent).toBe(translate('extensions:card.readyTitle', { name: 'Sticky Board' }))
    expect(host.querySelector('[data-row="first-open"]')?.innerHTML).toBe('')
    expect(host.querySelector('[data-item-card]')).toBeNull()
  })

  it('T-U-149 a later extension_open adds an item link card', async () => {
    await thread(add, open('first-open', { madeReady: true }), open('later-open'))
    expect(host.querySelectorAll('[data-install-card]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-item-card]')).toHaveLength(1)
    expect(host.querySelector('[data-row="later-open"] [data-item-card]')).toBeNull()
    expect(host.querySelector('[data-item-card-label]')?.textContent).toBe('Vendor renewal')
  })

  it('T-U-149 madeReady must be exactly true to drop the card, and a failed open is a tool row', async () => {
    await thread(open('truthy', { madeReady: 'yes' }), { ...open('failed'), status: 'error', error: 'no-such-item' })
    expect(host.querySelector('[data-made-card="extension"]')).toBeTruthy()
    expect(host.querySelector('[data-row="failed"] [data-item-card]')).toBeNull()
    expect(host.querySelector('[data-row="failed"]')?.innerHTML).not.toBe('')
  })
})

// Video Support Test Plan §4.6.7 (REQ-028 AC2–6, Build Spec C-14).
describe('images under a sent message (Video Support)', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => { act(() => root.unmount()); host.remove() })
  const PNG = 'iVBORw0KGgo='
  const send = (images: UserMessage['images']) => act(() => root.render(
    <ActivityNavigationProvider workspaceId="ws" rootPath="/repo">
      <MessageRow msg={{ type: 'user', id: 'u-1', text: 'Look at this', createdAt: 1, images }} />
    </ActivityNavigationProvider>,
  ))

  it('T-I-026 images show under the bubble in order; one with a file is a button with its time, one without is a plain picture', () => {
    send([
      { data: PNG, mimeType: 'image/png', fileName: 'shot.png' },
      { data: PNG, mimeType: 'image/png', path: '/repo/rec/colors 0-00-02.png' },
    ])
    const strip = host.querySelector('[data-sent-images]') as HTMLElement
    expect(strip.className).toContain('justify-end')
    const thumbs = [...strip.querySelectorAll<HTMLElement>('[data-frame-thumbnail]')]
    expect(thumbs.map(t => t.tagName)).toStrictEqual(['SPAN', 'BUTTON'])
    expect(thumbs[0].style.width).toBe('134px')
    expect(thumbs[0].querySelector('[data-frame-time]')).toBeNull()
    expect(thumbs[1].querySelector('[data-frame-time]')!.textContent).toBe('0:02')
    expect(thumbs[1].getAttribute('aria-label')).toBe('Sent image')
  })

  it('T-I-026 data that is missing or won\'t decode is left out; no images renders nothing', () => {
    send([{ data: '', mimeType: 'image/png' }, { data: PNG, mimeType: 'image/png' }])
    expect(host.querySelectorAll('[data-frame-thumbnail]')).toHaveLength(1)
    act(() => { host.querySelector('img')!.dispatchEvent(new Event('error')) })
    expect(host.querySelectorAll('[data-frame-thumbnail]')).toHaveLength(0)
    send(undefined)
    expect(host.querySelector('[data-sent-images]')).toBeNull()
  })

  it('T-I-026 a frame\'s time comes from its file name, numbered copies too', () => {
    expect(frameTimeFromName('/repo/rec/Client review call 0-14-32.png')).toBe('14:32')
    expect(frameTimeFromName('/repo/rec/colors 0-00-02 2.png')).toBe('0:02')
    expect(frameTimeFromName('/repo/shot.png')).toBeUndefined()
    expect(frameTimeFromName('/repo/rec/long 1-02-03.png')).toBe('1:02:03')
  })
})
