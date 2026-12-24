// Test Plan: map-panel §4.1.8
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import SearchField, { searchTitles } from './SearchField'
const records = [{ id: 'one', title: 'Research graphs', context: 'Done · Alice', description: 'hidden phrase' }, { id: 'two', title: 'Research storage', context: 'To-do · Matt' }, { id: 'old', title: 'Research old', context: 'Done · Matt', archived: true }]
test('T-U-5B.1.37 searches titles across columns', () => { expect(searchTitles(records, 'RESEARCH').map(row => row.id)).toStrictEqual(['one', 'two', 'old']) })
test('T-U-5B.1.38 never matches column labels', () => { expect(searchTitles(records, 'Done')).toStrictEqual([]) })
test('T-U-5B.1.39 never matches bodies', () => { expect(searchTitles(records, 'hidden phrase')).toStrictEqual([]) })
test('T-U-5B.1.40 T-U-5B.1.41 renders title, column and assignee while counting excluded archived matches', async () => {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host); const reveal = vi.fn()
  try {
    await act(async () => root.render(<SearchField records={records} open onOpen={vi.fn()} onClose={vi.fn()} onReveal={reveal} />))
    const input = host.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'research')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const rows = [...host.querySelectorAll('[role="option"]')]
    expect(rows.map(row => row.textContent)).toStrictEqual(['Research graphsDone · Alice', 'Research storageTo-do · Matt'])
    expect(host.textContent).toContain('1 archived also match')
    await act(async () => (rows[0] as HTMLElement).click())
    expect(reveal).toHaveBeenCalledWith('one')
  } finally { act(() => root.unmount()); host.remove() }
})
test('expands the resting magnifier and highlights matches before revealing archived results', async () => {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host); const open = vi.fn(); const archived = vi.fn(); const reveal = vi.fn()
  try {
    await act(async () => root.render(<SearchField records={records} open={false} onOpen={open} onClose={vi.fn()} onReveal={reveal} />))
    expect(host.querySelector('label')?.className).toBe('hidden')
    await act(async () => host.querySelector('button')!.click())
    expect(open).toHaveBeenCalledOnce()
    await act(async () => root.render(<SearchField records={records} open queryValue="research" onOpen={open} onClose={vi.fn()} onReveal={reveal} onShowArchived={archived} accent="var(--panel-map)" />))
    expect(host.querySelectorAll('mark')).toHaveLength(2)
    expect(host.querySelector('mark')?.textContent).toBe('Research')
    const show = [...host.querySelectorAll('button')].find(button => button.textContent === 'Show')!
    await act(async () => show.click())
    expect(archived).toHaveBeenCalledOnce()
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(3)
    await act(async () => (host.querySelector('[role="option"]:last-of-type') as HTMLElement).click())
    expect(reveal).toHaveBeenCalledWith('old')
  } finally { act(() => root.unmount()); host.remove() }
})
