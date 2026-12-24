// @vitest-environment jsdom
// Test Plan: external-tools §3.1
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { ToolFix, ToolStatus } from './ToolStatus'
import type { ToolHealth } from '../../shared/externalTools/types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('T-I-21a.1.16 the status and How to fix popover show the missing Node reason and documentation link', async () => {
  const health: ToolHealth = { status: 'not-working', reason: { key: 'externalTools:health.missingNode' } }
  const host = document.createElement('div')
  const root = createRoot(host)
  document.body.append(host)
  try {
    await act(async () => { root.render(<><ToolStatus health={health} /><ToolFix health={health} /></>) })
    expect(host.textContent).toContain('Not working')

    const fix = [...host.querySelectorAll('button')].find(button => button.textContent === 'How to fix')!
    act(() => fix.click())

    expect(document.querySelector('.external-tools-fix')?.textContent).toContain("Couldn't start: Node isn't installed on this computer.")
    expect(document.querySelector('.external-tools-fix a')?.getAttribute('href')).toBe('https://nodejs.org/en/download')
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
