// WelcomeDialog — the first-run welcome: shown until the current notice version is acknowledged; Continue records it
// Test Plan: cooperate-rename §4.3.5
// NO-TRACE: when the welcome shows (settings loaded, notice version below the current one) is the
// gate the post-update dialog and the tour wait on, and a failed acknowledgement still closing it is
// a guard; neither has a plan case.
//
// Rendered with Testing Library over the real settings store; only the preload bridge
// (`window.electronAPI`) and the timer behind the fade are faked.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'

// Logging is a boundary (profile); silenced so the failure case prints nothing.
vi.mock(import('../lib/logger'), () => ({
  default: { info: vi.fn<() => void>(), warn: vi.fn<() => void>(), error: vi.fn<() => void>(), debug: vi.fn<() => void>() } as never,
}))

import { BRAND } from '../../shared/brand'
import { TELEMETRY_NOTICE_VERSION } from '../../shared/types'
import { useSettingsStore } from '../stores/settingsStore'
import { WelcomeDialog } from './WelcomeDialog'

type Api = Window['electronAPI']
const initialSettings = useSettingsStore.getState()
let api: {
  acknowledgeTelemetryNotice: ReturnType<typeof vi.fn<Api['acknowledgeTelemetryNotice']>>
  openExternalUrl: ReturnType<typeof vi.fn<Api['openExternalUrl']>>
  trackLinkClick: ReturnType<typeof vi.fn<Api['trackLinkClick']>>
}

beforeEach(() => {
  api = {
    acknowledgeTelemetryNotice: vi.fn<Api['acknowledgeTelemetryNotice']>(async () => {}),
    openExternalUrl: vi.fn<Api['openExternalUrl']>(),
    trackLinkClick: vi.fn<Api['trackLinkClick']>(),
  }
  vi.stubGlobal('electronAPI', api)
  useSettingsStore.setState({ _loaded: true, telemetryNoticeAcknowledgedVersion: 0 })
})

afterEach(() => {
  vi.useRealTimers()
  useSettingsStore.setState(initialSettings, true)
})

const welcomeTitle = `Welcome to ${BRAND.name}`

/** Fake timers that Testing Library and user-event both step. Testing Library only sees fake
 *  timers through a global `jest` (its act drain waits on a zero timeout otherwise, and hangs). */
function useFakeTimersWithUser() {
  vi.useFakeTimers()
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) })
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
}

test('stays hidden once the current notice version is acknowledged', () => {
  useSettingsStore.setState({ telemetryNoticeAcknowledgedVersion: TELEMETRY_NOTICE_VERSION })

  render(<WelcomeDialog />)

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('stays hidden until the settings have loaded', () => {
  useSettingsStore.setState({ _loaded: false })

  render(<WelcomeDialog />)

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('shows below the current notice version (a fresh install or an update)', () => {
  render(<WelcomeDialog />)

  expect(screen.getByRole('dialog', { name: welcomeTitle })).toBeVisible()
})

test('still closes after the fade when recording the acknowledgement throws', async () => {
  const user = useFakeTimersWithUser()
  api.acknowledgeTelemetryNotice.mockImplementation(() => { throw new Error('bridge gone') })
  render(<WelcomeDialog />)

  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(320) })

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

// Requirement: REQ-022: When the welcome dialog shows, it shall contain the title, the tagline and Continue only, and when the user presses Continue, it shall record the acknowledgement and close.
describe('T-U-20.1.42 the welcome holds the title, the tagline and Continue; Continue records the acknowledgement', () => {
  it('shows the title, the tagline and one button, Continue', () => {
    render(<WelcomeDialog />)

    const dialog = screen.getByRole('dialog', { name: welcomeTitle })
    expect(screen.getByRole('heading', { name: welcomeTitle })).toBeVisible()
    expect(dialog).toHaveTextContent('An infinite canvas for your terminals, editors, browsers, and agents.')
    expect(screen.getAllByRole('button').map(button => button.textContent)).toStrictEqual(['Continue'])
  })

  it.each(['Star on GitHub', 'Newsletter', 'Privacy Policy', 'usage data', 'crash reports'])('has no "%s"', (gone) => {
    render(<WelcomeDialog />)

    expect(screen.getByRole('dialog', { name: welcomeTitle })).not.toHaveTextContent(gone)
    expect(screen.queryAllByRole('link')).toHaveLength(0)
  })

  it('Continue records the acknowledgement once, opens nothing outside, and closes after the fade', async () => {
    const user = useFakeTimersWithUser()
    render(<WelcomeDialog />)

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    // A second click while it saves records nothing more.
    await user.click(screen.getByRole('button', { name: 'Saving…' }))

    expect(api.acknowledgeTelemetryNotice).toHaveBeenCalledExactlyOnceWith()
    expect(api.openExternalUrl).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: welcomeTitle })).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(320) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
