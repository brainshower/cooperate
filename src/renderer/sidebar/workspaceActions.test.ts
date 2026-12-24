// @vitest-environment jsdom
// Workspace actions — configuration, action order, and server capabilities.
// Test Plans: navigation-consolidation §4.2, settings-reorg §4.4.1, remote-connection §4.3.3, remote-connection §4.4.5, always-on-server §4.1.5
// NO-TRACE: Server capability variants supplement the traced action cases.
import { afterEach, expect, vi, test } from 'vitest'

vi.mock('../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import type { WorkspaceState } from '../../shared/types'
import { useUIStore } from '../stores/uiStore'
import { currentWorkspaceActions, runWorkspaceAction } from './workspaceActions'

const workspace = (id: string) => ({
  id, name: id, color: '', rootPath: `/tmp/${id}`, panels: {}, worktrees: [],
}) as unknown as WorkspaceState
const state = { paused: false, hasWindows: false, otherWindows: false }

afterEach(() => useUIStore.setState({ showSettings: false, settingsTarget: null }))

// Requirement: REQ-013: The workspace menu shall lead with Workspace configuration, Rename and Change color.
test('T-U-001 configuration comes first in the workspace menu', () => {
  const actions = currentWorkspaceActions(workspace('project'), state)
  expect(actions.slice(0, 3).map(action => action?.label)).toStrictEqual([
    'Workspace Configuration', 'Rename', 'Change color',
  ])
})

// Requirement: REQ-030: The workspace menu shall configure the workspace it names.
test('T-U-027 the workspace menu offers Workspace Configuration for the named workspace', async () => {
  const current = workspace('current')
  const entry = currentWorkspaceActions(current, state).find(item => item?.id === 'configuration')
  expect(entry).toEqual({ id: 'configuration', label: 'Workspace Configuration', enabled: true })
  await runWorkspaceAction('configuration', current, vi.fn())
  expect(useUIStore.getState().settingsTarget).toEqual({ screen: 'workspace', workspaceId: 'current' })

  useUIStore.setState({ showSettings: false, settingsTarget: null })
  const row = workspace('other-row')
  const rowEntry = currentWorkspaceActions(row, state).find(item => item?.id === 'configuration')
  expect(rowEntry).toStrictEqual({ id: 'configuration', label: 'Workspace Configuration', enabled: true })
  await runWorkspaceAction(rowEntry!.id, row, vi.fn())
  expect(useUIStore.getState()).toMatchObject({
    showSettings: true,
    settingsTarget: { screen: 'workspace', workspaceId: 'other-row' },
  })
})

// Phase 23 sub-phase 1, REQ-007 / REQ-021: the Server section of the
// current-workspace menu (Frontend Build Spec C-3, C-5, C-10).
import type { RuntimeServerInfo, RuntimeStatus } from '../../shared/types'
import { reportServerAction, serverSection, updateRunningText } from './workspaceActions'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'

const connection = { kind: 'server' as const, runtimeId: 'srv_1', host: '192.0.2.108', user: 'fixture-user', remotePath: '/fixture/local-account/proj' }
const remote = (runtime: RuntimeStatus) => ({ ...workspace('remote'), connection, runtime }) as unknown as WorkspaceState
const info = (extra: Partial<RuntimeServerInfo> = {}): RuntimeServerInfo => ({ setUpCopy: false, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true, ...extra })
const ids = (ws: WorkspaceState) => serverSection(ws)?.items.map(item => item.id)
// Always-On Server REQ-004 AC3 (Build Spec C-4): first in every SSH server's section.
const ADD_ADDRESS = { id: 'server-add-address', label: 'Add an address…' }

// Requirement: REQ-007: The workspace menu shall offer removal for a copied server program.
test('T-U-23.1.14 a copied server program: a Server section headed with the server label holds Remove', () => {
  const section = serverSection(remote({ phase: 'connected', server: info({ setUpCopy: true, serverRelease: '0.1.0-dev.18' }) }))
  expect(section).toEqual({ label: 'fixture-user@192.0.2.108', items: [ADD_ADDRESS, { id: 'server-remove', label: 'Remove CoOperate from this server…' }] })
  // Remove is offered whatever the phase: Remove fixes a broken copy too.
  expect(ids(remote({ phase: 'incompatible', server: info({ setUpCopy: true }) }))).toEqual(['server-add-address', 'server-remove'])
})

// Covers: T-U-23.1.14
// Requirement: REQ-007: The workspace menu shall only offer server removal when a copy is available.
test('no copy and no note: a server workspace\'s section holds only Add an address; a local workspace: never one', () => {
  expect(ids(remote({ phase: 'connected', server: info({ serverRelease: '0.1.0-dev.18' }) }))).toEqual(['server-add-address'])
  expect(ids(remote({ phase: 'connected' }))).toEqual(['server-add-address'])
  expect(ids(remote({ phase: 'reconnecting' }))).toEqual(['server-add-address'])
  expect(serverSection(workspace('local'))).toBeNull()
  expect(serverSection({ ...workspace('local'), connection: { kind: 'local' } } as unknown as WorkspaceState)).toBeNull()
})

// Requirement: REQ-021: The workspace menu shall offer updates for an older compatible server release.
test('T-U-23.1.38 older server, same processor: the note and Update', () => {
  const section = serverSection(remote({ phase: 'connected', server: info({ serverRelease: '0.1.0-dev.17' }) }))!
  expect(section.note).toBe('This server has CoOperate 0.1.0-dev.17. This computer has 0.1.0-dev.18.')
  expect(section.items).toEqual([ADD_ADDRESS, { id: 'server-update', label: 'Update CoOperate on this server…' }])
  // With a copy too, Update comes before Remove.
  expect(ids(remote({ phase: 'connected', server: info({ serverRelease: '0.1.0-dev.17', setUpCopy: true }) }))).toEqual(['server-add-address', 'server-update', 'server-remove'])
})

// Covers: T-U-23.2.07
// Requirement: REQ-005: When a joined server uses an older compatible release, the workspace menu shall show the release note.
test('a joined server app shows its release note and offers Add an address', () => {
  // What a join reports (joinTransport.ts serverInfo): nothing was copied there, nothing can be.
  const joined = info({ joined: true, setUpCopy: false, processorsMatch: false, canSupply: false })
  const section = serverSection(remote({ phase: 'connected', server: { ...joined, serverRelease: '0.1.0-dev.17' } }))!
  expect(section.note).toBe('This server has CoOperate 0.1.0-dev.17. This computer has 0.1.0-dev.18.')
  expect(section.items).toEqual([ADD_ADDRESS])
  expect(serverSection(remote({ phase: 'connected', server: { ...joined, serverRelease: '0.1.0-dev.18' } }))).toEqual({ label: 'fixture-user@192.0.2.108', items: [ADD_ADDRESS] })
  expect(ids(remote({ phase: 'notRunning', server: joined }))).toEqual(['server-add-address'])
  // Never for WSL: one distro, one address.
  const wsl = { ...workspace('wsl'), connection: { kind: 'wsl', runtimeId: 'wsl_1', distro: 'Ubuntu', distroPath: '/home/m' }, runtime: { phase: 'connected', server: joined } } as unknown as WorkspaceState
  expect(serverSection(wsl)).toBeNull()
})

// Covers: T-U-23.1.38
// Requirement: REQ-021: The workspace menu shall compare release versions numerically.
test('releases compare by number, not as text (dev.9 is older than dev.18)', () => {
  expect(ids(remote({ phase: 'connected', server: info({ serverRelease: '0.1.0-dev.9' }) }))).toEqual(['server-add-address', 'server-update'])
})

// Covers: T-U-23.1.38
// Requirement: REQ-021: The workspace menu shall offer an update only for a compatible processor.
test('processors differ: the note without Update', () => {
  const section = serverSection(remote({ phase: 'connected', server: info({ serverRelease: '0.1.0-dev.17', processorsMatch: false, canSupply: false }) }))!
  expect(section.note).toBe('This server has CoOperate 0.1.0-dev.17. This computer has 0.1.0-dev.18.')
  expect(section.items).toEqual([ADD_ADDRESS])
})

// Covers: T-U-23.1.38
// Requirement: REQ-021: The workspace menu shall report a newer server release.
test('server newer: the this-computer note with no action; same release: no note', () => {
  const newer = serverSection(remote({ phase: 'connected', server: info({ serverRelease: '0.1.0-dev.19' }) }))!
  expect(newer.note).toBe('CoOperate on this computer has an update. This server has 0.1.0-dev.19.')
  expect(newer.items).toEqual([ADD_ADDRESS])
  expect(serverSection(remote({ phase: 'connected', server: info({ serverRelease: '0.1.0-dev.18' }) }))?.note).toBeUndefined()
})

// Covers: T-U-23.1.38
// Requirement: REQ-021: The workspace menu shall show a release note for a connected workspace with a release mismatch.
test('no note unless connected (the card explains a mismatch), and none without a release', () => {
  expect(serverSection(remote({ phase: 'incompatible', server: info({ serverRelease: '0.1.0-dev.12' }) }))?.note).toBeUndefined()
  expect(serverSection(remote({ phase: 'reconnecting', server: info({ serverRelease: '0.1.0-dev.12' }) }))?.note).toBeUndefined()
  expect(serverSection(remote({ phase: 'connected', server: info() }))?.note).toBeUndefined()
})

// Covers: T-I-23.1.21
// Requirement: REQ-021: The update confirmation shall count both running terminals and agent chats.
test('the Update confirmation names what is running, pluralized; one kind when the other is zero', () => {
  expect(updateRunningText({ terminals: 2, agentChats: 1 })).toBe('2 terminals and 1 agent chat are running on this server. They stop when it reconnects.')
  expect(updateRunningText({ terminals: 1, agentChats: 3 })).toBe('1 terminal and 3 agent chats are running on this server. They stop when it reconnects.')
  expect(updateRunningText({ terminals: 2, agentChats: 0 })).toBe('2 terminals are running on this server. They stop when it reconnects.')
  expect(updateRunningText({ terminals: 0, agentChats: 1 })).toBe('1 agent chat is running on this server. It stops when the server reconnects.')
  expect(updateRunningText({ terminals: 0, agentChats: 0 })).toBeNull()
})

// Covers: T-U-23.1.17
// Requirement: REQ-007: If the server cannot be reached, the workspace menu shall say that nothing was removed.
test('an unreachable server shows a notice about the operation that failed', () => {
  useTransientNoticeStore.setState({ notice: null })
  reportServerAction({ ok: true, runtimeIds: ['srv_1'] }, 'fixture-user@192.0.2.108', 'remove')
  reportServerAction({ ok: false, reason: 'failed', error: 'boom' }, 'fixture-user@192.0.2.108', 'remove')
  expect(useTransientNoticeStore.getState().notice).toBeNull()
  reportServerAction({ ok: false, reason: 'unreachable', error: 'timed out' }, 'fixture-user@192.0.2.108', 'remove')
  expect(useTransientNoticeStore.getState().notice).toMatchObject({
    state: 'error', lead: "Couldn't reach fixture-user@192.0.2.108", what: 'Nothing was removed.',
    text: "Couldn't reach fixture-user@192.0.2.108. Nothing was removed.",
  })
  reportServerAction({ ok: false, reason: 'unreachable', error: 'timed out' }, 'Ubuntu', 'update')
  expect(useTransientNoticeStore.getState().notice).toMatchObject({ lead: "Couldn't reach Ubuntu", what: 'Nothing was updated.' })
})

// Covers: T-U-23.1.17
// Requirement: REQ-007: If a removal stops after reaching the server, the workspace menu shall report the server error.
test('a server reached whose removal stops part-way: its own notice with the reason, never "Nothing was removed."', () => {
  useTransientNoticeStore.setState({ notice: null })
  const detail = "rm: cannot remove '/fixture/remote-account/.cooperate/runtime/0.1.0/linux-x64': Permission denied"
  reportServerAction({ ok: false, reason: 'failed', error: `The server reported: ${detail}`, errorRef: { key: 'workspace:runtime.errors.removeFailed', params: { detail } } }, 'fixture-user@192.0.2.108', 'remove')
  const notice = useTransientNoticeStore.getState().notice
  expect(notice).toMatchObject({ state: 'error', lead: "Couldn't remove CoOperate from fixture-user@192.0.2.108", what: `The server reported: ${detail}`,
    text: `Couldn't remove CoOperate from fixture-user@192.0.2.108. The server reported: ${detail}`,
  })
  expect(notice?.text).not.toContain('Nothing was removed')
})
