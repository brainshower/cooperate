// @vitest-environment jsdom
// Artifacts REQ-016: the link card `artifact_open` and `artifact_show` leave in
// the agent's message.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ openArtifact: vi.fn(async () => 'viewer') }))
vi.mock('../../renderer/artifacts/openArtifact', () => ({ openArtifact: h.openArtifact }))

import type { ArtifactSummary } from '../../shared/artifacts'
import { resetArtifactLists } from '../../renderer/artifacts/artifactList'
import type { CodingMessage, ToolMessage } from './codingStore'
import { ArtifactLinkCard, artifactCardRef, repeatedArtifactCards } from './ArtifactLinkCard'
import { MessageRow } from './ChatMessageRow'
import { ChatThread } from './ChatThread'
import { ActivityNavigationProvider } from './activityNavigation'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ID = 'art_1a2b3c'
let artifacts: ArtifactSummary[]
let changed: ((payload: { workspaceId: string; id: string; removed?: boolean }) => void) | null
const summary = (overrides: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id: ID, label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', file: '.cooperate/artifacts/vendor-comparison/artifact.jsx', kind: 'jsx',
  creatorChat: 'actor', createdAt: '2026-11-10T10:00:00Z', updatedAt: '2026-11-11T10:00:00Z', ready: true, open: false, kept: false, ...overrides })
const tool = (id: string, name: string, args: unknown, patch: Partial<ToolMessage> = {}): ToolMessage =>
  ({ type: 'tool', id, toolCallId: id, name, args, status: 'success', result: JSON.stringify({ ok: true, id: ID, opened: true }), ...patch })
const opened = (id = 'open-1', patch: Partial<ToolMessage> = {}) => tool(id, 'artifact_open', { artifact: ID }, patch)
const shown = (id = 'show-1', patch: Partial<ToolMessage> = {}) => tool(id, 'artifact_show', { artifact: ID }, { result: JSON.stringify({ ok: true, id: ID, readyAt: '2026-11-11T10:00:00Z' }), ...patch })
const user = (id: string): CodingMessage => ({ type: 'user', id, text: 'Change it' })
const said = (id: string): CodingMessage => ({ type: 'assistant', id, text: 'Here it is.', streaming: false })

let host: HTMLDivElement
let root: Root
const render = (node: React.ReactNode) => act(async () => {
  root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/work" sourcePanelId="chat-panel">{node}</ActivityNavigationProvider>)
})
const card = () => host.querySelector<HTMLButtonElement>('[data-artifact-card]')
const cards = () => [...host.querySelectorAll<HTMLButtonElement>('[data-artifact-card]')]
const announce = (removed = false) => act(async () => { changed!({ workspaceId: 'ws', id: ID, ...(removed ? { removed } : {}) }) })

beforeEach(() => {
  artifacts = [summary()]; changed = null
  resetArtifactLists()
  h.openArtifact.mockClear()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    artifactList: vi.fn(async () => artifacts),
    onArtifactChanged: vi.fn((callback: NonNullable<typeof changed>) => { changed = callback; return () => { changed = null } }),
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

describe('the card', () => {
  it('T-U-040: shows the artifact glyph, its label and Open, as one button, with no thumbnail', async () => {
    await render(<ArtifactLinkCard msg={opened()} />)
    expect(card()!.tagName).toBe('BUTTON')
    expect(card()!.dataset.artifactCard).toBe(ID)
    expect(card()!.dataset.artifactCardState).toBe('ready')
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('Vendor comparison')
    expect(card()!.getAttribute('aria-label')).toBe('Open Vendor comparison')
    expect(card()!.querySelector('[data-made-open]')).not.toBeNull()
    expect(card()!.querySelector('[data-artifact-card-spinner]')).toBeNull()
    expect(card()!.querySelector('img')).toBeNull()
    expect(card()!.querySelector('[data-artifact-card-tile] svg')!.getAttribute('class')).toContain('text-[var(--panel-artifact)]')
    expect(card()!.className).toContain('max-w-[440px]')
    expect(card()!.className).toContain('focus-visible:outline-[var(--border-focus)]')
    expect(card()!.className).toContain('hover:brightness')
  })

  it('T-U-040: artifact_show leaves the same card', async () => {
    await render(<ArtifactLinkCard msg={shown()} />)
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('Vendor comparison')
  })

  it('T-U-040: a click opens (or focuses) the artifact beside this chat', async () => {
    await render(<ArtifactLinkCard msg={opened()} />)
    await act(async () => { card()!.click() })
    expect(h.openArtifact).toHaveBeenCalledWith('ws', ID, 'chat-panel')
  })

  it('T-U-040: Enter and Space open it like a click: it is a native button in the tab order', async () => {
    await render(<ArtifactLinkCard msg={opened()} />)
    expect(card()!.getAttribute('type')).toBe('button')
    expect(card()!.tabIndex).toBe(0)
    expect(card()!.disabled).toBe(false)
    card()!.focus()
    expect(document.activeElement).toBe(card())
    // A button turns Enter and Space into a click; the click is what opens.
    await act(async () => { card()!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })) })
    expect(h.openArtifact).toHaveBeenCalledTimes(1)
  })

  it('T-U-040: the card follows a rename', async () => {
    await render(<ArtifactLinkCard msg={opened()} />)
    artifacts = [summary({ label: 'Vendors, compared' })]
    await announce()
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('Vendors, compared')
    expect(card()!.getAttribute('aria-label')).toBe('Open Vendors, compared')
  })

  it('T-U-040: the agent may name the artifact by its folder; the card still finds it, from history too', async () => {
    await render(<ArtifactLinkCard msg={tool('open-1', 'artifact_open', { artifact: 'vendor-comparison' })} />)
    expect(card()!.dataset.artifactCard).toBe(ID)
    await act(async () => { card()!.click() })
    expect(h.openArtifact).toHaveBeenCalledWith('ws', ID, 'chat-panel')
  })
})

describe('no ready version', () => {
  it('T-U-040: a spinner named "Writing" takes the icon’s place, and the card is disabled (the writing state)', async () => {
    artifacts = [summary({ ready: false })]
    await render(<ArtifactLinkCard msg={shown()} />)
    expect(card()!.dataset.artifactCardState).toBe('writing')
    const spinner = card()!.querySelector('[data-artifact-card-spinner]')!
    expect([spinner.getAttribute('role'), spinner.getAttribute('aria-label')]).toStrictEqual(['img', 'Writing'])
    expect(spinner.getAttribute('class')).toContain('motion-safe:animate-spin')
    expect(spinner.getAttribute('class')).not.toMatch(/(^|\s)animate-spin/)
    expect(card()!.querySelector('[data-made-open]')?.textContent).toBe('Open')
    await act(async () => { card()!.click() })
    expect(card()!.disabled).toBe(true)
    expect(h.openArtifact).not.toHaveBeenCalled()
  })

  it('T-U-040: a call still running shows the spinner, and enables Open once it has marked the file ready', async () => {
    await render(<ArtifactLinkCard msg={opened('open-1', { status: 'running', result: undefined })} />)
    expect(card()!.dataset.artifactCardState).toBe('writing')
    await render(<ArtifactLinkCard msg={opened('open-1')} />)
    expect(card()!.dataset.artifactCardState).toBe('ready')
  })

  it('T-U-040: the spinner gives way to the glyph and enables Open when a ready version arrives', async () => {
    artifacts = [summary({ ready: false })]
    await render(<ArtifactLinkCard msg={shown()} />)
    artifacts = [summary({ ready: true })]
    await announce()
    expect(card()!.querySelector('[data-made-open]')).not.toBeNull()
  })
})

describe('not found', () => {
  it('T-U-040: a deleted artifact shows "<label>" muted, with no Open; the card cannot open', async () => {
    await render(<ArtifactLinkCard msg={opened()} />)
    artifacts = []
    await announce(true)
    expect(card()!.dataset.artifactCardState).toBe('not-found')
    const label = card()!.querySelector('[data-artifact-card-label]')!
    expect(label.textContent).toBe('Vendor comparison')
    expect(label.className).toContain('text-[var(--text-muted)]')
    expect(card()!.textContent).toContain('Deleted')
    expect(card()!.querySelector('[data-artifact-card-tile] svg')!.getAttribute('class')).toContain('text-[var(--text-muted)]')
    expect(card()!.querySelector('[data-made-open]')).toBeNull()
    expect(card()!.querySelector('[data-artifact-card-spinner]')).toBeNull()
    await act(async () => { card()!.click() })
    expect(card()!.disabled).toBe(true)
    expect(h.openArtifact).not.toHaveBeenCalled()
  })

  it('T-U-040: an artifact whose folder is gone shows not found too', async () => {
    artifacts = [summary({ missing: true })]
    await render(<ArtifactLinkCard msg={opened()} />)
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('Vendor comparison')
  })

  it('T-U-040: one deleted before this session is still a card, named by what the call said', async () => {
    artifacts = []
    await render(<ArtifactLinkCard msg={opened()} />)
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('Artifact')
    await render(<ArtifactLinkCard msg={tool('open-2', 'artifact_open', { artifact: 'vendor-comparison' })} />)
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('vendor-comparison')
  })

  it('T-U-040: one deleted before this session keeps the label its result carried', async () => {
    artifacts = []
    await render(<ArtifactLinkCard msg={opened('open-1', { result: JSON.stringify({ ok: true, id: ID, label: 'Vendor comparison', opened: true }) })} />)
    expect(card()!.dataset.artifactCardState).toBe('not-found')
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('Vendor comparison')
    await render(<ArtifactLinkCard msg={shown('show-1', { result: JSON.stringify({ ok: true, id: ID, label: 'Vendor comparison', readyAt: '2026-11-11T10:00:00Z' }) })} />)
    expect(card()!.querySelector('[data-artifact-card-label]')!.textContent).toBe('Vendor comparison')
  })

  it('T-U-040: before the list has arrived a card never claims "not found"', async () => {
    ;(window.electronAPI as unknown as { artifactList: unknown }).artifactList = vi.fn(() => new Promise(() => {}))
    await render(<ArtifactLinkCard msg={opened()} />)
    expect(card()!.dataset.artifactCardState).toBe('ready')
    expect(card()!.textContent).not.toContain('not found')
  })
})

describe('no card', () => {
  it.each([
    ['a refused call', opened('x', { status: 'error', error: '{"ok":false,"code":"not-found"}', result: undefined })],
    ['a denied call', opened('x', { status: 'denied', result: undefined })],
    ['a result that is not JSON', tool('x', 'artifact_open', { artifact: 'vendor-comparison' }, { result: 'opened it' })],
    ['a result with no id', tool('x', 'artifact_show', { artifact: 'vendor-comparison' }, { result: JSON.stringify({ ok: true }) })],
    ['a result whose id is not an artifact id', tool('x', 'artifact_open', { artifact: 'x' }, { result: JSON.stringify({ id: '../../etc' }) })],
    ['a call with no arguments', tool('x', 'artifact_open', {}, { result: undefined, status: 'running' })],
  ])('T-U-040: %s falls back to the generic tool card', async (_name, msg) => {
    await render(<MessageRow msg={msg} />)
    expect(card()).toBeNull()
    expect(host.textContent).toMatch(/artifact/i)
    expect(h.openArtifact).not.toHaveBeenCalled()
  })

  it.each(['artifact_create', 'artifact_screenshot', 'artifact_list', 'artifact_changes', 'artifact_rename'])('T-U-040: %s is an activity row, never a card', async name => {
    await render(<MessageRow msg={tool('x', name, { artifact: ID, label: 'Vendor comparison' }, { result: JSON.stringify({ ok: true, id: ID, label: 'Vendor comparison' }) })} />)
    expect(card()).toBeNull()
    expect(host.querySelector('.activity-row, [data-activity-row], .activity-text')).not.toBeNull()
  })

  it('T-U-040: the ref is the id the result gives, else the id or folder the agent passed', () => {
    expect(artifactCardRef(opened())).toStrictEqual({ id: ID, given: ID })
    expect(artifactCardRef(tool('x', 'artifact_open', { artifact: 'vendor-comparison' }))).toStrictEqual({ id: ID, given: 'vendor-comparison' })
    expect(artifactCardRef(tool('x', 'artifact_open', { artifact: 'vendor-comparison' }, { result: undefined, status: 'running' }))).toStrictEqual({ given: 'vendor-comparison' })
    expect(artifactCardRef(tool('x', 'artifact_open', null, { result: '[1,2]' }))).toStrictEqual({ given: '' })
  })
})

describe('one card per artifact per turn', () => {
  const OTHER = 'art_9f8e7d'
  const other = (id: string) => tool(id, 'artifact_open', { artifact: OTHER }, { result: JSON.stringify({ ok: true, id: OTHER, opened: true }) })

  it('T-U-040: several opens and shows of one artifact in a turn leave one card', () => {
    expect([...repeatedArtifactCards([user('u1'), opened('a'), shown('b'), opened('c'), said('s1')])]).toStrictEqual(['b', 'c'])
  })

  it('T-U-040: the folder the agent typed and the id it got back name the same artifact', () => {
    expect([...repeatedArtifactCards([user('u1'), tool('a', 'artifact_open', { artifact: 'vendor-comparison' }), shown('b')])]).toStrictEqual(['b'])
    expect([...repeatedArtifactCards([user('u1'), tool('a', 'artifact_open', { artifact: 'vendor-comparison' }, { status: 'running', result: undefined }),
      tool('b', 'artifact_show', { artifact: 'vendor-comparison' })])]).toStrictEqual(['b'])
  })

  it('T-U-040: several artifacts in one turn get one card each', () => {
    expect([...repeatedArtifactCards([user('u1'), opened('a'), other('b'), shown('c'), other('d')])]).toStrictEqual(['c', 'd'])
  })

  it('T-U-040: every later turn that opens or changes the artifact keeps its own full card', () => {
    expect(repeatedArtifactCards([user('u1'), opened('a'), said('s1'), user('u2'), shown('b'), said('s2'), user('u3'), opened('c')]).size).toBe(0)
  })

  it('T-U-040: a refused call is no card, so it hides nothing and is not hidden', () => {
    const refused = opened('a', { status: 'error', result: undefined })
    expect(repeatedArtifactCards([user('u1'), refused, opened('b'), opened('c', { status: 'error', result: undefined })]).size).toBe(0)
  })

  it('T-U-040: in the thread, three turns show three full cards, each on its own outside the work run, all opening the same artifact', async () => {
    const bash = (id: string): ToolMessage => ({ type: 'tool', id, toolCallId: id, name: 'bash', args: { command: 'ls' }, status: 'success', result: 'ok' })
    const messages: CodingMessage[] = [
      user('u1'), bash('b1'), tool('c1', 'artifact_create', { label: 'Vendor comparison' }, { result: JSON.stringify({ ok: true, id: ID, label: 'Vendor comparison' }) }), opened('o1'), shown('s1'), said('a1'),
      user('u2'), bash('b2'), bash('b3'), shown('s2'), said('a2'),
      user('u3'), opened('o3'), opened('o4'), said('a3'),
    ]
    await render(<ChatThread messages={messages} running={false} scrollKey="cards" workspaceId="ws" rootPath="/work" sourcePanelId="chat-panel" />)
    expect(cards()).toHaveLength(3)
    for (const item of cards()) {
      expect(item.dataset.artifactCard).toBe(ID)
      expect(item.querySelector('[data-artifact-card-label]')!.textContent).toBe('Vendor comparison')
      expect(item.closest('[data-work-run], .work-run')).toBeNull()
    }
    await act(async () => { cards()[0].click() })
    await act(async () => { cards()[2].click() })
    expect(h.openArtifact.mock.calls).toStrictEqual([['ws', ID, 'chat-panel'], ['ws', ID, 'chat-panel']])
  })
})

describe('outside a chat thread', () => {
  it('T-U-040: with no workspace to ask, the card shows what the call said and opens nothing', async () => {
    await act(async () => { root.render(<ArtifactLinkCard msg={opened()} />) })
    expect(card()!.dataset.artifactCardState).toBe('ready')
    await act(async () => { card()!.click() })
    expect(h.openArtifact).not.toHaveBeenCalled()
  })
})
