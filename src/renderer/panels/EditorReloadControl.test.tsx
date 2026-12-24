import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi, test } from 'vitest'
import EditorReloadControl from './EditorReloadControl'
import { usePanelReloads } from './panelReload'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function renderControl(filePath: string | undefined, diffMode?: 'working', options: { busy?: boolean; message?: string; error?: string } = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const reload = vi.fn(async (confirm: () => Promise<boolean>) => { await confirm() })
  act(() => root.render(<EditorReloadControl panelId="editor-1" filePath={filePath} diffMode={diffMode}
    onReload={reload} isReloading={!!options.busy} message={options.message ?? null} error={options.error ?? null} />))
  return { host, reload, close: () => { act(() => root.unmount()); host.remove() } }
}

describe(EditorReloadControl, () => {
  it('T-I-054 disables repeated clicks during a pending reload', async () => {
    const view = await renderControl('/proj/a.md', undefined, { busy: true })
    expect(view.host.querySelector('button')!.disabled).toBe(true)
    expect(view.host.querySelector('button svg')?.classList.contains('animate-spin')).toBe(true)
    view.host.querySelector('button')!.click()
    expect(view.reload).not.toHaveBeenCalled()
    view.close()
  })
  it('T-I-054 shows success feedback and read errors', async () => {
    const success = await renderControl('/proj/a.md', undefined, { message: 'Reloaded from disk' })
    expect(success.host.querySelector('[role="status"]')!.textContent).toBe('Reloaded from disk')
    success.close()
    const error = await renderControl('/proj/a.md', undefined, { error: "Couldn't reload from disk: ENOENT" })
    expect(error.host.querySelector('[role="alert"]')!.textContent).toContain('ENOENT')
    error.close()
  })

  it('omits reload for untitled buffers and Git diffs', async () => {
    for (const [path, diff] of [[undefined, undefined], ['/proj/a.md', 'working']] as const) {
      const view = await renderControl(path, diff)
      expect(view.host.querySelector('button')).toBeNull()
      view.close()
    }
  })
  it('offers its reload outside the panel, with the same question; none for untitled buffers', async () => {
    const view = await renderControl('/proj/a.md')
    act(() => { void usePanelReloads.getState().reloads['editor-1']!() })
    const dialog = view.host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Your unsaved changes will be discarded.')
    await act(async () => { dialog.querySelector('button')!.click() })
    view.close()
    const untitled = await renderControl(undefined)
    expect(usePanelReloads.getState().reloads['editor-1']).toBeNull()
    untitled.close()
  })
  it('T-I-054 defaults confirmation to Cancel and resolves cancellation without discarding', async () => {
    const view = await renderControl('/proj/a.md')
    await act(async () => { view.host.querySelector('button')!.click() })
    const dialog = view.host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Your unsaved changes will be discarded.')
    expect(dialog.parentElement?.classList.contains('absolute')).toBe(true)
    expect(dialog.parentElement?.classList.contains('top-full')).toBe(true)
    expect(dialog.closest('.relative')?.querySelector('button[aria-label="Reload from disk"]')).toBeTruthy()
    expect(document.activeElement?.textContent).toBe('Cancel')
    await act(async () => { (dialog.querySelector('button') as HTMLButtonElement).click() })
    expect(view.host.querySelector('[role="alertdialog"]')).toBeNull()
    view.close()
  })
})

test('T-I-054 reload result is the icon tooltip for four seconds, then the default label returns', async () => {
  vi.useFakeTimers()
  const view = await renderControl('/proj/a.md', undefined, { message: 'Reloaded from disk' })
  try {
    const button = view.host.querySelector('button')!
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 122, top: 20, bottom: 42, width: 22, height: 22 } as DOMRect)
    act(() => button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    act(() => vi.advanceTimersByTime(250))
    const tooltip = document.body.querySelector<HTMLElement>('.pointer-events-none')!
    expect(tooltip.textContent).toBe('Reloaded from disk')
    expect(tooltip.style.top).toBe('46px')
    expect(tooltip.style.left).toBe('111px')
    act(() => vi.advanceTimersByTime(3749))
    expect(button.getAttribute('aria-label')).toBe('Reloaded from disk')
    act(() => vi.advanceTimersByTime(1))
    expect(button.getAttribute('aria-label')).toBe('Reload from disk')
    expect(tooltip.textContent).toBe('Reload from disk')
  } finally {
    view.close()
    vi.useRealTimers()
  }
})
