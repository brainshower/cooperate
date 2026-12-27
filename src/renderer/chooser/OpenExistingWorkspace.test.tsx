// Open existing workspace — chooser navigation, folder checks and opening through the Electron bridge.
// Test Plan: open-existing-workspace §1
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ChooserSurface } from './ChooserSurface'
import { useChooserStore } from './chooserStore'

type Api = Window['electronAPI']
const button = (name: string) => screen.getByRole('button', { name })
const original = useChooserStore.getState()
afterEach(() => { useChooserStore.setState(original, true) })

function setup() {
  const api = {
    runtimeSshHosts: vi.fn<Api['runtimeSshHosts']>().mockResolvedValue([]),
    onServerSignInState: vi.fn<Api['onServerSignInState']>().mockReturnValue(() => {}),
    chooserData: vi.fn<Api['chooserData']>().mockResolvedValue({
      history: [{ name: 'Other', rootPath: '/other', lastOpened: 1, canvases: [] }],
      sessions: [], open: [], servers: [{ id: 'srv', label: 'studio', workspaces: [] }],
    }),
    workspacesOpen: vi.fn<Api['workspacesOpen']>().mockResolvedValue({ plan: null, failures: [], newWindows: 1 }),
    openFolderDialog: vi.fn<Api['openFolderDialog']>().mockResolvedValue('/projects/site'),
    chooserLocalFolder: vi.fn<Api['chooserLocalFolder']>().mockResolvedValue({ ok: true, hasWorkspace: true }),
    chooserMakeLocalWorkspace: vi.fn<Api['chooserMakeLocalWorkspace']>(),
    chooserServerFolders: vi.fn<Api['chooserServerFolders']>(),
  }
  vi.stubGlobal('electronAPI', api)
  useChooserStore.getState().show('mid-session')
  return { api, user: userEvent.setup() }
}

async function chooseServerFolder(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Open existing workspace…' }))
  await user.click(button('Where This computer'))
  await user.click(screen.getByRole('menuitemradio', { name: 'studio' }))
  await user.click(button('Choose…'))
  await user.click(await screen.findByRole('option', { name: 'site' }))
  await user.click(button('Choose'))
}

// Requirement: REQ-002: When a second native selection is cancelled, the chooser shall open only the retained folder in the chosen window.
test('T-I-23.4.90 cancelling a second selection preserves the local workspace and destination', async () => {
  const { api, user } = setup()
  api.openFolderDialog.mockResolvedValueOnce('/projects/site').mockResolvedValueOnce(null)
  render(<ChooserSurface mode="mid-session" />)
  const existing = await screen.findByRole('button', { name: 'Open existing workspace…' })
  expect(screen.queryByRole('radio', { name: 'New window' })).toBeNull()
  await user.click(existing)
  expect(button('Open workspace')).toBeDisabled()
  await user.click(button('Choose…'))
  await user.click(button('Choose…'))

  expect(screen.getByRole('status')).toHaveTextContent('Workspace found')
  await user.click(button('Open workspace'))
  expect(api.workspacesOpen).toHaveBeenCalledExactlyOnceWith({
    entries: [{ kind: 'history', rootPath: '/projects/site' }], target: 'new-window',
  })
  expect(api.chooserMakeLocalWorkspace).not.toHaveBeenCalled()
})

// Requirement: REQ-001: When a person goes back from browsing, the list shall retain their changed selection.
test('T-I-23.4.91 Back restores a manually selected history row', async () => {
  const { user } = setup()
  render(<ChooserSurface mode="mid-session" />)
  await user.click(await screen.findByRole('option', { name: /Other/ }))
  await user.click(button('Open existing workspace…'))
  await user.click(button('Back'))

  expect(button('Open 1 workspace')).toBeEnabled()
})

// Requirement: REQ-005: If local verification fails, the chooser shall block opening and creation until a successful retry.
test('T-I-23.4.92 a rejected check offers retry without offering creation', async () => {
  const { api, user } = setup()
  api.chooserLocalFolder.mockRejectedValueOnce(new Error('offline'))
  render(<ChooserSurface mode="mid-session" />)
  await user.click(await screen.findByRole('button', { name: 'Open existing workspace…' }))
  await user.click(button('Choose…'))

  expect(screen.getByRole('alert')).toBeVisible()
  expect(button('Open workspace')).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Create workspace here…' })).not.toBeInTheDocument()
  await user.click(button('Try again'))
  expect(button('Open workspace')).toBeEnabled()
  expect(api.openFolderDialog).toHaveBeenCalledExactlyOnceWith()
})

const listing = {
  home: '/work',
  folders: [{ name: 'site', path: '/work/site', hasWorkspace: false }],
}

// Requirement: REQ-005: If verification fails after listing, the chooser shall require a fresh successful result before offering any action.
test('T-I-23.4.93 a dropped server check blocks creation and retry finds a saved workspace', async () => {
  const { api, user } = setup()
  api.chooserServerFolders.mockImplementation(async (_, ask) =>
    ask.op === 'check' ? { ok: false, reason: 'unreachable' } : { ok: true, ...listing })
  render(<ChooserSurface mode="mid-session" />)
  await chooseServerFolder(user)

  expect(screen.getByRole('alert')).toHaveTextContent("Can't reach studio.")
  expect(button('Open workspace')).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Create workspace here…' })).not.toBeInTheDocument()
  api.chooserServerFolders.mockResolvedValue({ ok: true, hasWorkspace: true })
  await user.click(button('Try again'))
  expect(button('Open workspace')).toBeEnabled()
  expect(api.chooserServerFolders).toHaveBeenLastCalledWith('srv', { op: 'check', folder: '/work/site' })
})

// Requirement: REQ-004: When creation is offered for an ordinary server folder, the handoff shall preserve the selection without creating on Escape.
test('T-I-23.4.94 Escape reverses the server creation handoff without writing', async () => {
  const { api, user } = setup()
  api.chooserServerFolders.mockResolvedValue({ ok: true, ...listing, hasWorkspace: false })
  render(<ChooserSurface mode="mid-session" />)
  await chooseServerFolder(user)
  expect(button('Open workspace')).toBeDisabled()
  await user.click(button('Create workspace here…'))
  expect(button('Create workspace')).toBeEnabled()
  expect(button('Where studio')).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Folder' })).toHaveTextContent('/work/site')

  await user.keyboard('{Escape}')
  expect(button('Create workspace here…')).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Folder' })).toHaveTextContent('/work/site')
  expect(api.chooserServerFolders).not.toHaveBeenCalledWith('srv', { op: 'make-workspace', folder: '/work/site' })
})

// Requirement: REQ-003: When the location changes to a server, the chooser shall clear the previous local selection.
test('T-I-23.4.95 switching servers clears the local result', async () => {
  const { api, user } = setup()
  api.chooserServerFolders.mockResolvedValue({ ok: true, home: '/work' })
  render(<ChooserSurface mode="mid-session" />)
  await user.click(await screen.findByRole('button', { name: 'Open existing workspace…' }))
  await user.click(button('Choose…'))
  expect(button('Open workspace')).toBeEnabled()
  await user.click(button('Where This computer'))
  await user.click(screen.getByRole('menuitemradio', { name: 'studio' }))

  expect(button('Open workspace')).toBeDisabled()
  expect(screen.getByRole('textbox', { name: 'Folder' })).toHaveTextContent('No folder chosen')
})

// Requirement: REQ-003: When Add a server is cancelled, the chooser shall return to Open existing workspace.
test('T-I-23.4.96 Back from Add a server returns to opening', async () => {
  const { user } = setup()
  render(<ChooserSurface mode="mid-session" />)
  await user.click(await screen.findByRole('button', { name: 'Open existing workspace…' }))
  await user.click(button('Where This computer'))
  await user.click(screen.getByRole('menuitemradio', { name: 'Add a server…' }))
  await user.click(button('Back'))

  expect(screen.getByRole('heading', { name: 'Open existing workspace' })).toBeVisible()
})

// Requirement: REQ-005: If the saved workspace disappears before confirmation, the chooser shall stop the open request.
test('T-I-23.4.97 confirmation detects a removed workspace', async () => {
  const { api, user } = setup()
  api.chooserLocalFolder.mockResolvedValueOnce({ ok: true, hasWorkspace: true }).mockResolvedValue({ ok: true, hasWorkspace: false })
  render(<ChooserSurface mode="mid-session" />)
  await user.click(await screen.findByRole('button', { name: 'Open existing workspace…' }))
  await user.click(button('Choose…'))
  await user.click(button('Open workspace'))

  expect(button('Open workspace')).toBeDisabled()
  expect(button('Create workspace here…')).toBeVisible()
  expect(api.workspacesOpen).not.toHaveBeenCalled()
})

// Requirement: REQ-003: When the server identifies a saved workspace, the chooser shall use its saved name and server path to open it.
test('T-I-23.4.99 the server open request preserves a custom name', async () => {
  const { api, user } = setup()
  api.chooserServerFolders.mockResolvedValue({ ok: true, ...listing, hasWorkspace: true, workspaceName: 'Field notes' })
  render(<ChooserSurface mode="mid-session" />)
  await chooseServerFolder(user)
  await user.click(button('Open workspace'))

  expect(api.workspacesOpen).toHaveBeenCalledExactlyOnceWith({
    entries: [{ kind: 'server', serverId: 'srv', folder: '/work/site', name: 'Field notes' }], target: 'new-window',
  })
})
