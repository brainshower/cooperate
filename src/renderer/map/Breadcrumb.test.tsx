// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import Breadcrumb from './Breadcrumb'
test('a narrow deep path folds into a navigable list of all ancestors', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(120)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host); const navigate = vi.fn()
  const segments = [{ id: null, title: 'Knowledge' }, { id: 'a', title: 'Architecture' }, { id: 'b', title: 'Process model' }, { id: 'c', title: 'Coordination' }, { id: 'd', title: 'Current node' }]
  try {
    await act(async () => root.render(<Breadcrumb segments={segments} count={1} onNavigate={navigate} />))
    expect(host.textContent).toContain('(1 child)')
    const fold = host.querySelector<HTMLButtonElement>('[aria-label="Expand map path"]')!
    await act(async () => fold.click())
    const rows = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Full map path"] button')]
    expect(rows.map(row => row.textContent)).toStrictEqual(segments.map(segment => segment.title))
    await act(async () => rows[1].click())
    expect(navigate).toHaveBeenCalledWith('a')
    expect(host.querySelector('[aria-label="Full map path"]')).toBeNull()
  } finally { act(() => root.unmount()); host.remove(); width.mockRestore() }
})
