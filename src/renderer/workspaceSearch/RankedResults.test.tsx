// T-U-035 (REQ-020 AC1) — the ranked results' user-chosen highlight flag.
// Test Plan: context-service §4.1.20
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSearchHit } from '../../shared/workspaceSearch'
import { RankedResults } from './RankedResults'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const hits = (suffix: string): WorkspaceSearchHit[] => [
  { path: `/ws/a${suffix}.md`, section: 'document', sectionLabel: 'Document', snippet: 'alpha', score: 0.9 },
  { path: `/ws/b${suffix}.md`, section: 'document', sectionLabel: 'Document', snippet: 'beta', score: 0.5 },
]

function render(list: WorkspaceSearchHit[], onHighlightChange: (hit: WorkspaceSearchHit | null, userChosen: boolean) => void, searchKey?: number): void {
  act(() => {
    root.render(
      <RankedResults
        hits={list} mode="ranked" query="q" state="results" maxDocuments={20}
        canLoadMore={false} hasMoreCursor={false} loadingMore={false}
        onLoadMore={() => {}} onOpenHit={() => {}} onHighlightChange={onHighlightChange}
        onHitContextMenu={() => {}} searchKey={searchKey}
      />,
    )
  })
}

describe('RankedResults userChosen', () => {
  it('T-U-035 false with the default highlight, true after a click or an arrow key, false again after a new search', () => {
    const changes: Array<[string | null, boolean]> = []
    const onChange = vi.fn((hit: WorkspaceSearchHit | null, userChosen: boolean) => { changes.push([hit?.path ?? null, userChosen]) })
    render(hits(''), onChange)
    expect(changes.at(-1)).toStrictEqual(['/ws/a.md', false])

    const rows = host.querySelectorAll<HTMLElement>('[data-selected]')
    expect(rows.length).toBeGreaterThan(1)
    act(() => { rows[1].click() })
    expect(changes.at(-1)).toStrictEqual(['/ws/b.md', true])

    render(hits('2'), onChange)
    expect(changes.at(-1)![1]).toBe(false)

    const list = host.querySelector<HTMLElement>('[data-testid="search-results"]')!
    act(() => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(changes.at(-1)).toStrictEqual(['/ws/b2.md', true])
  })

  it('T-U-035 focus and the context menu only highlight; Load more and a re-render keep a choice; a new search key resets it', () => {
    const changes: Array<[string | null, boolean]> = []
    const onChange = vi.fn((hit: WorkspaceSearchHit | null, userChosen: boolean) => { changes.push([hit?.path ?? null, userChosen]) })
    const first = hits('')
    render(first, onChange, 1)
    expect(changes.at(-1)).toStrictEqual(['/ws/a.md', false])

    // A Tab into the list (focus) moves the highlight but is not a choice.
    const rows = host.querySelectorAll<HTMLElement>('[data-selected]')
    act(() => { rows[1].focus() })
    expect(changes.at(-1)).toStrictEqual(['/ws/b.md', false])
    // Right-click highlights the row for the menu; still not a choice.
    act(() => { rows[0].closest('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(changes.at(-1)).toStrictEqual(['/ws/a.md', false])

    // A click is a choice …
    act(() => { rows[1].click() })
    expect(changes.at(-1)).toStrictEqual(['/ws/b.md', true])
    // … that a parent re-render with the same hits keeps …
    render(first, onChange, 1)
    expect(changes.at(-1)![1]).toBe(true)
    // … and Load more (more hits appended, same search) keeps too.
    render([...first, { path: '/ws/c.md', section: 'document', sectionLabel: 'Document', snippet: 'gamma', score: 0.1 }], onChange, 1)
    expect(changes.at(-1)).toStrictEqual(['/ws/b.md', true])
    // A new search resets it.
    render(hits('3'), onChange, 2)
    expect(changes.at(-1)![1]).toBe(false)
  })

  it('T-U-035 Load more that merges a new section into an EARLIER document keeps the choice on the clicked hit, and the highlight follows it', () => {
    const changes: Array<[string | null, boolean]> = []
    const onChange = vi.fn((hit: WorkspaceSearchHit | null, userChosen: boolean) => { changes.push([hit ? `${hit.path}#${hit.section}` : null, userChosen]) })
    const section = (file: string, name: string, score: number): WorkspaceSearchHit => ({ path: `/ws/${file}.md`, section: name, sectionLabel: name, snippet: `${name} text`, score })
    const page1 = [section('a', 'a1', 0.9), section('b', 'b1', 0.5), section('c', 'c1', 0.3)]
    render(page1, onChange, 1)
    expect(changes.at(-1)).toStrictEqual(['/ws/a.md#a1', false])

    // The user clicks b.md.
    const rows = host.querySelectorAll<HTMLElement>('[data-selected]')
    act(() => { rows[1].click() })
    expect(changes.at(-1)).toStrictEqual(['/ws/b.md#b1', true])

    // Load more (same search key) adds a second section to a.md, which groups
    // under a.md ahead of b.md: row 1 is now a2, b1 is row 2.
    render([...page1, section('a', 'a2', 0.2)], onChange, 1)
    expect(changes.at(-1)).toStrictEqual(['/ws/b.md#b1', true])
    const highlightedRows = [...host.querySelectorAll<HTMLElement>('[data-selected="true"]')]
    expect(highlightedRows).toHaveLength(1)
    expect(highlightedRows[0].textContent).toContain('b.md')
    expect(highlightedRows[0].textContent).not.toContain('a2')

    // ArrowDown moves from the followed row (b1, index 2) to c1, a choice.
    const list = host.querySelector<HTMLElement>('[data-testid="search-results"]')!
    act(() => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(changes.at(-1)).toStrictEqual(['/ws/c.md#c1', true])

    // The chosen hit disappearing from the result set (same key) ends the
    // choice: the highlight stays a highlight, not a choice.
    render([section('a', 'a1', 0.9), section('b', 'b1', 0.5)], onChange, 1)
    expect(changes.at(-1)![1]).toBe(false)
  })
})

// Board and Map Search (1-search) — rows for boards, cards, maps and map items.
const container = { kind: 'board' as const, id: 'brd_aaaaaa', name: 'Q4 Planning' }
const card = { kind: 'card' as const, container, id: 'crd_000001', title: 'Call the vendor', location: 'To-do', archived: false, folder: '.cooperate/boards/q4' }
const cardHit = (part: 'title' | 'description' | 'comment', extra: Partial<WorkspaceSearchHit> = {}, index = 0): WorkspaceSearchHit => ({
  path: '/ws/.cooperate/boards/q4/c.card.md', section: part === 'comment' ? `comment-${index}` : part, sectionLabel: part, snippet: `the vendor ${part}`, score: 0.8,
  item: { ...card, part, ...(part === 'comment' ? { comment: { index, authorId: 'cate-agent:pi', author: 'Pi', at: '2026-11-02T17:00:00.000Z' } } : {}) }, ...extra,
})
function renderItems(list: WorkspaceSearchHit[]): void {
  act(() => {
    root.render(
      <RankedResults hits={list} mode="ranked" query="vendor" state="results" maxDocuments={20} canLoadMore={false} hasMoreCursor={false} loadingMore={false} onLoadMore={() => {}} onOpenHit={() => {}} />,
    )
  })
}
const row = (index = 0) => host.querySelectorAll<HTMLElement>('[data-testid="search-document"]')[index]

describe('RankedResults board and map rows', () => {
  it('T-U-015 a card row shows the board icon in board colour, title, board › column, part chip, score and highlighted snippet; a map item uses the map icon', () => {
    renderItems([cardHit('title'), { path: '/ws/.cooperate/maps/m/a.node.md', section: 'title', sectionLabel: 'title', snippet: 'Acme', score: 0.5, item: { kind: 'mapItem', container: { kind: 'map', id: 'map_bbbbbb', name: 'Vendor map' }, id: 'nod_000001', title: 'Acme', location: 'Contracts', archived: false, folder: '.cooperate/maps/m', part: 'title' } }])
    const first = row(0)
    expect(first.getAttribute('data-item-kind')).toBe('card')
    expect(first.querySelector('[data-item-icon]')?.getAttribute('data-item-icon')).toBe('board')
    expect((first.querySelector('[data-item-icon]') as SVGElement).style.color).toBe('var(--panel-kanban)')
    expect(first.querySelector('.ws-filename')?.textContent).toBe('Call the vendor')
    expect(first.querySelector('.ws-location')?.textContent).toBe('Q4 Planning › To-do')
    expect(first.querySelector('.ws-directory')).toBeNull()
    expect(first.querySelector('.ws-chip')?.textContent?.trim()).toBe('Title')
    expect(first.querySelector('[data-testid="score-value"]')?.textContent).toBe('0.80')
    expect(first.querySelector('.ws-snippet mark')?.textContent).toBe('vendor')
    expect(row(1).querySelector('[data-item-icon]')?.getAttribute('data-item-icon')).toBe('map')
    expect((row(1).querySelector('[data-item-icon]') as SVGElement).style.color).toBe('var(--panel-map)')
    expect(row(1).querySelector('.ws-location')?.textContent).toBe('Vendor map › Contracts')
  })

  it('T-U-016 a comment chip names the author and short date; a board row shows its card count', () => {
    renderItems([cardHit('comment', {}, 2), { path: '/ws/.cooperate/boards/q4/board.yaml', section: 'description', sectionLabel: 'description', snippet: 'vendor renewals', score: 0.4, item: { kind: 'board', container, title: 'Q4 Planning', count: 14, archived: false, folder: '.cooperate/boards/q4', part: 'description' } }])
    const date = new Date('2026-11-02T17:00:00.000Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    expect(row(0).querySelector('.ws-chip')?.textContent?.trim()).toBe(`Comment · Pi · ${date}`)
    expect(row(1).querySelector('.ws-location')?.textContent).toBe('14 cards')
    expect(row(1).querySelector('.ws-chip')?.textContent?.trim()).toBe('Description')
  })

  it('T-U-017 an item with several matching parts shows the match count, two further parts, and +N more', () => {
    renderItems([cardHit('title'), cardHit('description'), cardHit('comment', {}, 0), cardHit('comment', {}, 1)])
    expect(row(0).querySelector('.ws-chip')?.textContent?.trim()).toBe('4 matches')
    const subs = [...row(0).querySelectorAll('[data-testid="search-section-hit"] .ws-chip')].map(chip => chip.textContent?.trim())
    expect(subs[0]).toBe('Description')
    expect(subs[1]).toMatch(/^Comment · Pi · /)
    expect(subs).toHaveLength(2)
    const more = row(0).querySelector<HTMLButtonElement>('.ws-more-sections')!
    expect(more.textContent).toBe('+1 more')
    act(() => more.click())
    expect(row(0).querySelectorAll('[data-testid="search-section-hit"]')).toHaveLength(3)
  })

  it('T-U-018 an archived item is marked and dimmed; a file row is unchanged', () => {
    renderItems([cardHit('title', { item: { ...card, archived: true, part: 'title' } }), { path: '/ws/notes/a.md', section: 'document', sectionLabel: 'Document', snippet: 'vendor', score: 0.3, line: 1 }])
    expect(row(0).getAttribute('data-archived')).toBe('true')
    expect([...row(0).querySelectorAll('.ws-chip')].map(chip => chip.textContent?.trim())).toStrictEqual(['Archived', 'Title'])
    expect(row(1).hasAttribute('data-item-kind')).toBe(false)
    expect(row(1).querySelector('.ws-filename')?.textContent).toBe('a.md')
    expect(row(1).querySelector('.ws-directory')?.textContent).toBe('/ws/notes/')
    expect(row(1).querySelector('.ws-chip')?.textContent?.trim()).toBe('Document')
  })

  it('T-U-019 in the pinned panel a board or map row puts its location on its own line', async () => {
    const css = (await import('node:fs')).readFileSync('src/renderer/workspaceSearch/workspaceSearch.css', 'utf8')
    expect(css).toMatch(/\[data-host="panel"\] \.ws-row\[data-item-kind\] \.ws-location \{[^}]*order:10;[^}]*flex-basis:100%/)
    expect(css).toMatch(/\[data-host="panel"\] \.ws-row\[data-item-kind\] \.ws-headline \{[^}]*flex-wrap:wrap/)
  })
})

const chatHit = (part: 'user' | 'reply' | 'webResult' | 'title', extra: Partial<WorkspaceSearchHit['chat']> = {}, snippet = 'the vendor renewal'): WorkspaceSearchHit => ({
  path: '/ws/.cooperate/chats/chat-1', section: part === 'title' ? 'title' : `p00000${part === 'user' ? 1 : part === 'reply' ? 2 : 3}`, sectionLabel: part, snippet, score: 0.8,
  chat: { id: 'chat-1', title: 'Vendor renewal options', part, at: '2026-10-31T10:00:00.000Z', lastAt: '2026-11-02T09:00:00.000Z', author: part === 'reply' ? 'Pi' : undefined, ...extra },
})
const short = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

describe('RankedResults chat rows', () => {
  it('T-U-019 a chat row shows the chat icon in the agent colour, title, last date, who said it and when, and the highlighted snippet', () => {
    renderItems([chatHit('user'), chatHit('reply'), chatHit('webResult', {}, 'Acme vendor pricing https://acme.com/pricing')])
    const first = row(0)
    expect(first.getAttribute('data-item-kind')).toBe('chat')
    expect(first.querySelector('[data-item-icon]')?.getAttribute('data-item-icon')).toBe('chat')
    expect((first.querySelector('[data-item-icon]') as SVGElement).style.color).toBe('rgb(var(--agent-rgb))')
    expect(first.querySelector('.ws-filename')?.textContent).toBe('Vendor renewal options')
    expect(first.querySelector('.ws-location')?.textContent).toBe(short('2026-11-02T09:00:00.000Z'))
    expect(first.querySelector('.ws-chip')?.textContent?.trim()).toBe('3 matches')
    expect(first.querySelector('.ws-snippet mark')?.textContent).toBe('vendor')
    const subs = [...first.querySelectorAll('[data-testid="search-section-hit"] .ws-chip')].map(chip => chip.textContent?.trim())
    expect(subs).toStrictEqual([`Pi · ${short('2026-10-31T10:00:00.000Z')}`, `Web result · ${short('2026-10-31T10:00:00.000Z')}`])
    expect(first.querySelector('[data-chat-private]')).toBeNull()
  })

  it('T-U-019 one matching message shows its chip; a private chat shows the lock; a title match shows the first message', () => {
    renderItems([chatHit('user', { private: true }), { ...chatHit('title', { firstMessage: 'Which vendor quote holds longest?' }, 'Vendor renewal options'), path: '/ws/.cooperate/chats/chat-2' }])
    expect(row(0).querySelector('.ws-chip')?.textContent?.trim()).toBe(`You · ${short('2026-10-31T10:00:00.000Z')}`)
    expect(row(0).querySelector('[data-chat-private]')).not.toBeNull()
    expect(row(1).querySelector('.ws-chip')?.textContent?.trim()).toBe('Title')
    expect(row(1).querySelector('.ws-snippet')?.textContent).toBe('Which vendor quote holds longest?')
  })

  it('T-U-020 a worker row names its parent and the worker; a web result shows its address muted; file rows are unchanged', () => {
    renderItems([
      { ...chatHit('reply', { author: 'Research agent', parent: { id: 'p', title: 'Plan the launch' } }), path: '/ws/.cooperate/chats/w' },
      { ...chatHit('webResult', {}, 'Acme vendor pricing https://acme.com/pricing'), path: '/ws/.cooperate/chats/web' },
      { path: '/ws/notes/a.md', section: 'document', sectionLabel: 'Document', snippet: 'vendor', score: 0.3, line: 1 },
    ])
    expect(row(0).querySelector('.ws-location')?.textContent).toBe(`Plan the launch › ${short('2026-11-02T09:00:00.000Z')}`)
    expect(row(0).querySelector('.ws-chip')?.textContent?.trim()).toBe(`Research agent · ${short('2026-10-31T10:00:00.000Z')}`)
    expect(row(1).querySelector('[data-web-url]')?.textContent).toBe('https://acme.com/pricing')
    expect(row(1).querySelector('.ws-snippet')?.textContent).toBe('Acme vendor pricinghttps://acme.com/pricing')
    expect(row(2).hasAttribute('data-item-kind')).toBe(false)
    expect(row(2).querySelector('.ws-filename')?.textContent).toBe('a.md')
  })
})
