// Keep-running setup — the explanation shown while connections are off
// Test Plan: always-on-server §4.2.4
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useUIStore } from '../stores/uiStore'
import { KeepRunningSetup } from './KeepRunningSetup'

type Api = Window['electronAPI']
const original = useUIStore.getState()
let show: () => void
const wanted = vi.fn<Api['keepRunningSetupWanted']>()

beforeEach(() => {
  wanted.mockResolvedValue(false)
  vi.stubGlobal('electronAPI', {
    keepRunningSetupWanted: wanted,
    onKeepRunningSetup: (callback: () => void) => { show = callback; return () => {} },
  })
})
afterEach(() => { useUIStore.setState(original, true) })

// Covers: T-I-23.2.55
// Requirement: REQ-009: When a window was opened for the setup explanation, it shall show the explanation after it loads.
test('shows the explanation a new window was opened for', async () => {
  wanted.mockResolvedValue(true)
  render(<KeepRunningSetup />)
  await expect(screen.findByRole('button', { name: 'Open Global Settings' })).resolves.toBeVisible()
})

// Covers: T-I-23.2.55
// Requirement: REQ-009: The setup explanation shall lead to the connection switch in Global Settings only when the user chooses it.
test('explains setup when the command is chosen, and opens the connection switch', async () => {
  const openSettings = vi.fn<typeof original.openSettings>()
  useUIStore.setState({ openSettings })
  const user = userEvent.setup()
  render(<KeepRunningSetup />)
  await vi.waitFor(() => { expect(wanted).toHaveBeenCalledExactlyOnceWith() })
  expect(screen.queryByRole('button', { name: 'Open Global Settings' })).toBeNull()

  act(() => show())
  expect(screen.getByText(/In Global Settings → General, turn on/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Open Global Settings' }))

  expect(openSettings).toHaveBeenCalledExactlyOnceWith({ screen: 'global', section: 'general', anchor: 'let-other-computers-connect' })
  expect(screen.queryByRole('button', { name: 'Open Global Settings' })).toBeNull()
})
