// @vitest-environment jsdom
// Test Plan: external-tools §4.8.2
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { ImportTools } from './ImportTools'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('T-I-21b.4.02 reports one unreadable source and disables Import when nothing is checked', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const submit = vi.fn(async () => {})
  vi.stubGlobal('electronAPI', { externalTools: {} })
  try {
    await act(async () => root.render(<ImportTools scan={{ id: 'scan', groups: [
      { source: 'claude-code', tools: [], errorFile: '.claude.json' },
      { source: 'cursor', tools: [{ id: 'tools', kind: 'web', name: 'Issues', connection: 'example.invalid', status: 'needs-key' }] },
    ] }} onImport={submit} onBack={() => {}} onOpen={() => {}} />))
    expect(host.querySelector('h2')?.textContent).toBe('Import tools from other apps')
    expect(host.textContent).toContain("Couldn't read .claude.json.")
    const input = host.querySelector<HTMLInputElement>('input[type=checkbox]')!
    const button = host.querySelector<HTMLButtonElement>('button[data-primary]')!
    expect(button.textContent).toBe('Import 1 tool')
    act(() => input.click())
    expect(button.disabled).toBe(true)
    act(() => input.click())
    await act(async () => button.click())
    expect(submit).toHaveBeenCalledWith(['tools'])
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
