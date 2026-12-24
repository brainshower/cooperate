// T-U-035 (REQ-020 AC1) — the text tree's user-chosen highlight flag.
// Test Plan: context-service §4.1.20
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SearchFileResult } from '../../shared/types'
import { SearchResultsTree } from './SearchResultsTree'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// The tree measures its viewport with a ResizeObserver, which jsdom lacks.
class FakeResizeObserver { observe(): void {} unobserve(): void {} disconnect(): void {} }
;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const files = (suffix: string): SearchFileResult[] => [{
  path: `/ws/notes${suffix}.txt`, relativePath: `notes${suffix}.txt`, matchCount: 2,
  lines: [{ line: 3, text: 'first needle', ranges: [{ start: 6, end: 12 }] }, { line: 9, text: 'second needle', ranges: [{ start: 7, end: 13 }] }],
}] as SearchFileResult[]

type Row = { file: SearchFileResult; lineIdx: number | null } | null

function render(list: SearchFileResult[], onHighlightChange: (row: Row, userChosen: boolean) => void, searchKey?: number): void {
  act(() => {
    root.render(<SearchResultsTree files={list} isolated isLineActionable={() => true} onOpenLine={() => {}} onLineContextMenu={() => {}} onHighlightChange={onHighlightChange} searchKey={searchKey} />)
  })
}

describe('SearchResultsTree userChosen', () => {
  it('T-U-035 false on the default highlight, true after a click or an arrow key, false again after a new result set', () => {
    const changes: Array<[string | null, number | null, boolean]> = []
    const onChange = vi.fn((row: Row, userChosen: boolean) => { changes.push([row?.file.path ?? null, row?.lineIdx ?? null, userChosen]) })
    render(files(''), onChange)
    expect(changes.at(-1)).toStrictEqual(['/ws/notes.txt', 0, false])

    const tree = host.querySelector<HTMLElement>('[data-testid="search-results"]')!
    act(() => { tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(changes.at(-1)).toStrictEqual(['/ws/notes.txt', 1, true])

    render(files('2'), onChange)
    expect(changes.at(-1)![2]).toBe(false)

    const rows = host.querySelectorAll<HTMLElement>('[data-selected]')
    const lineRow = [...rows].find((row) => row.getAttribute('data-testid') !== 'search-file')
    expect(lineRow).toBeTruthy()
    act(() => { lineRow!.click() })
    expect(changes.at(-1)![2]).toBe(true)
  })

  it('T-U-035 a clicked line survives a parent re-render with a NEW files array under the same search key; the context menu is not a choice; a new key resets', () => {
    const changes: Array<[string | null, number | null, boolean]> = []
    const onChange = vi.fn((row: Row, userChosen: boolean) => { changes.push([row?.file.path ?? null, row?.lineIdx ?? null, userChosen]) })
    render(files(''), onChange, 1)
    expect(changes.at(-1)).toStrictEqual(['/ws/notes.txt', 0, false])

    const lineRows = [...host.querySelectorAll<HTMLElement>('[data-testid="search-line"]')]
    act(() => { lineRows[1].click() })
    expect(changes.at(-1)).toStrictEqual(['/ws/notes.txt', 1, true])

    // The host re-renders (typing in the query box, opening Options…) and, as
    // SearchSurface once did, hands over a freshly built array. Same
    // search key → still the user's choice.
    render(files(''), onChange, 1)
    expect(changes.at(-1)).toStrictEqual(['/ws/notes.txt', 1, true])

    // Right-click highlights a row for the menu without making it a choice.
    act(() => { lineRows[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(changes.at(-1)).toStrictEqual(['/ws/notes.txt', 0, false])

    // A new search resets to the default highlight.
    act(() => { host.querySelectorAll<HTMLElement>('[data-testid="search-line"]')[1].click() })
    expect(changes.at(-1)![2]).toBe(true)
    render(files('2'), onChange, 2)
    expect(changes.at(-1)![2]).toBe(false)
  })
})

describe('SearchResultsTree board and map items', () => {
  it('T-U-020 an item group shows its icon, title and location; its lines show the part; item rows are not draggable; file rows unchanged', () => {
    const item = { kind: 'card' as const, container: { kind: 'board' as const, id: 'brd_aaaaaa', name: 'Q4 Planning' }, id: 'crd_000001', title: 'Call the vendor', location: 'To-do', archived: false, folder: '.cooperate/boards/q4', part: 'description' as const }
    const list: SearchFileResult[] = [
      { path: '/ws/.cooperate/boards/q4/c.card.md', relativePath: '/ws/.cooperate/boards/q4/c.card.md', matchCount: 1, item, itemLocation: 'Q4 Planning › To-do', lines: [{ line: 1, text: 'The renewal date moved', ranges: [{ start: 4, end: 16 }], label: 'Description' }] },
      ...files(''),
    ]
    act(() => { root.render(<SearchResultsTree files={list} isolated isLineActionable={() => true} onOpenLine={() => {}} onLineContextMenu={() => {}} />) })
    const groups = host.querySelectorAll<HTMLElement>('[data-testid="search-file"]')
    expect(groups[0].getAttribute('data-item-kind')).toBe('card')
    expect(groups[0].querySelector('[data-item-icon="board"]')).not.toBeNull()
    expect(groups[0].textContent).toContain('Call the vendor')
    expect(groups[0].textContent).toContain('Q4 Planning › To-do')
    expect(groups[0].textContent).not.toContain('c.card.md')
    expect(groups[0].getAttribute('draggable')).toBe('false')
    const lines = host.querySelectorAll<HTMLElement>('[data-testid="search-line"]')
    expect(lines[0].textContent).toContain('Description')
    expect(lines[0].textContent).not.toContain(':1')
    expect(lines[0].getAttribute('draggable')).toBe('false')
    expect(groups[1].hasAttribute('data-item-kind')).toBe(false)
    expect(groups[1].textContent).toContain('notes.txt')
    expect(groups[1].getAttribute('draggable')).toBe('true')
    expect(lines[1].textContent).toContain(':3')
  })
})

describe('SearchResultsTree chats', () => {
  it('T-U-021 a chat is one group with the chat icon, title and location, and lines labelled by who said them', () => {
    const chat = { id: 'c1', title: 'Vendor renewal options', part: 'user' as const }
    const list: SearchFileResult[] = [{
      path: '/ws/.cooperate/chats/c1', relativePath: '/ws/.cooperate/chats/c1', matchCount: 2, chat, itemLocation: '2 Nov',
      lines: [{ line: 1, text: 'the renewal price', ranges: [{ start: 4, end: 11 }], label: 'Pi · 31 Oct' }, { line: 1, text: 'ask about renewal', ranges: [{ start: 10, end: 17 }], label: 'You · 1 Nov' }],
    }]
    act(() => { root.render(<SearchResultsTree files={list} isolated isLineActionable={() => true} onOpenLine={() => {}} onLineContextMenu={() => {}} />) })
    const group = host.querySelector<HTMLElement>('[data-item-kind="chat"]')!
    expect(group.querySelector('[data-item-icon="chat"]')).not.toBeNull()
    expect(group.textContent).toContain('Vendor renewal options')
    expect(group.textContent).toContain('2 Nov')
    expect(group.getAttribute('draggable')).toBe('false')
    expect(host.textContent).toContain('Pi · 31 Oct')
    expect(host.textContent).toContain('You · 1 Nov')
  })
})
