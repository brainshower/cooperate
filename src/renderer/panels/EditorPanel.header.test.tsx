import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { EditorPanelHeader } from './EditorPanelHeader'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
test('T-I-020 editor title controls preserve tool order and actions, with markdown view switches only for markdown', async () => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  const find = vi.fn()
  const toggle = vi.fn()
  const props = { outlineOpen: true, toggleOutline: toggle, isMarkdown: true, markdownPreview: false, toggleMarkdownPreview: toggle, reload: <button>Reload icon</button>, search: find }
  act(() => root.render(<EditorPanelHeader {...props} />))
  expect(host.querySelector('[data-panel-header]')).toBeNull()
  expect(host.querySelector('[data-title-controls]')).not.toBeNull()
  expect(Array.from(host.querySelectorAll('button')).map(b => b.getAttribute('aria-label') || b.textContent)).toStrictEqual(['Outline', 'Edit', 'Preview', 'Reload icon', 'Search'])
  expect(host.querySelector('[aria-label="Outline"]')?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => { (host.querySelector('[aria-label="Search"]') as HTMLButtonElement).click() })
  expect(find).toHaveBeenCalledOnce()
  act(() => root.render(<EditorPanelHeader {...props} isMarkdown={false} />))
  expect(host.querySelector('[aria-label="Markdown view"]')).toBeNull()
  act(() => root.unmount()); host.remove()
})
