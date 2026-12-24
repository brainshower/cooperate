// WorkspaceTrustDialog — "Do you trust this project?": which folder is asking, and the two answers
// Test Plans: remote-connection §4.2.1, always-on-server §4.12
// NO-TRACE: the answers (Trust and open, Don't open, Escape), the focus on "Don't open" and asking
// about queued projects one at a time are the dialog's security guards; they have no plan case.
//
// Rendered with Testing Library over the real trust store: a prompt is queued as `requestTrust`
// queues it, and its `resolve` is what the opening code waits on. Only the preload bridge
// (`window.electronAPI`) is faked.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'

// Logging is a boundary (profile): the store logs a trust list it can't save.
vi.mock(import('../lib/logger'), () => ({
  default: { info: vi.fn<() => void>(), warn: vi.fn<() => void>(), error: vi.fn<() => void>(), debug: vi.fn<() => void>() } as never,
}))

import type { RuntimeConnection } from '../../shared/types'
import { COOPERATE_THEMES, textToken, tokenContrast } from '../../test/themeContrast'
import { trustPromptDisplay, useWorkspaceTrustStore } from '../stores/workspaceTrustStore'
import { WorkspaceTrustDialog } from './WorkspaceTrustDialog'

type Api = Window['electronAPI']
const initialTrust = useWorkspaceTrustStore.getState()
const locator = 'cooperate-runtime://srv_abc123/fixture/local-account/cooperate-remote-test'
const server: RuntimeConnection = { kind: 'server', runtimeId: 'srv_abc123', host: '192.0.2.108', user: 'fixture-user', remotePath: '/fixture/local-account/cooperate-remote-test' }
let api: { projectTrustSet: ReturnType<typeof vi.fn<Api['projectTrustSet']>> }

/** Queue a trust question the way `requestTrust` does; returns what the opener is told. */
function ask(loc: string, connection?: RuntimeConnection) {
  const resolve = vi.fn<(trusted: boolean) => void>()
  const display = trustPromptDisplay(loc, connection)
  useWorkspaceTrustStore.setState(s => ({ queue: [...s.queue, { locator: loc, ...(display ? { display } : {}), resolve }] }))
  return resolve
}

beforeEach(() => {
  api = { projectTrustSet: vi.fn<Api['projectTrustSet']>(async (loc, trusted) => (trusted ? [loc] : [])) }
  vi.stubGlobal('electronAPI', api)
})

afterEach(() => {
  useWorkspaceTrustStore.setState(initialTrust, true)
})

test('"Trust and open" opens the project and remembers it', async () => {
  const user = userEvent.setup()
  const opened = ask('/Users/me/projects/site')
  render(<WorkspaceTrustDialog />)

  await user.click(screen.getByRole('button', { name: 'Trust and open' }))

  expect(opened).toHaveBeenCalledExactlyOnceWith(true)
  expect(api.projectTrustSet).toHaveBeenCalledExactlyOnceWith('/Users/me/projects/site', true)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('"Don\'t open" leaves the project closed and remembers nothing', async () => {
  const user = userEvent.setup()
  const opened = ask('/Users/me/projects/site')
  render(<WorkspaceTrustDialog />)

  await user.click(screen.getByRole('button', { name: "Don't open" }))

  expect(opened).toHaveBeenCalledExactlyOnceWith(false)
  expect(api.projectTrustSet).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('Escape declines rather than dismisses', async () => {
  const user = userEvent.setup()
  const opened = ask('/Users/me/projects/site')
  render(<WorkspaceTrustDialog />)

  await user.keyboard('{Escape}')

  expect(opened).toHaveBeenCalledExactlyOnceWith(false)
  expect(api.projectTrustSet).not.toHaveBeenCalled()
})

test('"Don\'t open" holds the focus, so a stray Enter declines', async () => {
  const user = userEvent.setup()
  const opened = ask('/Users/me/projects/site')
  render(<WorkspaceTrustDialog />)

  expect(screen.getByRole('button', { name: "Don't open" })).toHaveFocus()
  await user.keyboard('{Enter}')

  expect(opened).toHaveBeenCalledExactlyOnceWith(false)
})

test('asks about queued projects one at a time', async () => {
  const user = userEvent.setup()
  ask('/Users/me/projects/first')
  const second = ask('/Users/me/projects/second')
  render(<WorkspaceTrustDialog />)

  expect(screen.getByText('/Users/me/projects/first')).toBeVisible()
  await user.click(screen.getByRole('button', { name: "Don't open" }))

  await expect(screen.findByText('/Users/me/projects/second')).resolves.toBeVisible()
  expect(second).not.toHaveBeenCalled()
})

// Requirement: REQ-003: When a remote folder awaits trust, the dialog shall show the server label and the folder's path as two separate lines, the body shall end "Opening it can run its code on this server.", and the dialog shall not contain a cooperate-runtime:// address or a runtime id.
describe('T-I-23.1.01 a remote folder: the server and the path on two lines, the body says "on this server", never the locator', () => {
  it('shows the server and the path as two lines, the body ending "on this server."', () => {
    ask(locator, server)
    render(<WorkspaceTrustDialog />)

    const dialog = screen.getByRole('dialog', { name: 'Do you trust this project?' })
    expect(screen.getByText('fixture-user@192.0.2.108')).toBeVisible()
    expect(screen.getByText('/fixture/local-account/cooperate-remote-test')).toBeVisible()
    expect(dialog).toHaveTextContent('Opening it can run its code on this server.')
    expect(dialog).not.toHaveTextContent('on your machine')
    expect(dialog).not.toHaveTextContent(/cooperate-runtime:\/\/|srv_/)
  })

  it('shows a user-less alias alone', () => {
    ask(locator, { kind: 'server', runtimeId: 'srv_abc123', host: 'test-laptop', user: '', remotePath: '/p' })
    render(<WorkspaceTrustDialog />)

    expect(screen.getByText('test-laptop')).toBeVisible()
    // The path comes from the locator, not the connection's remotePath.
    expect(screen.getByText('/fixture/local-account/cooperate-remote-test')).toBeVisible()
  })

  it('shows a WSL distro and its path', () => {
    ask('cooperate-runtime://srv_w/home/me/proj', { kind: 'wsl', runtimeId: 'srv_w', distro: 'Ubuntu-24.04', distroPath: '/home/me/proj' })
    render(<WorkspaceTrustDialog />)

    expect(screen.getByText('Ubuntu-24.04')).toBeVisible()
    expect(screen.getByText('/home/me/proj')).toBeVisible()
  })

  it('shows the path parsed from the locator when a saved snapshot has no connection, never the locator', () => {
    ask(locator)
    render(<WorkspaceTrustDialog />)

    const dialog = screen.getByRole('dialog', { name: 'Do you trust this project?' })
    expect(screen.getByText('/fixture/local-account/cooperate-remote-test')).toBeVisible()
    expect(dialog).toHaveTextContent('on this server.')
    expect(dialog).not.toHaveTextContent(/cooperate-runtime:\/\/|srv_/)
  })
})

// Requirement: REQ-003: When a local folder awaits trust, the trust dialog shall show the folder path and the "…on your machine." body, unchanged.
test('T-I-23.1.02 a local folder: the path alone and the "on your machine." body, unchanged', () => {
  ask('/fixture/local-account/projects/site')
  render(<WorkspaceTrustDialog />)

  const dialog = screen.getByRole('dialog', { name: 'Do you trust this project?' })
  expect(screen.getByText('/fixture/local-account/projects/site')).toBeVisible()
  expect(dialog).toHaveTextContent('Opening it can run its code on your machine.')
  expect(dialog).not.toHaveTextContent('on this server')
})

// The redline check reads class tokens on the well and the icons, which no query reaches (finding
// UNIT-017: design-spec-verify's layer, not a unit test's).
/* eslint-disable testing-library/no-node-access -- the redline check reads the well and the icons' class tokens */
// Requirement: DGAP-039: The trust dialog's remote folder line and local path, on the location box's surface-5 well, shall read at least 4.5 : 1 in cooperate-light and cooperate-dark, and the server and folder icons shall stay text-muted.
test('T-I-23.2.51 the path reads at least 4.5 : 1 on the location well in cooperate-light and cooperate-dark; the icons stay muted', () => {
  ask(locator, server)
  ask('/fixture/local-account/projects/site')
  const { rerender } = render(<WorkspaceTrustDialog />)
  const remoteFolder = screen.getByText('/fixture/local-account/cooperate-remote-test')
  const remoteWell = remoteFolder.closest('.bg-surface-5')
  const remoteTone = textToken(remoteFolder.parentElement!)
  const icons = remoteWell!.querySelectorAll('svg')

  useWorkspaceTrustStore.setState(s => ({ queue: s.queue.slice(1) }))
  rerender(<WorkspaceTrustDialog />)
  const localPath = screen.getByText('/fixture/local-account/projects/site')
  const localTone = textToken(localPath)

  expect(remoteWell).not.toBeNull()
  expect([...icons].map(icon => textToken(icon))).toStrictEqual(['text-muted', 'text-muted'])
  expect(localPath.closest('.bg-surface-5')).not.toBeNull()
  expect(COOPERATE_THEMES.flatMap(theme => [remoteTone, localTone].map(tone => tokenContrast(theme, tone, { surface: 'surface-5' }) >= 4.5)))
    .toStrictEqual([true, true, true, true])
})
/* eslint-enable testing-library/no-node-access */
