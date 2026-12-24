// ServerAddressDialog — adding an address to a server workspace, checked against the server before it is saved
// Test Plans: always-on-server §4.1.4, always-on-server-fixes §4.3.2
// NO-TRACE: the keyboard (Enter adds, Escape closes only when no check is running) and the parsing
// helpers the dialog shares with the connect form have no plan case of their own.
//
// The dialog lists the known addresses with the one that worked last marked; Add checks the new
// address: the same server saves it and closes, another server or no answer saves nothing and
// says why. An address typed without a user keeps the workspace's. (Build Spec C-6, §E.5 item 5.)
//
// Rendered with Testing Library. The check and the save are the dialog's props, given by the
// workspace switcher; they are faked here.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, test, vi } from 'vitest'
import type { ServerAddress, ServerAddressCheck } from '../../shared/types'
import type { ServerConnection } from '../../shared/workspaceEntry'
import { ServerAddressDialog, addressFromTarget, addressText } from './ServerAddressDialog'

const connection: ServerConnection = {
  kind: 'server', runtimeId: 'srv_home', host: '192.168.1.20', user: 'me', remotePath: '/Users/me/work', serverId: 'id-home',
  addresses: [{ host: '192.168.1.20', user: 'me' }, { host: 'home-mac.tailnet', user: 'me' }],
}
const unreachable = 'Can\'t reach that address right now, so it can\'t be checked.'

let check: ReturnType<typeof vi.fn<(address: ServerAddress) => Promise<ServerAddressCheck>>>
let onAdded: ReturnType<typeof vi.fn<(address: ServerAddress) => void>>
let onClose: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  check = vi.fn<(address: ServerAddress) => Promise<ServerAddressCheck>>()
  onAdded = vi.fn<(address: ServerAddress) => void>()
  onClose = vi.fn<() => void>()
})

function renderDialog(conn: ServerConnection = connection) {
  return render(<ServerAddressDialog label="me@192.168.1.20" connection={conn} check={check} onAdded={onAdded} onClose={onClose} />)
}

/** A check that answers only when the test says so. */
function heldCheck() {
  let answer!: (result: ServerAddressCheck) => void
  check.mockReturnValue(new Promise(resolve => { answer = resolve }))
  return (result: ServerAddressCheck) => answer(result)
}

const field = () => screen.getByRole('textbox', { name: 'New address' })
const addButton = () => screen.getByRole('button', { name: 'Add' })

test('Enter in the field adds what is typed', async () => {
  const user = userEvent.setup()
  check.mockResolvedValue('same')
  renderDialog()

  await user.type(field(), 'other-name{Enter}')

  expect(onAdded).toHaveBeenCalledExactlyOnceWith({ host: 'other-name', user: 'me' })
})

test('Enter with nothing typed checks nothing', async () => {
  const user = userEvent.setup()
  renderDialog()

  await user.type(field(), '{Enter}')

  expect(check).not.toHaveBeenCalled()
  expect(addButton()).toBeDisabled()
})

test('Escape closes the dialog when no check is running', async () => {
  const user = userEvent.setup()
  renderDialog()

  await user.keyboard('{Escape}')

  expect(onClose).toHaveBeenCalledExactlyOnceWith()
})

test('Escape does not close the dialog while it checks', async () => {
  const user = userEvent.setup()
  const answer = heldCheck()
  renderDialog()
  await user.type(field(), 'other-name')
  await user.click(addButton())

  await user.keyboard('{Escape}')

  expect(onClose).not.toHaveBeenCalled()
  answer('unreachable')
  await expect(screen.findByRole('alert')).resolves.toHaveTextContent(unreachable)
})

test('Enter on the focused Cancel button cancels rather than adds', async () => {
  const user = userEvent.setup()
  check.mockResolvedValue('same')
  renderDialog()
  await user.type(field(), 'other-name')

  screen.getByRole('button', { name: 'Cancel' }).focus()
  await user.keyboard('{Enter}')

  expect(check).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalledExactlyOnceWith()
})

test.each([
  ['ssh -p 2200 bob@host.lan', { host: 'host.lan', user: 'bob', port: 2200 }],
  ['host.lan', { host: 'host.lan', user: 'me' }],
  ['  ', null],
])('reads "%s" as the connect form does, the workspace\'s user when none is typed', (typed, address) => {
  expect(addressFromTarget(typed, connection)).toStrictEqual(address)
})

test.each([
  [{ host: 'h', user: '', port: 22 }, 'h'],
  [{ host: 'h', user: 'bob', port: 2222 }, 'bob@h:2222'],
])('writes %o as "%s"', (address, text) => {
  expect(addressText(address)).toBe(text)
})

// Covers: T-U-23.2.06
// Requirement: REQ-004: When I add another address to a workspace entry, the dialog shall list the known addresses with the last one that worked first, and shall add an address only after it was reached and found to be the same server; one that can't be reached or reaches another server shall not be kept (no "Add anyway").
describe('Add an address: checked against the server before it is saved', () => {
  it('lists the known addresses, the last that worked first and marked; Add can\'t run with nothing typed', () => {
    renderDialog()

    expect(screen.getAllByText(/^me@(192\.168\.1\.20|home-mac\.tailnet)$/).map(row => row.textContent))
      .toStrictEqual(['me@192.168.1.20', 'me@home-mac.tailnet'])
    expect(screen.getByText((_, element) => element?.textContent === 'me@192.168.1.20last worked')).toBeVisible()
    expect(screen.getByText('Add an address for me@192.168.1.20')).toBeVisible()
    expect(addButton()).toBeDisabled()
  })

  it('marks nothing as having worked before any join', () => {
    renderDialog({ ...connection, serverId: undefined, addresses: undefined })

    expect(screen.getByText('me@192.168.1.20')).toBeVisible()
    expect(screen.queryByText('last worked')).not.toBeInTheDocument()
  })

  it('the same server: saves the address and closes; a user left out is the workspace\'s', async () => {
    const user = userEvent.setup()
    check.mockResolvedValue('same')
    renderDialog()

    await user.type(field(), '192.168.7.4:2222')
    await user.click(addButton())

    expect(check).toHaveBeenCalledExactlyOnceWith({ host: '192.168.7.4', user: 'me', port: 2222 })
    expect(onAdded).toHaveBeenCalledExactlyOnceWith({ host: '192.168.7.4', user: 'me', port: 2222 })
    expect(onClose).toHaveBeenCalledExactlyOnceWith()
  })

  it('while it checks: the checking line, Add disabled (and drawn at 0.4 opacity), the field read-only', async () => {
    const user = userEvent.setup()
    const answer = heldCheck()
    renderDialog()

    await user.type(field(), 'other-name')
    await user.click(addButton())

    expect(screen.getByText('Checking that it reaches this server…')).toBeVisible()
    expect(addButton()).toBeDisabled()
    expect(addButton()).toHaveClass('disabled:opacity-40')
    expect(field()).toBeDisabled()
    answer('same')
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith())
  })

  it('while it checks, Cancel stays usable; a check that answers after Cancel saves nothing', async () => {
    const user = userEvent.setup()
    const answer = heldCheck()
    renderDialog()
    await user.type(field(), 'other-name')
    await user.click(addButton())

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    answer('same')
    await Promise.resolve()

    expect(onClose).toHaveBeenCalledExactlyOnceWith()
    expect(onAdded).not.toHaveBeenCalled()
  })

  it('another server: says so as an alert and saves nothing (AC4)', async () => {
    const user = userEvent.setup()
    check.mockResolvedValue('different')
    renderDialog()

    await user.type(field(), 'me@10.0.0.5')
    await user.click(addButton())

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('That address reaches a different server. It wasn\'t added.')
    expect(alert).toHaveClass('text-status-failed')
    expect(onAdded).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('no answer: says it can\'t be checked now and saves nothing; Add stays Add (no "Add anyway")', async () => {
    const user = userEvent.setup()
    check.mockResolvedValue('unreachable')
    renderDialog()

    await user.type(field(), 'asleep.example')
    await user.click(addButton())

    await expect(screen.findByRole('alert')).resolves.toHaveTextContent(unreachable)
    expect(addButton()).toBeEnabled()
    expect(screen.queryByRole('button', { name: /anyway/i })).not.toBeInTheDocument()
    expect(onAdded).not.toHaveBeenCalled()
  })

  it('a check that throws counts as no answer', async () => {
    const user = userEvent.setup()
    check.mockRejectedValue(new Error('ipc gone'))
    renderDialog()

    await user.type(field(), 'x.example')
    await user.click(addButton())

    await expect(screen.findByRole('alert')).resolves.toHaveTextContent(unreachable)
    expect(onAdded).not.toHaveBeenCalled()
  })
})

// [Build Spec OQ-2: Matt's ruling 2026-12-12: as built] (Always-On Server Fixes REQ-008, whose new wording is the workspace card's only; Spec §3.2 item 13)
// Requirement: REQ-008: Where the Add-an-address dialog's check gets no answer, even from a home-network address macOS blocks, the dialog shall keep today's "can't be checked" text with no Local Network wording or button, the new wording being the workspace card's only.
test('T-I-23.3.24 a home address macOS blocks: today\'s "can\'t be checked" text, no Local Network wording or button', async () => {
  const user = userEvent.setup()
  check.mockResolvedValue('unreachable')
  renderDialog()

  await user.type(field(), 'me@192.168.1.21')
  await user.click(addButton())

  await expect(screen.findByRole('alert')).resolves.toHaveTextContent(unreachable)
  expect(check).toHaveBeenCalledExactlyOnceWith({ host: '192.168.1.21', user: 'me' })
  expect(screen.getByRole('dialog', { name: 'Add an address for me@192.168.1.20' })).not.toHaveTextContent(/Local Network|macOS/)
  expect(screen.queryByRole('button', { name: /Local Network/ })).not.toBeInTheDocument()
})
