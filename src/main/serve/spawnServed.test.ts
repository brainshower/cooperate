// Always-On Server T-I-23.2.49 (REQ-026 AC5; REQ-020 rule 4): a joined screen's Spawn
// workers dialog is answered by the server's `spawn` service. Its roles and models are the
// server's; its request starts the server's workers in the server's workspace for the
// screen's folder (never a workspace id the screen names); a screen not in control is
// refused `not-in-control` and nothing starts; the service is offered (and advertised in
// the hello) only when the server gives it.
// Test Plan: always-on-server §4.7.1
import { describe, expect, it, vi } from 'vitest'
import { createScreenServices, type ServedDeps } from './chatsServed'
import type { ServedSpawn } from './spawnServed'
import { createWorkspaceControl } from '../workspaceModel/control'
import type { HumanSpawnRequest } from '../../shared/teams'

const FOLDER = '/tmp/spawn-served-folder'
const OPTIONS = { roles: [{ name: 'researcher', description: 'Reads', host: 'terminal' as const }], models: [], defaultModel: 'fake/model-1' }
const REQUEST: HumanSpawnRequest = { workspaceId: 'laptop-ws-9', panelId: 'panel-1', count: 1,
  spec: { role: 'researcher', goal: 'Read the notes', task: 'Read them', model: 'fake/model-1', host: 'terminal' } as HumanSpawnRequest['spec'] }

function serverSpawn(): ServedSpawn & { options: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn> } {
  return {
    options: vi.fn(async () => OPTIONS),
    start: vi.fn(async () => ({ ok: true as const, workers: [{ actorId: 'agent:server-1', panelId: 'panel-w', displayName: 'researcher 1' }] })),
  }
}

function pair(spawn: ServedSpawn) {
  const control = createWorkspaceControl({ serverShows: () => false, serverName: () => 'home-mac' })
  const deps = {
    chats: { callerForPanel: () => undefined },
    control,
    spawn,
    workspaceFor: async (folder: string) => ({ id: 'server-ws', rootPath: folder }),
  } as unknown as ServedDeps
  const first = createScreenServices({ screenId: 'laptop', slot: 1, name: 'Work Laptop', kind: 'computer', folder: FOLDER }, deps)
  return { control, deps, first }
}

describe('T-I-23.2.49 a joined screen\'s Spawn workers dialog is the server\'s', () => {
  it('offers the server\'s roles and models for the screen\'s workspace here', async () => {
    const spawn = serverSpawn()
    const { first } = pair(spawn)
    expect(first.spawn).toBe(true)
    await expect(first.call('spawn', 'options', [])).resolves.toStrictEqual({ ok: true, value: OPTIONS })
    expect(spawn.options).toHaveBeenCalledWith('server-ws')
  })

  it('starts the request\'s workers here, in the server\'s workspace, whatever workspace id the screen sent', async () => {
    const spawn = serverSpawn()
    const { first } = pair(spawn)
    const answer = await first.call('spawn', 'start', [{ ...REQUEST, extra: 'dropped' }])
    expect(answer).toStrictEqual({ ok: true, value: { ok: true, workers: [{ actorId: 'agent:server-1', panelId: 'panel-w', displayName: 'researcher 1' }] } })
    expect(spawn.start).toHaveBeenCalledWith('server-ws', { workspaceId: 'server-ws', panelId: 'panel-1', count: 1, spec: REQUEST.spec })
  })

  it('refuses a screen not in control: nothing starts; the screen in control still may', async () => {
    const spawn = serverSpawn()
    const { deps, first } = pair(spawn)
    // A second screen joins and takes control (rule 1): the first watches.
    const second = createScreenServices({ screenId: 'desk', slot: 2, name: 'Desk', kind: 'computer', folder: FOLDER }, deps)
    const refused = await first.call('spawn', 'start', [REQUEST])
    expect(refused).toMatchObject({ ok: false, error: { code: 'not-in-control' } })
    expect(spawn.start).not.toHaveBeenCalled()
    // Reading the options is not a change: still answered.
    await expect(first.call('spawn', 'options', [])).resolves.toMatchObject({ ok: true })
    await expect(second.call('spawn', 'start', [REQUEST])).resolves.toMatchObject({ ok: true, value: { ok: true } })
    expect(spawn.start).toHaveBeenCalledTimes(1)
  })

  it('passes the server\'s own refusal back as its answer, and refuses any other method', async () => {
    const spawn = serverSpawn()
    spawn.start.mockResolvedValueOnce({ ok: false, code: 'no-such-role', message: 'Role not found', messageRef: { key: 'context:spawn.errors.roleNotFound' } })
    const { first } = pair(spawn)
    await expect(first.call('spawn', 'start', [REQUEST])).resolves.toStrictEqual({ ok: true,
      value: { ok: false, code: 'no-such-role', message: 'Role not found', messageRef: { key: 'context:spawn.errors.roleNotFound' } } })
    await expect(first.call('spawn', 'spawnBatch', [])).resolves.toMatchObject({ ok: false, error: { code: 'unknown' } })
  })

  it('without the server\'s spawn the service isn\'t offered, so the screen\'s hello lacks it', async () => {
    const without = createScreenServices({ screenId: 'laptop', slot: 3, name: 'Work Laptop', kind: 'computer', folder: FOLDER },
      { chats: { callerForPanel: () => undefined }, workspaceFor: async (folder: string) => ({ id: 'server-ws', rootPath: folder }) } as unknown as ServedDeps)
    expect(without.spawn).toBeUndefined()
    await expect(without.call('spawn', 'start', [REQUEST])).resolves.toMatchObject({ ok: false })
  })
})
