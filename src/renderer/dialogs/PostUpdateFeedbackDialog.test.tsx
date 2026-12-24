// PostUpdateFeedbackDialog — the post-update notes and rating, shown only after the telemetry notice is acknowledged
// NO-TRACE: the post-update dialog (its notes, rating, sending and dismissal, and its wait for the
// welcome's notice) has no plan case.
//
// It must wait for the telemetry notice (WelcomeDialog) to be acknowledged before it appears, so on
// an update the notice goes first and this dialog isn't mounted behind the opaque notice. Mirrors
// the gating the OnboardingTour already uses.
//
// Rendered with Testing Library over the real settings store; only the preload bridge
// (`window.electronAPI`) and, where a test waits on the dialog's own delays, the timers are faked.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TELEMETRY_NOTICE_VERSION } from '../../shared/types'
import { useSettingsStore } from '../stores/settingsStore'
import { PostUpdateFeedbackDialog } from './PostUpdateFeedbackDialog'

type Api = Window['electronAPI']
type Prompt = { fromVersion: string; toVersion: string }
const initialSettings = useSettingsStore.getState()
let prompt: ((payload: Prompt) => void) | null
let api: {
  onFeedbackPrompt: ReturnType<typeof vi.fn<Api['onFeedbackPrompt']>>
  getPendingFeedback: ReturnType<typeof vi.fn<Api['getPendingFeedback']>>
  submitFeedback: ReturnType<typeof vi.fn<Api['submitFeedback']>>
  dismissFeedback: ReturnType<typeof vi.fn<Api['dismissFeedback']>>
  trackLinkClick: ReturnType<typeof vi.fn<Api['trackLinkClick']>>
  openExternalUrl: ReturnType<typeof vi.fn<Api['openExternalUrl']>>
}

beforeEach(() => {
  prompt = null
  api = {
    onFeedbackPrompt: vi.fn<Api['onFeedbackPrompt']>((callback) => { prompt = callback; return () => { prompt = null } }),
    getPendingFeedback: vi.fn<Api['getPendingFeedback']>(async () => null),
    submitFeedback: vi.fn<Api['submitFeedback']>(async () => ({ ok: true })),
    dismissFeedback: vi.fn<Api['dismissFeedback']>(),
    trackLinkClick: vi.fn<Api['trackLinkClick']>(),
    openExternalUrl: vi.fn<Api['openExternalUrl']>(),
  }
  vi.stubGlobal('electronAPI', api)
  useSettingsStore.setState({ _loaded: true, telemetryNoticeAcknowledgedVersion: TELEMETRY_NOTICE_VERSION })
})

afterEach(() => {
  vi.useRealTimers()
  useSettingsStore.setState(initialSettings, true)
})

/** Main sends the post-update prompt. */
function mainPrompts(payload: Prompt) {
  act(() => prompt!(payload))
}

/** Fake timers that Testing Library and user-event both step. Testing Library only sees fake
 *  timers through a global `jest` (its act drain waits on a zero timeout otherwise, and hangs). */
function useFakeTimersWithUser() {
  vi.useFakeTimers()
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) })
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
}

const update = { fromVersion: '1.2.0', toVersion: '1.3.0' }

test('stays hidden while the telemetry notice is unacknowledged, even with a prompt waiting', () => {
  useSettingsStore.setState({ telemetryNoticeAcknowledgedVersion: 0 })
  render(<PostUpdateFeedbackDialog />)

  mainPrompts(update)

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('appears, with the prompt it held, once the notice is acknowledged', () => {
  useSettingsStore.setState({ telemetryNoticeAcknowledgedVersion: 0 })
  render(<PostUpdateFeedbackDialog />)
  mainPrompts(update)

  act(() => useSettingsStore.setState({ telemetryNoticeAcknowledgedVersion: TELEMETRY_NOTICE_VERSION }))

  expect(screen.getByRole('dialog', { name: 'Post-Update Feedback' })).toHaveTextContent('Rate this update')
})

test('shows a prompt main was holding when it mounts', async () => {
  api.getPendingFeedback.mockResolvedValue(update)

  render(<PostUpdateFeedbackDialog />)

  await expect(screen.findByRole('dialog', { name: 'Post-Update Feedback' })).resolves.toHaveTextContent('v1.3.0')
})

test('asks main again for a held prompt after 4 seconds', async () => {
  vi.useFakeTimers()
  render(<PostUpdateFeedbackDialog />)
  api.getPendingFeedback.mockResolvedValue(update)

  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })

  expect(screen.getByRole('dialog', { name: 'Post-Update Feedback' })).toBeVisible()
})

test('shows the matching release notes and opens the full changelog', async () => {
  const user = userEvent.setup()
  render(<PostUpdateFeedbackDialog />)
  mainPrompts({ fromVersion: '1.6.0-beta.2', toVersion: '1.6.0-beta.3' })

  const dialog = screen.getByRole('dialog', { name: 'Post-Update Feedback' })
  expect(dialog).toHaveTextContent('Browser automation controls')
  expect(dialog).toHaveTextContent('Remote workspace path validation')
  await user.click(screen.getByRole('button', { name: 'Full changelog' }))

  expect(api.openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://github.com/planoramadesign/cooperate/blob/main/CHANGELOG.md')
})

test('a version with no notes says so and points to the full changelog', () => {
  render(<PostUpdateFeedbackDialog />)

  mainPrompts({ fromVersion: '0.0.1', toVersion: '0.0.2-unknown' })

  expect(screen.getByRole('dialog')).toHaveTextContent('CoOperate has been updated. Detailed notes for this build are available in the full changelog.')
})

test('a first install welcomes, asks for no rating, and closes with Close', async () => {
  const user = userEvent.setup()
  render(<PostUpdateFeedbackDialog />)
  mainPrompts({ fromVersion: '', toVersion: '1.3.0' })

  expect(screen.getByRole('dialog')).toHaveTextContent('An open canvas for development. Join the community!')
  expect(screen.queryByRole('button', { name: '1 star' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Close' }))

  expect(api.dismissFeedback).toHaveBeenCalledExactlyOnceWith('close')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('Send waits for a rating', () => {
  render(<PostUpdateFeedbackDialog />)

  mainPrompts(update)

  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
})

test('sends the rating and the trimmed comment, then closes', async () => {
  const user = useFakeTimersWithUser()
  render(<PostUpdateFeedbackDialog />)
  mainPrompts(update)

  await user.click(screen.getByRole('button', { name: '4 stars' }))
  await user.type(screen.getByRole('textbox', { name: 'Comment' }), '  Faster boards  ')
  await user.click(screen.getByRole('button', { name: 'Send' }))

  expect(api.submitFeedback).toHaveBeenCalledExactlyOnceWith({ rating: 4, comment: 'Faster boards' })
  await act(async () => { await vi.advanceTimersByTimeAsync(1400) })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('thanks the person once the feedback is sent', async () => {
  const user = userEvent.setup()
  render(<PostUpdateFeedbackDialog />)
  mainPrompts(update)

  await user.click(screen.getByRole('button', { name: '5 stars' }))
  await user.click(screen.getByRole('button', { name: 'Send' }))

  await expect(screen.findByText('Thanks for the feedback!')).resolves.toBeVisible()
})

test('a send that fails says so', async () => {
  const user = userEvent.setup()
  api.submitFeedback.mockRejectedValue(new Error('offline'))
  render(<PostUpdateFeedbackDialog />)
  mainPrompts(update)

  await user.click(screen.getByRole('button', { name: '3 stars' }))
  await user.click(screen.getByRole('button', { name: 'Send' }))

  await expect(screen.findByText("Couldn't send. Try again?")).resolves.toBeVisible()
})

test('Skip dismisses without sending', async () => {
  const user = userEvent.setup()
  render(<PostUpdateFeedbackDialog />)
  mainPrompts(update)

  await user.click(screen.getByRole('button', { name: '2 stars' }))
  await user.click(screen.getByRole('button', { name: 'Skip' }))

  expect(api.dismissFeedback).toHaveBeenCalledExactlyOnceWith('close')
  expect(api.submitFeedback).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('Escape dismisses it', async () => {
  const user = userEvent.setup()
  render(<PostUpdateFeedbackDialog />)
  mainPrompts(update)

  await user.keyboard('{Escape}')

  expect(api.dismissFeedback).toHaveBeenCalledExactlyOnceWith('close')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
