import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { SearchStatus } from './SearchStatus'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const status = { indexed: 48, total: 48, failed: 0, failures: [] }

test('T-U-021 the kind filter offers kinds that matched with counts, All first; one kind keeps today\'s counts line', () => {
  const onKindChange = vi.fn()
  act(() => root.render(<SearchStatus status={status} matches={9} documents={9} kindCounts={{ file: 3, board: 4, map: 0, chat: 0, artifact: 0 }} onKindChange={onKindChange} />))
  const options = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  expect(options.map(option => option.textContent)).toStrictEqual(['All7', 'Files3', 'Boards4'])
  expect(options[0].getAttribute('aria-checked')).toBe('true')
  expect(host.textContent).not.toContain('9 matches')
  expect(host.textContent).toContain('48 of 48 indexed')
  act(() => options[2].click())
  expect(onKindChange).toHaveBeenCalledWith('board')
  act(() => options[0].click())
  expect(onKindChange).toHaveBeenLastCalledWith(undefined)
  // A chosen kind stays offered and checked.
  act(() => root.render(<SearchStatus status={status} matches={4} documents={4} kindCounts={{ file: 3, board: 4, map: 0, chat: 0, artifact: 0 }} kind="board" onKindChange={onKindChange} />))
  expect(host.querySelector('[data-kind="board"]')?.getAttribute('aria-checked')).toBe('true')
  // Files only: no filter.
  act(() => root.render(<SearchStatus status={status} matches={2} documents={2} kindCounts={{ file: 2, board: 0, map: 0, chat: 0, artifact: 0 }} onKindChange={onKindChange} />))
  expect(host.querySelector('[data-testid="search-kinds"]')).toBeNull()
  expect(host.textContent).toContain('2 matches')
})

test('while indexing, the status says how far it has got with a progress bar; online-only files are counted', () => {
  act(() => root.render(<SearchStatus status={{ ...status, indexing: { done: 40, total: 260 }, onlineOnly: 119 }} matches={2} documents={2} />))
  expect(host.querySelector('[data-testid="search-indexing"]')?.textContent).toBe('Indexing 40 of 260 files…')
  expect(host.textContent).not.toContain('48 of 48 indexed')
  const bar = host.querySelector<HTMLElement>('[data-testid="search-index-progress"]')!
  expect(bar.getAttribute('aria-valuenow')).toBe('40')
  expect(bar.querySelector('span')!.style.width).toBe('15%')
  expect(host.querySelector('[data-testid="search-online-only"]')?.textContent).toBe('119 online-only files not searched')
  act(() => root.render(<SearchStatus status={{ ...status, onlineOnly: 1 }} matches={2} documents={2} />))
  expect(host.querySelector('[data-testid="search-indexing"]')).toBeNull()
  expect(host.querySelector('[data-testid="search-index-progress"]')).toBeNull()
  expect(host.textContent).toContain('48 of 48 indexed')
  expect(host.querySelector('[data-testid="search-online-only"]')?.textContent).toBe('1 online-only file not searched')
  act(() => root.render(<SearchStatus status={status} matches={2} documents={2} />))
  expect(host.querySelector('[data-testid="search-online-only"]')).toBeNull()
})

test('T-U-022 chats are offered in the filter after maps, and choosing them asks for chats', () => {
  const onKindChange = vi.fn()
  act(() => root.render(<SearchStatus status={status} matches={5} documents={5} kindCounts={{ file: 3, board: 0, map: 0, chat: 2, artifact: 0 }} onKindChange={onKindChange} />))
  const options = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  expect(options.map(option => option.textContent)).toStrictEqual(['All5', 'Files3', 'Chats2'])
  act(() => options[2].click())
  expect(onKindChange).toHaveBeenCalledWith('chat')
})

const none = { file: 0, board: 0, map: 0, chat: 0, artifact: 0 }
const chipTexts = (): string[] => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].map(option => option.textContent ?? '')

test('T-U-134 each extension with hits has a chip named after it, with its count, beside the built-in kinds', () => {
  const onKindChange = vi.fn()
  const extensions = [{ id: 'sticky-board', name: 'Sticky Board', count: 3 }, { id: 'client-tracker', name: 'Client Tracker', count: 1 }]
  act(() => root.render(<SearchStatus status={status} matches={9} documents={9} kindCounts={{ ...none, file: 4, board: 1, chat: 1, extension: 4 }} extensions={extensions} onKindChange={onKindChange} />))
  expect(chipTexts()).toStrictEqual(['All10', 'Files4', 'Boards1', 'Chats1', 'Sticky Board3', 'Client Tracker1'])
  expect(host.querySelector('[data-kind="extensions"]')).toBeNull()
  act(() => host.querySelector<HTMLButtonElement>('[data-kind="extension:sticky-board"]')!.click())
  expect(onKindChange).toHaveBeenLastCalledWith('extension', ['sticky-board'])
  act(() => host.querySelector<HTMLButtonElement>('[data-kind="file"]')!.click())
  expect(onKindChange).toHaveBeenLastCalledWith('file')
  // The chosen extension's chip is the checked one, and no other.
  act(() => root.render(<SearchStatus status={status} matches={3} documents={3} kindCounts={{ ...none, file: 4, board: 1, chat: 1, extension: 4 }} extensions={extensions} kind="extension" chosenExtensions={['sticky-board']} onKindChange={onKindChange} />))
  expect([...host.querySelectorAll('[role="radio"][aria-checked="true"]')].map(option => option.getAttribute('data-kind'))).toStrictEqual(['extension:sticky-board'])
})

test('T-U-134 past three extensions the rest share one "Extensions" chip, which shows all of them together', () => {
  const onKindChange = vi.fn()
  const extensions = [
    { id: 'sticky-board', name: 'Sticky Board', count: 5 }, { id: 'client-tracker', name: 'Client Tracker', count: 4 }, { id: 'team-dashboard', name: 'Team Dashboard', count: 3 },
    { id: 'reading-list', name: 'Reading List', count: 2 }, { id: 'old-lists', name: 'Shopping Lists', count: 1, removed: true },
  ]
  act(() => root.render(<SearchStatus status={status} matches={15} documents={15} kindCounts={{ ...none, file: 2, extension: 15 }} extensions={extensions} onKindChange={onKindChange} />))
  expect(chipTexts()).toStrictEqual(['All17', 'Files2', 'Sticky Board5', 'Client Tracker4', 'Team Dashboard3', 'Extensions3'])
  act(() => host.querySelector<HTMLButtonElement>('[data-kind="extensions"]')!.click())
  expect(onKindChange).toHaveBeenLastCalledWith('extension', ['reading-list', 'old-lists'])
  act(() => root.render(<SearchStatus status={status} matches={3} documents={3} kindCounts={{ ...none, file: 2, extension: 15 }} extensions={extensions} kind="extension" chosenExtensions={['old-lists', 'reading-list']} onKindChange={onKindChange} />))
  expect([...host.querySelectorAll('[role="radio"][aria-checked="true"]')].map(option => option.getAttribute('data-kind'))).toStrictEqual(['extensions'])
  // Exactly three: a chip each and no shared one.
  act(() => root.render(<SearchStatus status={status} matches={12} documents={12} kindCounts={{ ...none, extension: 12 }} extensions={extensions.slice(0, 3)} onKindChange={onKindChange} />))
  expect(chipTexts()).toStrictEqual(['All12', 'Sticky Board5', 'Client Tracker4', 'Team Dashboard3'])
})

test('T-U-134 a removed extension\'s chip has its last name; one extension alone, or none, offers no filter; results kept from before have no extension count', () => {
  const onKindChange = vi.fn()
  act(() => root.render(<SearchStatus status={status} matches={2} documents={2} kindCounts={{ ...none, file: 1, extension: 1 }} extensions={[{ id: 'old-lists', name: 'Shopping Lists', count: 1, removed: true }]} onKindChange={onKindChange} />))
  expect(chipTexts()).toStrictEqual(['All2', 'Files1', 'Shopping Lists1'])
  // An extension the result does not name is shown by its id.
  act(() => root.render(<SearchStatus status={status} matches={2} documents={2} kindCounts={{ ...none, file: 1, extension: 1 }} extensions={[{ id: 'never-known', count: 1 }]} onKindChange={onKindChange} />))
  expect(chipTexts()).toStrictEqual(['All2', 'Files1', 'never-known1'])
  act(() => root.render(<SearchStatus status={status} matches={3} documents={3} kindCounts={{ ...none, extension: 3 }} extensions={[{ id: 'sticky-board', name: 'Sticky Board', count: 3 }]} onKindChange={onKindChange} />))
  expect(host.querySelector('[data-testid="search-kinds"]')).toBeNull()
  expect(host.textContent).toContain('3 matches')
  act(() => root.render(<SearchStatus status={status} matches={7} documents={7} kindCounts={{ ...none, file: 3, board: 4 }} onKindChange={onKindChange} />))
  expect(chipTexts()).toStrictEqual(['All7', 'Files3', 'Boards4'])
})
