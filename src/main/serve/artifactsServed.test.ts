// The artifacts of a joined screen's workspace, served by the server's CoOperate
// (Remote Works Like Local, phase 23 sub-phase 4, REQ-003 AC2, AC3, AC5, AC7; Spec §7.2).
// Test Plan: remote-works-like-local §4.1.3
//
// T-U-23.4.05: the `artifacts` service with a hand-made artifact source: each served
// handler answers for the screen's own workspace, with paths and chat ids put in the
// server's terms and the view's file put in the screen's; every change is refused when
// the screen isn't in control (reads still answer); the change event goes to the
// screens of that workspace only.
// T-I-23.4.02: the service over the REAL artifact service and a temporary folder (as
// artifactService.test.ts): the page a screen's viewer renders comes from the server's
// folder. The viewer's frame (artifactFrameProtocol.ts) serves only CoOperate's own frame
// files; the page itself travels in the view's ready text, so that is what is checked,
// with the file named in the screen's terms.
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ workspaces: new Map<string, { id: string; rootPath: string }>() }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, clipboard: { writeText: vi.fn() }, dialog: {}, ipcMain: { handle: vi.fn(), on: vi.fn() }, nativeTheme: { shouldUseDarkColors: true } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../settingsFile', () => ({ getAllSettings: () => ({}) }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: (id: string) => h.workspaces.get(id), listWorkspaces: () => [...h.workspaces.values()], setWorkspaceArtifactLifecycle: vi.fn() }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn(), getActiveMainWindow: () => undefined, onWindowClosed: vi.fn(), getWindow: () => undefined, sendToWindow: vi.fn(), windowFromEvent: () => undefined }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [] }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => undefined } }))
vi.mock('../artifacts/artifactFrameProtocol', () => ({ artifactFrameDir: () => '' }))
vi.mock('../artifacts/artifactScreenshot', () => ({ renderArtifactScreenshot: vi.fn() }))

import { createArtifactsService, type ServedArtifacts } from './artifactsServed'
import { makeTestTemp } from '../../test/testTempFolder'

const OWN = { id: 'ws-server', rootPath: '/home/sam/website-redesign' }

function source(): ServedArtifacts & { calls: Array<[string, ...unknown[]]>; emit(change: { workspaceId: string; id: string }): void } {
  const calls: Array<[string, ...unknown[]]> = []
  const listeners = new Set<(change: { workspaceId: string; id: string }) => void>()
  const record = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); return { ok: true } }
  return {
    calls,
    emit: change => { for (const listener of listeners) listener(change) },
    list: async workspaceId => { calls.push(['list', workspaceId]); return [{ id: 'art_aaaaaa', label: 'Launch plan' }] },
    view: async (workspaceId, artifactId) => { calls.push(['view', workspaceId, artifactId]); return { ok: true, artifact: { id: artifactId, filePath: `${OWN.rootPath}/.cooperate/artifacts/launch-plan/artifact.jsx` } } },
    rename: record('rename'), relocate: record('relocate'), remove: record('remove'), setCreatorChat: record('setCreatorChat'), sendChanges: record('sendChanges'),
    setSize: async (...args: unknown[]) => { calls.push(['setSize', ...args]) },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

describe('T-U-23.4.05 the served artifact service', () => {
  it('answers each handler for the screen\'s own workspace, in the server\'s terms, and gives the view\'s file in the screen\'s', async () => {
    const artifacts = source()
    const service = createArtifactsService({ artifacts, here: async () => OWN, mayChange: () => true, screenFolder: '~/website-redesign' })
    await expect(service.call('list', [])).resolves.toStrictEqual([{ id: 'art_aaaaaa', label: 'Launch plan' }])
    await expect(service.call('view', ['art_aaaaaa'])).resolves.toStrictEqual({ ok: true, artifact: { id: 'art_aaaaaa', filePath: '~/website-redesign/.cooperate/artifacts/launch-plan/artifact.jsx' } })
    await service.call('rename', ['art_aaaaaa', 'Launch plan, final'])
    await service.call('relocate', ['art_aaaaaa', '~/website-redesign/plans'])
    await service.call('delete', ['art_aaaaaa'])
    await service.call('setCreatorChat', ['art_aaaaaa', 'cate-agent:ws-screen:cate-direct:chat-1'])
    await service.call('sendChanges', ['art_aaaaaa', { baseline: { agreed: false }, data: { agreed: true }, note: 'Ticked' }])
    await service.call('setSize', ['art_aaaaaa', { width: 640, height: 480 }])
    expect(artifacts.calls).toStrictEqual([
      ['list', OWN.id],
      ['view', OWN.id, 'art_aaaaaa'],
      ['rename', OWN.id, 'art_aaaaaa', 'Launch plan, final'],
      ['relocate', OWN.id, 'art_aaaaaa', `${OWN.rootPath}/plans`],
      ['remove', OWN.id, 'art_aaaaaa'],
      ['setCreatorChat', OWN.id, 'art_aaaaaa', `cate-agent:${OWN.id}:cate-direct:chat-1`],
      ['sendChanges', OWN.id, 'art_aaaaaa', { baseline: { agreed: false }, data: { agreed: true }, note: 'Ticked' }],
      ['setSize', OWN.id, 'art_aaaaaa', { width: 640, height: 480 }],
    ])
  })

  it('refuses every change from a screen not in control, and nothing reaches the artifacts; the list and a view still answer', async () => {
    const artifacts = source()
    const service = createArtifactsService({ artifacts, here: async () => OWN, mayChange: () => false, screenFolder: OWN.rootPath })
    for (const [method, args] of [
      ['rename', ['art_aaaaaa', 'x']], ['relocate', ['art_aaaaaa', '/home/sam/website-redesign/plans']], ['delete', ['art_aaaaaa']],
      ['setCreatorChat', ['art_aaaaaa', null]], ['sendChanges', ['art_aaaaaa', {}]], ['setSize', ['art_aaaaaa', { width: 1, height: 1 }]],
    ] as const) {
      await expect(service.call(method, [...args])).rejects.toMatchObject({ code: 'not-in-control' })
    }
    expect(artifacts.calls).toStrictEqual([])
    await service.call('list', [])
    await service.call('view', ['art_aaaaaa'])
    expect(artifacts.calls.map(call => call[0])).toStrictEqual(['list', 'view'])
  })

  it('ignores a size that isn\'t two numbers, and refuses a method it doesn\'t know', async () => {
    const artifacts = source()
    const service = createArtifactsService({ artifacts, here: async () => OWN, mayChange: () => true, screenFolder: OWN.rootPath })
    await expect(service.call('setSize', ['art_aaaaaa', { width: 'wide', height: 2 }])).resolves.toBeNull()
    expect(artifacts.calls).toStrictEqual([])
    await expect(service.call('exportEverything', [])).rejects.toMatchObject({ code: 'unknown' })
  })

  it('sends the change event to the screens of the workspace only, and stops when the screen leaves', async () => {
    const artifacts = source()
    const mine: unknown[] = []
    const stop = createArtifactsService({ artifacts, here: async () => OWN, mayChange: () => true, screenFolder: OWN.rootPath }).subscribe(change => mine.push(change))
    await Promise.resolve()
    artifacts.emit({ workspaceId: 'ws-other', id: 'art_bbbbbb' })
    artifacts.emit({ workspaceId: OWN.id, id: 'art_aaaaaa' })
    expect(mine).toStrictEqual([{ workspaceId: OWN.id, id: 'art_aaaaaa' }])
    stop()
    artifacts.emit({ workspaceId: OWN.id, id: 'art_aaaaaa' })
    expect(mine).toHaveLength(1)
  })
})

describe('T-I-23.4.02 a screen\'s viewer gets its page from the server\'s folder', () => {
  let root = ''
  beforeEach(async () => {
    root = await fs.realpath(makeTestTemp('artifacts-served-'))
    h.workspaces.set(OWN.id, { id: OWN.id, rootPath: root })
  })
  afterEach(async () => {
    const { closeWorkspaceArtifacts } = await import('../artifacts/artifactService')
    await closeWorkspaceArtifacts(OWN.id)
    h.workspaces.clear()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('the list, the page and a rename go through the server\'s real artifacts; the file is named in the screen\'s terms', async () => {
    const service = await import('../artifacts/artifactService')
    const created = await service.runArtifactHostOperation(OWN.id, { actorId: 'actor-agent', chat: true }, 'create', { label: 'Launch plan' }) as { id: string }
    const store = await service.getWorkspaceArtifacts(OWN.id)
    await fs.writeFile(store.filePath(created.id), 'export default function A() { return <h1>From the server</h1> }\n')
    await service.runArtifactHostOperation(OWN.id, { actorId: 'actor-agent', chat: true }, 'show', { artifact: created.id })
    const artifacts: ServedArtifacts = {
      list: id => service.listArtifacts(id), view: (id, artifactId) => service.artifactView(id, artifactId),
      rename: (id, artifactId, label) => service.renameArtifact(id, artifactId, label), relocate: (id, artifactId, to) => service.relocateArtifact(id, artifactId, to),
      remove: (id, artifactId) => service.deleteArtifact(id, artifactId), setCreatorChat: (id, artifactId, actor) => service.setArtifactCreatorChat(id, artifactId, actor),
      sendChanges: (id, artifactId, input) => service.sendChanges(id, artifactId, input as never), setSize: (id, artifactId, size) => service.setArtifactSize(id, artifactId, size),
      subscribe: listener => service.subscribeArtifactChanged(listener as never),
    }
    const screen = createArtifactsService({ artifacts, here: async () => ({ id: OWN.id, rootPath: root }), mayChange: () => true, screenFolder: '/Volumes/Work/website-redesign' })

    expect((await screen.call('list', []) as Array<{ id: string; label: string }>).map(item => [item.id, item.label])).toStrictEqual([[created.id, 'Launch plan']])
    const view = await screen.call('view', [created.id]) as { ok: true; artifact: { filePath: string; ready: { text: string } | null } }
    expect(view.ok).toBe(true)
    expect(view.artifact.ready?.text).toContain('From the server')
    expect(view.artifact.filePath).toBe(`/Volumes/Work/website-redesign/${path.relative(root, store.filePath(created.id))}`)
    await expect(screen.call('rename', [created.id, 'Launch plan, final'])).resolves.toMatchObject({ ok: true })
    expect((await service.listArtifacts(OWN.id)).map(item => item.label)).toStrictEqual(['Launch plan, final'])
  })
})
