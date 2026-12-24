import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { BrowserSettingsSheet } from './BrowserSettingsSheet'
import { useBrowserStore } from '../stores/browserStore'
import { useUIStore } from '../stores/uiStore'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div')
const root = createRoot(host)
afterEach(() => { act(() => root.render(null)); vi.restoreAllMocks() })
test('T-I-060 T-I-070: sheet routes bookmarks, passwords, settings and zoom without claim actions', () => {
  const navigate = vi.fn(), passwords = vi.fn(), out = vi.fn(), inside = vi.fn(), reset = vi.fn(), close = vi.fn()
  const settings = vi.spyOn(useUIStore.getState(), 'openSettings')
  useBrowserStore.setState({ bookmarks: [{ url: 'https://example.com', title: 'Example', addedAt: 1 }] })
  act(() => root.render(<BrowserSettingsSheet onNavigate={navigate} onOpenPasswordManager={passwords} zoomPercent={100} onZoomOut={out} onZoomIn={inside} onZoomReset={reset} onClose={close} />))
  const click = (label: string) => act(() => [...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label || button.textContent === label)!.click())
  click('Example'); expect(navigate).toHaveBeenCalledWith('https://example.com')
  click('Passwords'); expect(passwords).toHaveBeenCalledOnce()
  click('Browser settings…'); expect(settings).toHaveBeenCalledWith({ screen: 'global', section: 'browser' })
  click('Zoom out'); click('Zoom in'); click('Reset zoom')
  expect(out).toHaveBeenCalledOnce(); expect(inside).toHaveBeenCalledOnce(); expect(reset).toHaveBeenCalledOnce()
  click('Close browser settings'); expect(close).toHaveBeenCalledOnce()
  expect(host.textContent).not.toMatch(/Claim Panel|Force Release/)
  expect(host.querySelector('[data-browser-occluder]')).toBeNull()
})

// Covers: T-U-23.1.49
test('in a remote workspace\'s panel a bookmark shows the globe, never an icon this window would fetch directly (INV-03); a local panel keeps the site icon', () => {
  useBrowserStore.setState({ bookmarks: [{ url: 'https://intranet.example/docs', title: 'Intranet', addedAt: 1 }] })
  const sheet = (remote: boolean) => <BrowserSettingsSheet remote={remote} onNavigate={vi.fn()} onOpenPasswordManager={vi.fn()} zoomPercent={100} onZoomOut={vi.fn()} onZoomIn={vi.fn()} onZoomReset={vi.fn()} onClose={vi.fn()} />
  act(() => root.render(sheet(true)))
  expect(host.querySelector('img')).toBeNull()
  expect(host.innerHTML).not.toContain('intranet.example/favicon.ico')
  act(() => root.render(sheet(false)))
  expect(host.querySelector('img')?.getAttribute('src')).toBe('https://intranet.example/favicon.ico')
})
