// Test Plan: pptx-presentations §4.5.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ToolMessage } from './codingStore'
import { ToolCard } from './ChatToolCard'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

// PPTX Presentations Test Plan §4.5.1 (REQ-017 AC6).
test('T-U-077 a deck tool row (run, outline, pdf) never expands to show its script, log lines or paths, and a failure still says why', () => {
  const script = 'export default ({ deck }) => { deck.slides[0].shapes[0].text = "SECRET-SCRIPT" }'
  const rows: ToolMessage[] = [
    { type: 'tool', id: 'r', toolCallId: 'c1', name: 'pptx_run', args: { path: 'decks/a.pptx', script }, status: 'success',
      result: JSON.stringify({ ok: true, deck: 'decks/a.pptx', changedSlides: [1], log: ['LOG-LINE'], created: false, slideCount: 3 }) },
    { type: 'tool', id: 'o', toolCallId: 'c2', name: 'pptx_outline', args: { path: '/Users/me/ws/decks/a.pptx' }, status: 'success',
      result: JSON.stringify({ ok: true, deck: 'decks/a.pptx', slideCount: 3, slides: [] }) },
    { type: 'tool', id: 'p', toolCallId: 'c3', name: 'pptx_pdf', args: { path: 'decks/a.pptx' }, status: 'success',
      result: JSON.stringify({ ok: true, deck: 'decks/a.pptx', pdf: 'decks/a.pdf', pages: [] }) },
    { type: 'tool', id: 'f', toolCallId: 'c4', name: 'pptx_run', args: { path: 'decks/a.pptx', script }, status: 'error',
      error: 'pptx/open-in-powerpoint: a.pptx is open in PowerPoint. Close it there, then try again.' },
  ]
  for (const msg of rows) {
    act(() => root.render(<ToolCard msg={msg} />))
    const toggle = host.querySelector('button[aria-expanded]')
    if (toggle) act(() => (toggle as HTMLButtonElement).click())
    expect(host.textContent).not.toContain('SECRET-SCRIPT')
    expect(host.textContent).not.toContain('LOG-LINE')
    expect(host.textContent).not.toContain('/Users/me')
    expect(host.querySelector('.activity-detail')).toBeNull()
  }
  expect(host.textContent).toContain('open in PowerPoint')
})

test('shows the canonical panel name, short ID, foreground app, and actual input action', () => {
  const msg: ToolMessage = { type: 'tool', id: '1', toolCallId: 'call', name: 'terminal_type', args: { text: 'list agents' }, status: 'success',
    result: JSON.stringify({ panelId: '4fe6442c-1234', panelName: 'Terminal 2', foregroundApp: 'Claude Code', action: 'terminal_type', ok: true }) }
  act(() => root.render(<ToolCard msg={msg} />))
  expect(host.textContent).toContain('Typed')
  expect(host.querySelector('[data-activity-subject]')?.textContent).toBe('Terminal 2 · list agents')
  expect(host.querySelector('[data-activity-meta]')?.textContent).toBe('Claude Code')
})
