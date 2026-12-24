// SleepOffer — the server's once-only offer to turn off this computer's sleep on mains power, and its host
// Test Plan: always-on-server §4.2.6
// NO-TRACE: Tab staying inside the offer is a keyboard guard with no plan case.
//
// The server's own offer gives its reason and focuses "Leave it as it is"; a yes asks main for
// the system change, a no is sent as the answer, Escape is no answer at all; a change that didn't
// go through shows the transient notice. There is no joining-screen variant (Matt, 2026-12-08),
// and a window that opens after main asked picks the offer up when it mounts.
//
// Rendered with Testing Library; the offer's host is drawn beside the real transient notice
// host, so a failed change is checked as the notice a person sees. Only the preload bridge
// (`window.electronAPI`) is faked.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import { TransientNoticeHost } from '../ui/TransientNotice'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { SleepOffer, SleepOfferHost } from './SleepOffer'

type Api = Window['electronAPI']
const title = "Keep this computer awake when it's plugged in?"
const failed = "Couldn't change the sleep setting. Nothing was changed."
let offer: ((requestId: number) => void) | null
let api: {
  onSleepOffer: ReturnType<typeof vi.fn<Api['onSleepOffer']>>
  answerSleepOffer: ReturnType<typeof vi.fn<Api['answerSleepOffer']>>
  pendingSleepOffer: ReturnType<typeof vi.fn<Api['pendingSleepOffer']>>
}

beforeEach(() => {
  offer = null
  api = {
    onSleepOffer: vi.fn<Api['onSleepOffer']>((callback) => { offer = callback; return () => { offer = null } }),
    answerSleepOffer: vi.fn<Api['answerSleepOffer']>(async () => ({ ok: true })),
    pendingSleepOffer: vi.fn<Api['pendingSleepOffer']>(async () => null),
  }
  vi.stubGlobal('electronAPI', api)
})

afterEach(() => {
  useTransientNoticeStore.setState({ notice: null })
})

/** Main asks this window to show the offer. */
function mainAsks(requestId: number) {
  act(() => offer!(requestId))
}

test('Tab stays inside the offer, from the last button back to the first', async () => {
  const user = userEvent.setup()
  render(<SleepOffer onAnswer={vi.fn<(answer: string) => void>()} />)

  await user.tab()
  expect(screen.getByRole('button', { name: 'Turn off sleep' })).toHaveFocus()
  await user.tab()

  expect(screen.getByRole('button', { name: 'Leave it as it is' })).toHaveFocus()
})

// Requirement: REQ-011: When main asks the server's own window to offer it, the server app shall offer to change the machine's sleep setting with a plain reason, in this computer's words only; when I accept, it shall ask main for the system's own change; when I decline, it shall send no as the answer; a change that didn't go through shall be reported.
describe('T-I-23.2.13 the sleep offer', () => {
  it('gives its plain reason, in this computer\'s words only, and focuses "Leave it as it is"', () => {
    render(<SleepOffer onAnswer={vi.fn<(answer: string) => void>()} />)

    const dialog = screen.getByRole('dialog', { name: title })
    expect(dialog).toHaveTextContent('After you quit CoOperate fully, this computer may go to sleep')
    expect(dialog).toHaveTextContent('The display still turns off.')
    expect(dialog).not.toHaveTextContent('on that computer')
    expect(screen.getByRole('button', { name: 'Leave it as it is' })).toHaveFocus()
  })

  // The look (Build Spec C-10): a non-destructive pair, neither button the red kind (finding UNIT-017).
  it('offers two buttons, neither of them the red, destructive kind', () => {
    render(<SleepOffer onAnswer={vi.fn<(answer: string) => void>()} />)

    expect(screen.getAllByRole('button').map(button => button.className.includes('status-failed'))).toStrictEqual([false, false])
  })

  it.each([
    ['Turn off sleep', 'yes'],
    ['Leave it as it is', 'no'],
  ])('"%s" answers %s', async (button, answer) => {
    const user = userEvent.setup()
    const onAnswer = vi.fn<(answer: string) => void>()
    render(<SleepOffer onAnswer={onAnswer} />)

    await user.click(screen.getByRole('button', { name: button }))

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(answer)
  })

  it('Escape is no answer, not a no', async () => {
    const user = userEvent.setup()
    const onAnswer = vi.fn<(answer: string) => void>()
    render(<SleepOffer onAnswer={onAnswer} />)

    await user.keyboard('{Escape}')

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('dismissed')
  })

  it('shows only when main asks; a yes closes it and asks main for the system change', async () => {
    const user = userEvent.setup()
    render(<><SleepOfferHost /><TransientNoticeHost /></>)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    mainAsks(7)
    await user.click(screen.getByRole('button', { name: 'Turn off sleep' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.answerSleepOffer).toHaveBeenCalledExactlyOnceWith(7, 'yes')
    await expect(api.answerSleepOffer.mock.results[0].value).resolves.toStrictEqual({ ok: true })
    expect(screen.queryByRole('status', { name: failed })).not.toBeInTheDocument()
  })

  it('a no is sent to main as the answer and closes it', async () => {
    const user = userEvent.setup()
    render(<SleepOfferHost />)

    mainAsks(3)
    await user.click(screen.getByRole('button', { name: 'Leave it as it is' }))

    expect(api.answerSleepOffer).toHaveBeenCalledExactlyOnceWith(3, 'no')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('Escape at the host closes it and tells main there was no answer', async () => {
    const user = userEvent.setup()
    render(<SleepOfferHost />)

    mainAsks(5)
    await user.keyboard('{Escape}')

    expect(api.answerSleepOffer).toHaveBeenCalledExactlyOnceWith(5, 'dismissed')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a window that mounts after main asked shows the offer it missed, and answers that request', async () => {
    const user = userEvent.setup()
    api.pendingSleepOffer.mockResolvedValue(9)
    render(<SleepOfferHost />)

    await user.click(await screen.findByRole('button', { name: 'Leave it as it is' }))

    expect(api.answerSleepOffer).toHaveBeenCalledExactlyOnceWith(9, 'no')
  })

  it('a change that did not go through shows the notice', async () => {
    const user = userEvent.setup()
    api.answerSleepOffer.mockResolvedValue({ ok: false, reason: 'failed' })
    render(<><SleepOfferHost /><TransientNoticeHost /></>)

    mainAsks(4)
    await user.click(screen.getByRole('button', { name: 'Turn off sleep' }))

    await expect(screen.findByRole('status', { name: failed })).resolves.toBeInTheDocument()
  })
})
