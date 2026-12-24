// The two ways a version becomes ready without `show` (Artifacts REQ-005.3,
// REQ-005.4), through the service the agent's turn-end signal and the editor's
// save actually call. Real store on a temp folder; windows and settings faked.
// Test Plan: remote-works-like-local §4.1.3, remote-works-like-local §4.7.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'

const { workspaces, broadcast, panels, saveDialog, openDialog, handlers, frame, lifecycle, windows } = vi.hoisted(() => ({
  // The window an IPC event came from, the windows that exist, and what was sent to them.
  windows: { sender: undefined as { id: number } | undefined, open: new Set<number>(), sent: [] as Array<[number, string, unknown]> },
  lifecycle: { current: undefined as { load: (workspaceId: string) => unknown; close: (workspaceId: string) => Promise<void> } | undefined },
  openDialog: vi.fn(),
  frame: { dir: '' },
  workspaces: new Map<string, { id: string; rootPath: string }>(), broadcast: vi.fn(),
  panels: [] as Array<{ panelId: string; workspaceId: string; type: string; artifactId?: string; ownerWindowId?: number; ownerWindowType?: string }>,
  saveDialog: vi.fn(), handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
}))
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() }, clipboard: { writeText: vi.fn() }, dialog: { showSaveDialog: saveDialog, showOpenDialog: openDialog },
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, handler) }, on: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, handler) } }, nativeTheme: { shouldUseDarkColors: true } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../settingsFile', () => ({ getAllSettings: () => ({}) }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: (id: string) => workspaces.get(id), listWorkspaces: () => [...workspaces.values()],
  setWorkspaceArtifactLifecycle: (value: typeof lifecycle.current) => { lifecycle.current = value } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: broadcast, getActiveMainWindow: () => undefined, onWindowClosed: vi.fn(),
  getWindow: (id: number) => windows.open.has(id) ? { id, webContents: { id: id * 10 }, isDestroyed: () => false, show: () => undefined, focus: () => undefined } : undefined,
  sendToWindow: (id: number, channel: string, payload: unknown) => { windows.sent.push([id, channel, payload]) }, windowFromEvent: () => windows.sender }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => panels }))
// With no window showing the workspace, the viewer goes into the layout the server app holds (recorded here).
const placed = vi.hoisted(() => [] as Array<[string, unknown]>)
vi.mock('../workspaceModel/windowless', () => ({ openViewerWithoutWindow: async (workspaceId: string, viewer: unknown) => { placed.push([workspaceId, viewer]); return { panelId: 'placed', alreadyOpen: false } } }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => undefined } }))
vi.mock('./artifactFrameProtocol', () => ({ artifactFrameDir: () => frame.dir }))
// A joined workspace's artifacts are its server's (Remote Works Like Local REQ-003): each test
// that names one gives its server's answers here; every other workspace is this app's own.
const joined = vi.hoisted(() => new Map<string, { list?(): Promise<unknown[]>; view?(id: string): Promise<unknown> }>())
const serverFiles = vi.hoisted(() => new Map<string, string>())
vi.mock('../runtime/runtimeManager', () => ({ resolveLocator: (locator: string) => ({ path: locator, runtime: { file: { readFile: async (file: string) => {
  const text = serverFiles.get(file)
  if (text === undefined) throw new Error('ENOENT')
  return text
} } } }) }))
vi.mock('../serve/joinedArtifacts', () => ({ servedArtifacts: (id: string) => joined.get(id) ?? null }))
vi.mock('./artifactScreenshot', () => ({ renderArtifactScreenshot: vi.fn(async ({ outPath, width }: { outPath: string; width: number }) => ({ path: outPath, width, height: 100, errors: [], loadFailures: [], outline: 'h1: x', timedOut: false })) }))

import {
  artifactLabels, artifactView, closeWorkspaceArtifacts, deleteArtifact, exportArtifact, getWorkspaceArtifacts, listArtifacts, noteAgentTurnSettled,
  noteUserSavedFile, pickArtifactFolder, registerArtifactHandlers, relocateArtifact, renameArtifact, runArtifactHostOperation, sendChanges, setArtifactCreatorChat, subscribeArtifactChanges,
} from './artifactService'
import { ARTIFACT_OPERATIONS } from '../../shared/artifacts'
import { resetUnsentChanges, settleUnsentChangesBeforeQuit, windowsWithUnsentChanges } from './artifactUnsentChanges'
import { EventEmitter } from 'events'
import * as channels from '../../shared/ipc-channels'
import { resetAgentDrawingForTests, windowChangeOrigin } from '../workspaceModel/agentDrawing'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

const WS = 'ws-1'
const creator = { actorId: 'actor-creator', chat: true }
const other = { actorId: 'actor-other', chat: true }
let root: string

beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('artifact-service-'))
  workspaces.set(WS, { id: WS, rootPath: root })
  panels.length = 0
  broadcast.mockClear()
  saveDialog.mockReset()
  openDialog.mockReset()
})
afterEach(async () => {
  await closeWorkspaceArtifacts(WS)
  workspaces.clear()
  await fs.rm(root, { recursive: true, force: true })
})

async function create(label: string, caller = creator): Promise<string> {
  const result = await runArtifactHostOperation(WS, caller, 'create', { label }) as { id: string }
  return result.id
}
async function write(id: string, text: string): Promise<void> {
  await fs.writeFile((await getWorkspaceArtifacts(WS)).filePath(id), text)
}
async function readyText(id: string): Promise<string | undefined> {
  return (await (await getWorkspaceArtifacts(WS)).readyText(id))?.text
}

describe('T-U-013 the end of an agent turn marks what it wrote ready', () => {
  it('marks an artifact the actor created and changed, with no show', async () => {
    const id = await create('Chart')
    await write(id, 'version one')
    await expect(readyText(id)).resolves.toBeUndefined()
    await noteAgentTurnSettled(WS, creator.actorId)
    await expect(readyText(id)).resolves.toBe('version one')
  })

  it('marks a later write in a later turn, when the actor did nothing but write the file', async () => {
    const id = await create('Chart')
    await write(id, 'version one')
    await noteAgentTurnSettled(WS, creator.actorId)
    // A new turn: the creator only writes the file (no artifact tool call at all).
    await write(id, 'version two')
    await expect(readyText(id)).resolves.toBe('version one')
    await noteAgentTurnSettled(WS, creator.actorId)
    await expect(readyText(id)).resolves.toBe('version two')
  })

  it('marks an artifact the actor worked with this turn but did not create', async () => {
    const id = await create('Chart')
    await runArtifactHostOperation(WS, other, 'show', { artifact: id })
    await write(id, 'changed by the other chat')
    await noteAgentTurnSettled(WS, other.actorId)
    await expect(readyText(id)).resolves.toBe('changed by the other chat')
  })

  it('counts a screenshot as working with the artifact', async () => {
    const id = await create('Chart')
    await noteAgentTurnSettled(WS, creator.actorId)
    await write(id, 'checked, never shown')
    await runArtifactHostOperation(WS, other, 'screenshot', { artifact: id })
    await noteAgentTurnSettled(WS, other.actorId)
    await expect(readyText(id)).resolves.toBe('checked, never shown')
  })

  it('leaves another actor\'s artifact alone', async () => {
    const id = await create('Chart')
    await write(id, 'still being written')
    await noteAgentTurnSettled(WS, other.actorId)
    await expect(readyText(id)).resolves.toBeUndefined()
  })

  it('forgets what an actor worked with once its turn has ended', async () => {
    const id = await create('Chart')
    await runArtifactHostOperation(WS, other, 'show', { artifact: id })
    await noteAgentTurnSettled(WS, other.actorId)
    // The other chat's next turn never mentions the artifact: its end changes nothing.
    await write(id, 'written by the creator, mid-turn')
    await noteAgentTurnSettled(WS, other.actorId)
    await expect(readyText(id)).resolves.not.toBe('written by the creator, mid-turn')
  })

  it('does nothing the second time, and tells viewers only when something changed', async () => {
    const id = await create('Chart')
    await write(id, 'version one')
    await noteAgentTurnSettled(WS, creator.actorId)
    const at = (await getWorkspaceArtifacts(WS)).get(id).readyAt
    broadcast.mockClear()
    await noteAgentTurnSettled(WS, creator.actorId)
    expect((await getWorkspaceArtifacts(WS)).get(id).readyAt).toBe(at)
    expect(broadcast).not.toHaveBeenCalled()
  })

  it('does not load a workspace\'s artifacts just because a turn ended there', async () => {
    workspaces.set('ws-idle', { id: 'ws-idle', rootPath: root })
    await noteAgentTurnSettled('ws-idle', creator.actorId)
    await expect(fs.stat(path.join(root, '.cooperate', 'artifacts'))).rejects.toThrow()
  })

  it('skips an artifact whose file is gone and still marks the rest', async () => {
    const gone = await create('Gone')
    const kept = await create('Kept')
    await write(kept, 'kept text')
    await fs.rm(path.dirname((await getWorkspaceArtifacts(WS)).filePath(gone)), { recursive: true })
    await expect(noteAgentTurnSettled(WS, creator.actorId)).resolves.toBeUndefined()
    await expect(readyText(kept)).resolves.toBe('kept text')
  })
})

describe('a save from an editor shows at once (REQ-005.4)', () => {
  it('marks the saved artifact file ready', async () => {
    const id = await create('Chart')
    const store = await getWorkspaceArtifacts(WS)
    await write(id, 'saved by hand')
    await noteUserSavedFile(store.filePath(id))
    await expect(readyText(id)).resolves.toBe('saved by hand')
  })

  it('ignores a save to a file that is not an artifact', async () => {
    const id = await create('Chart')
    await fs.mkdir(path.join(root, 'artifacts'), { recursive: true })
    await fs.writeFile(path.join(root, 'artifacts', 'notes.md'), 'x')
    await noteUserSavedFile(path.join(root, 'artifacts', 'notes.md'))
    await expect(readyText(id)).resolves.toBeUndefined()
  })
})

describe('a kept artifact (REQ-020) behaves like any other', () => {
  async function kept(label = 'Chart') {
    const id = await create(label)
    await write(id, 'first version')
    await runArtifactHostOperation(WS, creator, 'show', { artifact: id })
    await expect(relocateArtifact(WS, id, path.join(root, 'docs', 'chart'))).resolves.toStrictEqual({ ok: true, folder: 'docs/chart' })
    return id
  }

  it('a save from an editor to a kept artifact shows at once (REQ-005.4)', async () => {
    const id = await kept()
    const file = path.join(root, 'docs', 'chart', 'artifact.jsx')
    expect((await getWorkspaceArtifacts(WS)).filePath(id)).toBe(file)
    await fs.writeFile(file, 'saved by hand where it is kept')
    broadcast.mockClear()
    await noteUserSavedFile(file)
    await expect(readyText(id)).resolves.toBe('saved by hand where it is kept')
    expect(broadcast).toHaveBeenCalledWith('artifact:changed', { workspaceId: WS, id })
  })

  it('a save to another file in the kept folder, or to a look-alike elsewhere, marks nothing', async () => {
    const id = await kept()
    await fs.writeFile(path.join(root, 'docs', 'chart', 'artifact.jsx'), 'not saved through the editor')
    await fs.writeFile(path.join(root, 'docs', 'chart', 'notes.md'), 'x')
    await fs.writeFile(path.join(root, 'docs', 'artifact.jsx'), 'not an artifact')
    await noteUserSavedFile(path.join(root, 'docs', 'chart', 'notes.md'))
    await noteUserSavedFile(path.join(root, 'docs', 'artifact.jsx'))
    await noteUserSavedFile(path.join(os.tmpdir(), 'artifact.jsx'))
    await expect(readyText(id)).resolves.toBe('first version')
  })

  it('the end of the creator\'s turn marks a kept artifact it rewrote', async () => {
    const id = await kept()
    await write(id, 'rewritten after the move')
    await noteAgentTurnSettled(WS, creator.actorId)
    await expect(readyText(id)).resolves.toBe('rewritten after the move')
  })

  it('the viewer gets the kept artifact from its new folder, marked kept', async () => {
    const id = await kept()
    await expect(artifactView(WS, id)).resolves.toMatchObject({ ok: true, artifact: { kept: true, folder: 'docs/chart', filePath: path.join(root, 'docs', 'chart', 'artifact.jsx'), ready: { text: 'first version' } } })
    const scratch = await create('Scratch')
    await expect(artifactView(WS, scratch)).resolves.toMatchObject({ ok: true, artifact: { kept: false } })
  })
})

describe('what only the user can do (REQ-019 – REQ-022)', () => {
  it('lists every artifact with what the Navigator needs', async () => {
    const a = await create('First')
    const b = await create('Second', other)
    await write(a, 'v1')
    await runArtifactHostOperation(WS, creator, 'show', { artifact: a })
    await relocateArtifact(WS, b, 'kept/second')
    await fs.rm(path.join(root, 'kept'), { recursive: true })
    panels.push({ panelId: 'p1', workspaceId: WS, type: 'artifact', artifactId: a }, { panelId: 'p2', workspaceId: 'ws-other', type: 'artifact', artifactId: b })
    const list = await listArtifacts(WS)
    expect(list.find(item => item.id === a)).toMatchObject({ label: 'First', kind: 'jsx', kept: false, creatorChat: creator.actorId, ready: true, open: true })
    expect(list.find(item => item.id === a)?.missing).toBeUndefined()
    expect(list.find(item => item.id === b)).toMatchObject({ label: 'Second', kept: true, missing: true, creatorChat: other.actorId, ready: false, open: false })
    for (const item of list) expect(typeof item.createdAt === 'string' && typeof item.updatedAt === 'string').toBe(true)
    // A folder elsewhere that isn't joined says why, never an empty list (Remote Works Like Local REQ-003 AC6).
    workspaces.set('ws-remote', { id: 'ws-remote', rootPath: 'cooperate-runtime://host/home/site' })
    await expect(listArtifacts('ws-remote')).rejects.toThrow('Artifacts are available in local workspaces only')
  })

  it('a workspace not known yet (a window asking early at launch) is an error, never "no artifacts"', async () => {
    await expect(listArtifacts('ws-unknown')).rejects.toThrow(/no folder yet/)
    workspaces.set('ws-empty', { id: 'ws-empty', rootPath: '' })
    await expect(listArtifacts('ws-empty')).rejects.toThrow(/no folder yet/)
  })

  it('when a workspace gets its folder every window is told to ask again; when it gives it up the old store goes', async () => {
    registerArtifactHandlers()
    const id = await create('Chart')
    broadcast.mockClear()
    lifecycle.current!.load(WS)
    expect(broadcast).toHaveBeenCalledWith('artifact:changed', { workspaceId: WS, id: '' })
    // The workspace moves to another folder: its artifacts are read from there.
    const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'artifact-service-other-')))
    try {
      await lifecycle.current!.close(WS)
      workspaces.set(WS, { id: WS, rootPath: elsewhere })
      await expect(listArtifacts(WS)).resolves.toStrictEqual([])
      await lifecycle.current!.close(WS)
      workspaces.set(WS, { id: WS, rootPath: root })
      expect((await listArtifacts(WS)).map(item => item.id)).toStrictEqual([id])
    } finally { await fs.rm(elsewhere, { recursive: true, force: true }) }
  })

  it('a rename from the UI and one from an agent both tell every window', async () => {
    const id = await create('Chart')
    broadcast.mockClear()
    await expect(renameArtifact(WS, id, 'Renamed by hand')).resolves.toStrictEqual({ ok: true, label: 'Renamed by hand' })
    expect(broadcast).toHaveBeenLastCalledWith('artifact:changed', { workspaceId: WS, id })
    broadcast.mockClear()
    await expect(runArtifactHostOperation(WS, other, 'rename', { artifact: id, label: 'Renamed by the agent' })).resolves.toMatchObject({ ok: true, label: 'Renamed by the agent' })
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcast).toHaveBeenLastCalledWith('artifact:changed', { workspaceId: WS, id })
    expect((await listArtifacts(WS))[0].label).toBe('Renamed by the agent')
  })

  it('a refused rename says why and tells no one', async () => {
    const id = await create('Chart')
    broadcast.mockClear()
    await expect(renameArtifact(WS, id, '   ')).resolves.toMatchObject({ ok: false, code: 'invalid-label' })
    await expect(renameArtifact(WS, 'art_ffffff', 'X')).resolves.toMatchObject({ ok: false, code: 'not-found' })
    await expect(renameArtifact('ws-unknown', id, 'X')).resolves.toMatchObject({ ok: false, code: 'bad-args' })
    expect(broadcast).not.toHaveBeenCalled()
    expect((await listArtifacts(WS))[0].label).toBe('Chart')
  })

  it('keep in workspace reports the reason a folder is refused, each with a message, and changes nothing', async () => {
    const id = await create('Chart')
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'x')
    broadcast.mockClear()
    await fs.writeFile(path.join(root, 'notes.md'), 'x')
    for (const [destination, code] of [[os.tmpdir(), 'outside-workspace'], [root, 'workspace-root'], ['src', 'not-empty'], ['notes.md', 'not-a-folder'], ['.cooperate/x', 'inside-cate'], ['', 'bad-args']] as const) {
      const result = await relocateArtifact(WS, id, destination)
      expect(result, destination).toMatchObject({ ok: false, code })
      expect((result as { message: string }).message.length, destination).toBeGreaterThan(0)
    }
    await expect(relocateArtifact(WS, 'art_ffffff', 'x')).resolves.toMatchObject({ ok: false, code: 'not-found' })
    expect(broadcast).not.toHaveBeenCalled()
    expect((await listArtifacts(WS))[0]).toMatchObject({ folder: '.cooperate/artifacts/chart', kept: false })
  })

  describe('the Keep in workspace folder picker (REQ-020.1)', () => {
    const start = () => path.join(root, 'artifacts')
    const exists = (folder: string) => fs.stat(folder).then(() => true, () => false)

    it('T-U-046 the Keep picker opens in a new <workspace>/artifacts/<folder-name>, made before the picker shows, so choosing straight away keeps it there', async () => {
      const id = await create('Vendor comparison')
      const suggested = path.join(start(), 'vendor-comparison')
      let thereWhenShown = false
      openDialog.mockImplementation(async (options: { defaultPath: string }) => { thereWhenShown = await exists(options.defaultPath); return { canceled: false, filePaths: [options.defaultPath] } })
      await expect(pickArtifactFolder(WS, id)).resolves.toBe(suggested)
      expect(thereWhenShown).toBe(true)
      expect(openDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: suggested, properties: ['openDirectory', 'createDirectory'],
        message: 'A new folder, vendor-comparison, is ready for “Vendor comparison”. Keep it there, or choose another empty folder.' }))
      await expect(fs.readdir(suggested)).resolves.toStrictEqual([])
      await expect(relocateArtifact(WS, id, suggested)).resolves.toStrictEqual({ ok: true, folder: 'artifacts/vendor-comparison' })
    })

    it('T-U-046 the picker is worded for the item used: Keep in Workspace for a scratch artifact, Move Artifact once it is kept', async () => {
      const id = await create('Chart')
      openDialog.mockImplementation(async (options: { defaultPath: string }) => ({ canceled: false, filePaths: [options.defaultPath] }))
      const kept = await pickArtifactFolder(WS, id)
      expect(openDialog).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Keep in Workspace', buttonLabel: 'Keep Here' }))
      await expect(relocateArtifact(WS, id, kept!)).resolves.toMatchObject({ ok: true, folder: 'artifacts/chart' })
      openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
      await expect(pickArtifactFolder(WS, id)).resolves.toBeNull()
      expect(openDialog).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Move Artifact', buttonLabel: 'Move Here',
        message: 'A new folder, chart-2, is ready for “Chart”. Move it there, or choose another empty folder.' }))
      // The cancelled Move changed nothing.
      expect((await listArtifacts(WS))[0]).toMatchObject({ folder: 'artifacts/chart', kept: true })
    })

    it('T-U-046 the Keep picker: a suggested folder that is taken gets -2; an empty one already there is reused and left on cancel', async () => {
      const id = await create('Chart')
      await fs.mkdir(path.join(start(), 'chart'), { recursive: true })
      await fs.writeFile(path.join(start(), 'chart', 'notes.md'), 'mine')
      openDialog.mockImplementation(async (options: { defaultPath: string }) => ({ canceled: false, filePaths: [options.defaultPath] }))
      await expect(pickArtifactFolder(WS, id)).resolves.toBe(path.join(start(), 'chart-2'))
      await fs.mkdir(path.join(start(), 'chart-3'))
      await fs.writeFile(path.join(start(), 'chart-2', 'x'), 'x')
      openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
      await expect(pickArtifactFolder(WS, id)).resolves.toBeNull()
      expect(openDialog).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: path.join(start(), 'chart-3') }))
      await expect(exists(path.join(start(), 'chart-3'))).resolves.toBe(true)
    })

    it('a cancel removes both folders it made, so nothing changes', async () => {
      const id = await create('Chart')
      openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
      await expect(pickArtifactFolder(WS, id)).resolves.toBeNull()
      await expect(exists(start())).resolves.toBe(false)
      expect((await listArtifacts(WS))[0]).toMatchObject({ folder: '.cooperate/artifacts/chart', kept: false })
    })

    it('a cancel leaves a folder that was already there, and one the user put something in', async () => {
      const id = await create('Chart')
      await fs.mkdir(start())
      openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
      await expect(pickArtifactFolder(WS, id)).resolves.toBeNull()
      await expect(fs.readdir(start())).resolves.toStrictEqual([])
      await fs.rmdir(start())
      openDialog.mockImplementation(async (options: { defaultPath: string }) => { await fs.writeFile(path.join(options.defaultPath, 'made-in-the-picker'), ''); return { canceled: true, filePaths: [] } })
      await expect(pickArtifactFolder(WS, id)).resolves.toBeNull()
      await expect(exists(path.join(start(), 'chart', 'made-in-the-picker'))).resolves.toBe(true)
    })

    it('a folder chosen elsewhere removes the empty folders it made; choosing artifacts/ itself keeps that one only', async () => {
      const id = await create('Chart')
      openDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(root, 'docs')] })
      await expect(pickArtifactFolder(WS, id)).resolves.toBe(path.join(root, 'docs'))
      await expect(exists(start())).resolves.toBe(false)
      openDialog.mockResolvedValue({ canceled: false, filePaths: [start()] })
      await expect(pickArtifactFolder(WS, id)).resolves.toBe(start())
      await expect(fs.readdir(start())).resolves.toStrictEqual([])
    })

    it('a picker that fails removes the folder it made; an unknown artifact shows no picker', async () => {
      const id = await create('Chart')
      openDialog.mockRejectedValue(new Error('no dialog'))
      await expect(pickArtifactFolder(WS, id)).rejects.toThrow('no dialog')
      await expect(exists(start())).resolves.toBe(false)
      openDialog.mockClear()
      await expect(pickArtifactFolder(WS, 'art_ffffff')).resolves.toBeNull()
      expect(openDialog).not.toHaveBeenCalled()
      await expect(exists(start())).resolves.toBe(false)
    })
  })

  it('delete tells every window the artifact was removed, and forgets it', async () => {
    const id = await create('Chart')
    await write(id, 'v1')
    broadcast.mockClear()
    await expect(deleteArtifact(WS, id)).resolves.toStrictEqual({ ok: true })
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcast).toHaveBeenCalledWith('artifact:changed', { workspaceId: WS, id, removed: true })
    await expect(listArtifacts(WS)).resolves.toStrictEqual([])
    await expect(artifactView(WS, id)).resolves.toStrictEqual({ ok: false, code: 'not-found' })
    // The end of the creator's turn has nothing left to mark, and does not fail.
    await noteAgentTurnSettled(WS, creator.actorId)
    await expect(deleteArtifact(WS, id)).resolves.toMatchObject({ ok: false, code: 'not-found' })
  })

  it('a delete that fails keeps the artifact, says why and tells no one', async () => {
    const id = await create('Chart')
    const parent = path.join(root, '.cooperate', 'artifacts')
    broadcast.mockClear()
    await fs.chmod(parent, 0o555)
    try { await expect(deleteArtifact(WS, id)).resolves.toMatchObject({ ok: false, code: 'delete-failed', message: expect.stringContaining('Could not delete') }) }
    finally { await fs.chmod(parent, 0o755) }
    expect(broadcast).not.toHaveBeenCalled()
    expect((await listArtifacts(WS)).map(item => item.id)).toStrictEqual([id])
  })

  it('a new chat can take over as the creator chat (REQ-024.3)', async () => {
    const id = await create('Chart')
    broadcast.mockClear()
    await expect(setArtifactCreatorChat(WS, id, 'actor-new')).resolves.toStrictEqual({ ok: true, creatorChat: 'actor-new' })
    expect(broadcast).toHaveBeenCalledWith('artifact:changed', { workspaceId: WS, id })
    expect((await artifactView(WS, id) as { artifact: { creatorChat: string } }).artifact.creatorChat).toBe('actor-new')
    // The new creator's turn end now marks what it wrote.
    await write(id, 'by the new chat')
    await noteAgentTurnSettled(WS, 'actor-new')
    await expect(readyText(id)).resolves.toBe('by the new chat')
    await expect(setArtifactCreatorChat(WS, 'art_ffffff', 'actor-new')).resolves.toMatchObject({ ok: false, code: 'not-found' })
  })

  it('T-U-051 a renderer cannot take an artifact from a creator chat that still exists; it is told which chat that is', async () => {
    const id = await create('Chart')
    const saved = new Set([creator.actorId])
    const exists = async (_workspaceId: string, actorId: string) => saved.has(actorId)
    broadcast.mockClear()
    await expect(setArtifactCreatorChat(WS, id, 'actor-intruder', exists)).resolves.toStrictEqual({ ok: true, creatorChat: creator.actorId })
    expect(broadcast).not.toHaveBeenCalled()
    // Deleted: now a new chat takes over, and only the first of two at once does.
    saved.clear()
    const [first, second] = await Promise.all([
      setArtifactCreatorChat(WS, id, 'actor-a', async (_ws, actorId) => { await new Promise(resolve => setTimeout(resolve, 5)); return saved.has(actorId) }),
      setArtifactCreatorChat(WS, id, 'actor-b', async (_ws, actorId) => actorId === 'actor-a'),
    ])
    expect(first).toStrictEqual({ ok: true, creatorChat: 'actor-a' })
    expect(second).toStrictEqual({ ok: true, creatorChat: 'actor-a' })
    expect((await listArtifacts(WS))[0].creatorChat).toBe('actor-a')
  })

  it('T-U-030 delete, keep, export and the creator chat are IPC only: no host operation reaches them', async () => {
    registerArtifactHandlers()
    for (const channel of [channels.ARTIFACT_LIST, channels.ARTIFACT_RENAME, channels.ARTIFACT_RELOCATE, channels.ARTIFACT_DELETE, channels.ARTIFACT_EXPORT_HTML, channels.ARTIFACT_SET_CREATOR_CHAT]) {
      expect(handlers.has(channel), channel).toBe(true)
    }
    expect([...ARTIFACT_OPERATIONS]).toStrictEqual(['create', 'open', 'show', 'list', 'rename', 'screenshot', 'changes'])
    const id = await create('Chart')
    for (const operation of ['delete', 'remove', 'relocate', 'keep', 'move', 'export', 'exportHtml', 'setCreatorChat']) {
      await expect(runArtifactHostOperation(WS, creator, operation, { artifact: id, destination: 'x', actorId: 'y' }), operation).resolves.toMatchObject({ ok: false, code: 'bad-args' })
    }
    expect((await listArtifacts(WS))[0]).toMatchObject({ id, folder: '.cooperate/artifacts/chart', creatorChat: creator.actorId })
    // The handlers validate what a window sends.
    const invoke = (channel: string, value: unknown) => handlers.get(channel)!({}, value)
    await expect(invoke(channels.ARTIFACT_DELETE, { workspaceId: WS, artifactId: 'art_ffffff' })).resolves.toMatchObject({ ok: false, code: 'not-found' })
    await expect(invoke(channels.ARTIFACT_DELETE, { artifactId: id })).rejects.toThrow(/workspace id/)
    await expect(invoke(channels.ARTIFACT_RELOCATE, { workspaceId: WS, artifactId: id, destination: 42 })).resolves.toMatchObject({ ok: false, code: 'bad-args' })
    await expect(invoke(channels.ARTIFACT_RENAME, { workspaceId: WS, artifactId: id, label: null })).resolves.toMatchObject({ ok: false, code: 'invalid-label' })
    await expect(invoke(channels.ARTIFACT_LIST, WS)).resolves.toHaveLength(1)
    await expect(invoke(channels.ARTIFACT_DELETE, { workspaceId: WS, artifactId: id })).resolves.toStrictEqual({ ok: true })
  })
})

describe('export HTML (REQ-022.5, REQ-023)', () => {
  let frameDir: string
  const graph = { entry: 'frame.js', files: { 'frame.js': { imports: [{ file: 'chunks/react-AAAA.js', lazy: true }] }, 'chunks/react-AAAA.js': { source: 'node_modules/react/index.js', imports: [] } } }
  beforeEach(async () => {
    // A stand-in for the built frame (dist/artifact-frame).
    frameDir = frame.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cooperate-artifact-frame-'))
    await fs.mkdir(path.join(frameDir, 'chunks'), { recursive: true })
    await fs.writeFile(path.join(frameDir, 'index.html'), '<!doctype html><html><head><title>Artifact</title><script src="./tailwind.js"></script><script type="module" src="./frame.js"></script></head><body><div id="artifact-root"></div></body></html>')
    await fs.writeFile(path.join(frameDir, 'tailwind.js'), '/* tailwind */')
    await fs.writeFile(path.join(frameDir, 'frame.js'), 'import("./chunks/react-AAAA.js")')
    await fs.writeFile(path.join(frameDir, 'chunks/react-AAAA.js'), 'export default 1')
    await fs.writeFile(path.join(frameDir, 'modules.json'), JSON.stringify(graph))
  })
  afterEach(async () => { await fs.rm(frameDir, { recursive: true, force: true }) })

  it('suggests <folder-name>.html and writes one file with the ready version', async () => {
    const id = await create('Vendor comparison')
    await write(id, 'export default () => <p>ready version</p>')
    await runArtifactHostOperation(WS, creator, 'show', { artifact: id })
    await write(id, 'export default () => <p>a later, unready write</p>')
    const out = path.join(root, 'out', 'export.html')
    await fs.mkdir(path.dirname(out))
    saveDialog.mockResolvedValue({ canceled: false, filePath: out })
    await expect(exportArtifact(WS, id)).resolves.toStrictEqual({ ok: true, path: out })
    expect(saveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'vendor-comparison.html' }))
    const html = await fs.readFile(out, 'utf8')
    expect(html).toContain('ready version')
    expect(html).not.toContain('a later, unready write')
    expect(html).toContain('<title>Vendor comparison</title>')
    expect(html).not.toContain(root)
  })

  it('a kept artifact is suggested by its kept folder name; an artifact with no ready version exports its file', async () => {
    const id = await create('Chart')
    await write(id, 'export default () => <p>still being written</p>')
    await relocateArtifact(WS, id, 'docs/q3-chart')
    const out = path.join(root, 'q3.html')
    saveDialog.mockResolvedValue({ canceled: false, filePath: out })
    await expect(exportArtifact(WS, id)).resolves.toStrictEqual({ ok: true, path: out })
    expect(saveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'q3-chart.html' }))
    await expect(fs.readFile(out, 'utf8')).resolves.toContain('still being written')
  })

  it('a broken artifact still exports', async () => {
    const id = await create('Broken')
    await write(id, 'export default function ( { this is not jsx')
    await runArtifactHostOperation(WS, creator, 'show', { artifact: id })
    const out = path.join(root, 'broken.html')
    saveDialog.mockResolvedValue({ canceled: false, filePath: out })
    await expect(exportArtifact(WS, id)).resolves.toStrictEqual({ ok: true, path: out })
    await expect(fs.readFile(out, 'utf8')).resolves.toContain('this is not jsx')
  })

  it('cancelling the save dialog writes nothing', async () => {
    const id = await create('Chart')
    saveDialog.mockResolvedValue({ canceled: true, filePath: '' })
    await expect(exportArtifact(WS, id)).resolves.toStrictEqual({ ok: true, canceled: true })
    expect((await fs.readdir(root)).sort()).toStrictEqual(['.cooperate'])
  })

  // Remote Works Like Local REQ-041 (§7.2): a joined workspace's artifact is its server's.
  it('T-U-23.4.44 a joined workspace\'s artifact exports what its viewer shows, read from its server, with this computer\'s frame', async () => {
    const JOINED = 'ws-joined-export'
    const view = (ready: string | null) => async (id: string) => ({ ok: true, artifact: {
      id, label: 'Server chart', kind: 'react', folder: '.cooperate/artifacts/server-chart', filePath: 'server:/work/.cooperate/artifacts/server-chart/artifact.jsx',
      creatorChat: null, kept: false, size: null, ready: ready === null ? null : { text: ready, hash: 'h', at: '2026-12-15T00:00:00.000Z' },
    } })
    joined.set(JOINED, { view: view('export default () => <p>ready on the server</p>') })
    try {
      const out = path.join(root, 'server-chart.html')
      saveDialog.mockResolvedValue({ canceled: false, filePath: out })
      await expect(exportArtifact(JOINED, 'art_aaaaaa')).resolves.toStrictEqual({ ok: true, path: out })
      expect(saveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'server-chart.html' }))
      const html = await fs.readFile(out, 'utf8')
      expect(html).toContain('ready on the server')
      expect(html).toContain('<title>Server chart</title>')
      // Nothing ready yet: its file, read through the server.
      serverFiles.set('server:/work/.cooperate/artifacts/server-chart/artifact.jsx', 'export default () => <p>still being written there</p>')
      joined.set(JOINED, { view: view(null) })
      await expect(exportArtifact(JOINED, 'art_aaaaaa')).resolves.toStrictEqual({ ok: true, path: out })
      await expect(fs.readFile(out, 'utf8')).resolves.toContain('still being written there')
      // Gone on the server: not found, and no dialog.
      joined.set(JOINED, { view: async () => ({ ok: false, code: 'not-found' }) })
      saveDialog.mockClear()
      await expect(exportArtifact(JOINED, 'art_aaaaaa')).resolves.toMatchObject({ ok: false, code: 'not-found' })
      expect(saveDialog).not.toHaveBeenCalled()
    } finally {
      joined.delete(JOINED)
      serverFiles.clear()
    }
  })

  it('an unwritable path, a deleted artifact and a missing folder each report an error', async () => {
    const id = await create('Chart')
    saveDialog.mockResolvedValue({ canceled: false, filePath: path.join(root, 'no-such-folder', 'x.html') })
    await expect(exportArtifact(WS, id)).resolves.toMatchObject({ ok: false, code: 'export-failed', message: expect.stringContaining('ENOENT') })
    await expect(exportArtifact(WS, 'art_ffffff')).resolves.toMatchObject({ ok: false, code: 'not-found' })
    await fs.rm(path.dirname((await getWorkspaceArtifacts(WS)).filePath(id)), { recursive: true })
    saveDialog.mockClear()
    await expect(exportArtifact(WS, id)).resolves.toMatchObject({ ok: false, code: 'not-found' })
    expect(saveDialog).not.toHaveBeenCalled()
  })
})

// Remote Works Like Local REQ-003 (T-U-23.4.37): `cooperate artifact open` in a terminal a joined
// screen started is answered here, on the server; the window main tells to open the viewer draws it,
// and while the screen holds control only the agent's drawing reaches the shared layout.
describe('T-U-23.4.37 an open the agent or the CLI asks for is drawn as the agent\'s work', () => {
  afterEach(() => { resetAgentDrawingForTests(); windows.open.clear(); windows.sent.length = 0 })

  it('the window showing the calling terminal is told to open it, and what it draws next goes while a joined screen is in control', async () => {
    windows.open.add(4).add(7)
    panels.push({ panelId: 'term-1', workspaceId: WS, type: 'terminal', ownerWindowId: 7 })
    const terminal = { actorId: null, chat: false }
    const created = await runArtifactHostOperation(WS, terminal, 'create', { label: 'Launch notes' }) as { id: string }
    await write(created.id, '<h1>v1</h1>')
    const opened = await runArtifactHostOperation(WS, terminal, 'open', { artifact: created.id }, { originPanelId: 'term-1' })
    expect(opened).toMatchObject({ ok: true, id: created.id, opened: true })
    expect(windows.sent.filter(([, channel]) => channel === channels.ARTIFACT_OPENED))
      .toStrictEqual([[7, channels.ARTIFACT_OPENED, expect.objectContaining({ workspaceId: WS, artifactId: created.id, panelId: 'term-1' })]])
    // Not in control here (a joined screen is): the window's drawing is taken as the agent's...
    expect(windowChangeOrigin('view-7', 'agent', 70, false)).toBe('agent:window:view-7')
    // ...and only that window's: another window's, and a person's change, are still refused.
    expect(windowChangeOrigin('view-4', 'agent', 40, false)).toBeNull()
    expect(windowChangeOrigin('view-7', 'person', 70, false)).toBeNull()
  })

  // T-U-23.4.38: no window of the server app shows the workspace (Quit and Keep Server Running, a start
  // by Connect, or its window on another workspace): the viewer goes into the workspace's layout.
  it('T-U-23.4.38 with no window showing the workspace, or only one showing another, the viewer goes into the workspace\'s layout and no window is told', async () => {
    placed.length = 0
    windows.open.add(4)
    panels.push({ panelId: 'canvas-other', workspaceId: 'ws-other', type: 'canvas', ownerWindowId: 4, ownerWindowType: 'main' })
    const terminal = { actorId: null, chat: false }
    const created = await runArtifactHostOperation(WS, terminal, 'create', { label: 'Launch notes' }) as { id: string }
    await write(created.id, '<h1>v1</h1>')
    placed.length = 0
    const opened = await runArtifactHostOperation(WS, terminal, 'open', { artifact: created.id }, { originPanelId: 'term-1' })
    expect(opened).toMatchObject({ ok: true, id: created.id, opened: true })
    expect(windows.sent.filter(([, channel]) => channel === channels.ARTIFACT_OPENED)).toStrictEqual([])
    await vi.waitFor(() => expect(placed).toStrictEqual([[WS, { type: 'artifact', artifactId: created.id }]]))
    expect(windowChangeOrigin('view-4', 'agent', 40, false)).toBeNull()
  })

  it('T-U-23.4.38 a window showing the workspace, with no caller\'s panel in it, is told and draws it as the agent\'s; nothing is placed', async () => {
    placed.length = 0
    windows.open.add(4)
    panels.push({ panelId: 'canvas-1', workspaceId: WS, type: 'canvas', ownerWindowId: 4, ownerWindowType: 'main' })
    const terminal = { actorId: null, chat: false }
    const created = await runArtifactHostOperation(WS, terminal, 'create', { label: 'Launch notes' }) as { id: string }
    await write(created.id, '<h1>v1</h1>')
    windows.sent.length = 0
    await runArtifactHostOperation(WS, terminal, 'open', { artifact: created.id }, { originPanelId: 'term-1' })
    expect(windows.sent.filter(([, channel]) => channel === channels.ARTIFACT_OPENED)).toStrictEqual([[4, channels.ARTIFACT_OPENED, expect.objectContaining({ workspaceId: WS, artifactId: created.id })]])
    expect(windowChangeOrigin('view-4', 'agent', 40, false)).toBe('agent:window:view-4')
    expect(placed).toStrictEqual([])
  })

  it('an open that fails tells no window and lets no window draw as the agent', async () => {
    windows.open.add(7)
    panels.push({ panelId: 'term-1', workspaceId: WS, type: 'terminal', ownerWindowId: 7 })
    const opened = await runArtifactHostOperation(WS, { actorId: null, chat: false }, 'open', { artifact: 'nope' }, { originPanelId: 'term-1' })
    expect(opened).toMatchObject({ ok: false })
    expect(windows.sent.filter(([, channel]) => channel === channels.ARTIFACT_OPENED)).toStrictEqual([])
    expect(windowChangeOrigin('view-7', 'agent', 70, false)).toBeNull()
    expect(placed.filter(([, viewer]) => (viewer as { artifactId?: string }).artifactId === 'nope')).toStrictEqual([])
  })
})

describe('artifacts in a chat\'s Resources (REQ-017)', () => {
  it('successful artifact operations report their target; failures do not', async () => {
    const seen: Array<{ id: string; name: string }> = []
    const context = { recordAccess: (value: { id: string; name: string }) => { seen.push(value) } }
    const created = await runArtifactHostOperation(WS, creator, 'create', { label: 'Vendor comparison' }, context) as { id: string }
    await write(created.id, 'v1')
    await runArtifactHostOperation(WS, creator, 'open', { artifact: 'vendor-comparison' }, context)
    await runArtifactHostOperation(WS, creator, 'rename', { artifact: created.id, label: 'Supplier comparison' }, context)
    await runArtifactHostOperation(WS, creator, 'show', { artifact: created.id }, context)
    await runArtifactHostOperation(WS, creator, 'list', {}, context)
    await runArtifactHostOperation(WS, creator, 'screenshot', { artifact: created.id }, context)
    await runArtifactHostOperation(WS, creator, 'open', { artifact: 'nope' }, context)
    await runArtifactHostOperation(WS, creator, 'create', { label: '' }, context)
    expect(seen).toStrictEqual([
      { id: created.id, name: 'Vendor comparison' }, { id: created.id, name: 'Vendor comparison' }, { id: created.id, name: 'Supplier comparison' }, { id: created.id, name: 'Supplier comparison' }, { id: created.id, name: 'Supplier comparison' },
    ])
  })

  it('gives each artifact\'s current label once the registry has loaded, null once deleted, and says when it changes', async () => {
    const changes: string[] = []
    const off = subscribeArtifactChanges(workspaceId => changes.push(workspaceId))
    try {
      // Not loaded yet: asking starts the load and subscribers hear when it is there.
      expect(artifactLabels(WS)).toBeUndefined()
      await getWorkspaceArtifacts(WS)
      await Promise.resolve()
      expect(changes).toStrictEqual([WS])
      const id = await create('Chart')
      const labels = artifactLabels(WS)!
      expect(labels(id)).toBe('Chart')
      await renameArtifact(WS, id, 'Renamed')
      expect(labels(id)).toBe('Renamed')
      await deleteArtifact(WS, id)
      expect(labels(id)).toBeNull()
      expect(labels('art_ffffff')).toBeNull()
      expect(changes.length).toBeGreaterThanOrEqual(4)
      // A workspace that cannot have artifacts never gets a lookup, and asking does not throw.
      expect(artifactLabels('ws-unknown')).toBeUndefined()
    } finally { off() }
  })

  it('T-U-041 an artifact whose folder was removed by hand is gone for Resources too, and back when its folder is', async () => {
    const id = await create('Chart')
    const labels = artifactLabels(WS)!
    expect(labels(id)).toBe('Chart')
    const folder = path.dirname((await getWorkspaceArtifacts(WS)).filePath(id))
    await fs.rename(folder, `${folder}-away`)
    expect(labels(id)).toBeNull()
    await fs.rename(`${folder}-away`, folder)
    expect(labels(id)).toBe('Chart')
  })
})

describe('what a viewer is given (REQ-005, REQ-006.2)', () => {
  it('gives no ready version while the agent is still writing the first one', async () => {
    const id = await create('Chart')
    await expect(artifactView(WS, id)).resolves.toMatchObject({ ok: true, artifact: { ready: null } })
    expect((await artifactView(WS, id) as { artifact: { readyLost?: true } }).artifact.readyLost).toBeUndefined()
  })

  it('T-U-016 says the ready copy is lost when it is gone and the file has changed since', async () => {
    const id = await create('Chart')
    await write(id, 'ready text')
    await runArtifactHostOperation(WS, creator, 'show', { artifact: id })
    await fs.rm(path.join(root, '.cooperate', 'artifacts', '.ready'), { recursive: true })
    // The file still matches: the viewer falls back to it.
    await expect(artifactView(WS, id)).resolves.toMatchObject({ ok: true, artifact: { ready: { text: 'ready text' } } })
    await write(id, 'a later, unready write')
    const view = await artifactView(WS, id)
    expect(view).toMatchObject({ ok: true, artifact: { ready: null, readyLost: true } })
  })

  it('is not found for an unknown artifact and for one whose folder is gone', async () => {
    const id = await create('Chart')
    await expect(artifactView(WS, 'art_ffffff')).resolves.toStrictEqual({ ok: false, code: 'not-found' })
    // The folder is gone, the entry is not: the viewer still learns whose artifact it was (Open its chat).
    await fs.rm(path.dirname((await getWorkspaceArtifacts(WS)).filePath(id)), { recursive: true })
    await expect(artifactView(WS, id)).resolves.toStrictEqual({ ok: false, code: 'not-found', label: 'Chart', creatorChat: creator.actorId })
    await deleteArtifact(WS, id)
    await expect(artifactView(WS, id)).resolves.toStrictEqual({ ok: false, code: 'not-found' })
  })
})

describe('sending changes back (REQ-029)', () => {
  const baseline = { tasks: [{ id: 't1', done: false }, { id: 't2', done: false }] }
  const data = { tasks: [{ id: 't1', done: true }, { id: 't2', done: false }] }
  const chatRunning = () => ({ hasSession: vi.fn(() => true), wakeActor: vi.fn(async (_actor: string, _text: string) => undefined) })

  it('T-I-012 Send writes changes.json in the artifact\'s folder, briefs the creator chat, and `changes` then returns it', async () => {
    const made = await runArtifactHostOperation(WS, creator, 'create', { label: 'Launch checklist' }) as { id: string; folder: string; file: string }
    await fs.writeFile(path.join(root, made.file), 'export const data = {}\nexport default () => null')
    const deps = chatRunning()
    const result = await sendChanges(WS, made.id, { baseline, data, note: ' Ravi confirmed the review ' }, deps)
    expect(result).toMatchObject({ ok: true })
    const sentAt = (result as { sentAt: string }).sentAt
    const expected = { sentAt, note: 'Ravi confirmed the review', baseline, delta: [{ op: 'replace', path: '/tasks/0/done', value: true }] }
    expect(JSON.parse(await fs.readFile(path.join(root, made.folder, 'changes.json'), 'utf8'))).toStrictEqual(expected)
    expect(deps.wakeActor).toHaveBeenCalledTimes(1)
    const [actor, text] = deps.wakeActor.mock.calls[0]
    expect(actor).toBe('actor-creator')
    expect(text).toBe([
      `<cate-release-brief kind="artifact" id="${made.id}"/>`, 'review-released', `artifact: ${made.id}  (Launch checklist)`, 'by:       human:process', `at:       ${sentAt}`,
      'note:     Ravi confirmed the review', `next:     artifact_changes({ artifact: "${made.id}" })`,
    ].join('\n'))
    await expect(runArtifactHostOperation(WS, other, 'changes', { artifact: made.id })).resolves.toStrictEqual({ ok: true, changes: expected })
    // INV-02: the artifact file is as the agent wrote it.
    await expect(fs.readFile(path.join(root, made.file), 'utf8')).resolves.toBe('export const data = {}\nexport default () => null')
  })

  it('T-I-012 a kept artifact\'s changes land in its kept folder', async () => {
    const made = await runArtifactHostOperation(WS, creator, 'create', { label: 'Kept one' }) as { id: string }
    await relocateArtifact(WS, made.id, path.join(root, 'docs/kept-one'))
    await expect(sendChanges(WS, made.id, { baseline, data }, chatRunning())).resolves.toMatchObject({ ok: true })
    expect(JSON.parse(await fs.readFile(path.join(root, 'docs/kept-one/changes.json'), 'utf8'))).toMatchObject({ note: null, baseline })
    await expect(fs.access(path.join(root, '.cooperate/artifacts/kept-one'))).rejects.toThrow()
  })

  it('T-I-012 the brief goes to the chat that took the artifact over, and nowhere when the artifact is gone', async () => {
    const made = await runArtifactHostOperation(WS, creator, 'create', { label: 'Adopted' }) as { id: string }
    await setArtifactCreatorChat(WS, made.id, 'actor-new-chat')
    const deps = chatRunning()
    await sendChanges(WS, made.id, { baseline, data }, deps)
    expect(deps.wakeActor.mock.calls[0][0]).toBe('actor-new-chat')
    await deleteArtifact(WS, made.id)
    await expect(sendChanges(WS, made.id, { baseline, data }, deps)).resolves.toMatchObject({ ok: false, code: 'write-failed' })
    await expect(sendChanges(WS, 'art_000000', { baseline, data }, deps)).resolves.toMatchObject({ ok: false, code: 'write-failed' })
    expect(deps.wakeActor).toHaveBeenCalledTimes(1)
  })
})

describe('T-U-061 the quit question and a window whose page starts again', () => {
  const page = () => new EventEmitter()
  const report = (sender: EventEmitter, windowId: number, labels: unknown) => { windows.sender = { id: windowId }; handlers.get(channels.ARTIFACT_UNSENT_STATE)!({ sender }, labels); windows.sender = undefined }
  const asked = () => windows.sent.filter(([, channel]) => channel === channels.ARTIFACT_UNSENT_QUIT).map(([id, , payload]) => [id, (payload as { others: string[] }).others])
  const tick = () => new Promise(resolve => setTimeout(resolve, 0))
  beforeEach(() => { resetUnsentChanges(); registerArtifactHandlers(); windows.open.clear(); windows.open.add(1); windows.open.add(2); windows.sent.length = 0 })

  it('a renderer that crashes while asked no longer holds the quit: the question moves to the other window', async () => {
    const first = page(), second = page()
    report(first, 1, ['Launch checklist']); report(second, 2, ['Budget'])
    const settled = settleUnsentChangesBeforeQuit(1)
    await tick()
    expect(asked()).toStrictEqual([[1, ['Budget']]])
    first.emit('render-process-gone', {}, { reason: 'crashed' })
    await tick()
    expect(asked()).toStrictEqual([[1, ['Budget']], [2, []]])
    // The reload that follows the crash changes nothing more.
    first.emit('did-navigate', {}, 'app://index.html')
    await tick()
    expect(asked()).toHaveLength(2)
    windows.sender = { id: 2 }
    handlers.get(channels.ARTIFACT_UNSENT_QUIT_DONE)!({ sender: second }, true)
    await expect(settled).resolves.toBe(true)
  })

  it('a reloaded window that was the only one asked lets the quit go on; each page is watched once', async () => {
    const only = page()
    report(only, 1, ['Launch checklist']); report(only, 1, ['Launch checklist', 'Budget'])
    expect(only.listenerCount('did-navigate')).toBe(1)
    expect(only.listenerCount('render-process-gone')).toBe(1)
    const settled = settleUnsentChangesBeforeQuit()
    await tick()
    expect(asked()).toStrictEqual([[1, []]])
    only.emit('did-navigate', {}, 'app://index.html')
    await expect(settled).resolves.toBe(true)
    expect(windowsWithUnsentChanges()).toStrictEqual([])
  })

  it('a reload answers for the window when another window\'s Send or Discard was waiting on it', async () => {
    const first = page(), second = page()
    report(first, 1, ['Launch checklist']); report(second, 2, ['Budget'])
    windows.sender = { id: 1 }
    const others = handlers.get(channels.ARTIFACT_UNSENT_SETTLE_OTHERS)!({ sender: first }, 'send') as Promise<string | null>
    await tick()
    expect(windows.sent.filter(([, channel]) => channel === channels.ARTIFACT_UNSENT_SETTLE).map(([id]) => id)).toStrictEqual([2])
    second.emit('render-process-gone', {}, { reason: 'oom' })
    await expect(others).resolves.toBeNull()
    expect(windowsWithUnsentChanges()).toStrictEqual([1])
  })

  it('a page that never reported changes, or reported none, is not watched; a report from no window is ignored', () => {
    const quiet = page()
    report(quiet, 1, [])
    report(quiet, 1, 'not a list')
    expect(quiet.listenerCount('did-navigate')).toBe(0)
    handlers.get(channels.ARTIFACT_UNSENT_STATE)!({ sender: quiet }, ['Launch checklist'])
    expect(quiet.listenerCount('did-navigate')).toBe(0)
    expect(windowsWithUnsentChanges()).toStrictEqual([])
  })
})


describe('T-U-23.4.06 a joined workspace\'s artifact list never hides a refusal (Remote Works Like Local REQ-003)', () => {
  const JOINED = 'ws-joined'
  beforeEach(() => { workspaces.set(JOINED, { id: JOINED, rootPath: 'cooperate-runtime://rt-1/home/sam/website-redesign' }) })
  afterEach(() => { joined.clear() })

  it('lists the server\'s artifacts, and nothing of this computer\'s', async () => {
    await create('Here only')
    joined.set(JOINED, { list: async () => [{ id: 'art_aaaaaa', label: 'From the server' }] })
    await expect(listArtifacts(JOINED)).resolves.toStrictEqual([{ id: 'art_aaaaaa', label: 'From the server' }])
  })

  it('a server that can\'t be reached: the list fails with the reason, never an empty list (AC6)', async () => {
    const { MessageError } = await import('../../shared/i18n/messageError')
    joined.set(JOINED, { list: async () => { throw new MessageError({ key: 'main:serve.workspaceData.unreachable', params: { server: 'home-mac.local' } }, 'not-reachable') } })
    await expect(listArtifacts(JOINED)).rejects.toMatchObject({ code: 'not-reachable', message: expect.stringContaining('home-mac.local') })
  })

  it('an older server: the list fails saying its CoOperate needs updating (AC8)', async () => {
    const { MessageError } = await import('../../shared/i18n/messageError')
    joined.set(JOINED, { list: async () => { throw new MessageError({ key: 'main:serve.workspaceData.artifactsNeedUpdate', params: { server: 'home-mac.local' } }, 'server-older') } })
    await expect(listArtifacts(JOINED)).rejects.toMatchObject({ code: 'server-older', message: expect.stringMatching(/^Update .+ on home-mac\.local to open its artifacts from this computer\.$/) })
  })
})
