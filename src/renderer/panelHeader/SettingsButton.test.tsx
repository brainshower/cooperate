// @vitest-environment jsdom
// Test Plan: external-tools §4.7.4
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { SettingsButton } from './SettingsButton'

vi.mock('../settings/SettingsAttention', () => ({
  useSettingsAttention: () => [{ id: 'tool', section: 'external-tools', reason: 'needs-key' }],
  openSettingsAttention: vi.fn(),
  SettingsAttentionDot: () => <span data-attention />,
}))

test('T-U-21b.3.03 a panel gear opens its own settings while a tool needs attention', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const onClick = vi.fn()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    act(() => root.render(<SettingsButton label="Board settings" sections={['Board']} onClick={onClick} />))
    const gear = host.querySelector<HTMLButtonElement>('[aria-label="Board settings"]')!
    act(() => gear.click())
    expect(onClick).toHaveBeenCalledOnce()
    expect(gear.querySelector('[data-attention]')).toBeNull()
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
