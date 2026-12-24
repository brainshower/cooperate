// Media handlers — the transcript picker, the transcript search request, saving a captured frame, the transcript choices windows share and showing a moment
// Test Plans: video-support §4.3.4, video-support §4.6.2
// NO-TRACE: the search request (its well-formed cues, options and cache keys; the search itself is
// T-U-036 in transcriptSearch.test.ts), the transcript choices every window shares (REQ-015
// AC1–2) and showing a moment have no unit case.
// Faked: Electron (its dialog is the picker), the window registry (no window is open) and the runtime, whose file
// host is the runtime's real file capability on a temp folder. The workspace list
// (`../workspaceManager`) is faked too: a workspace only enters it by being opened through the app.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Runtime } from '../runtime/types'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => unknown

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  showOpenDialog: vi.fn<(options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>>(),
}))
const workspaces = vi.hoisted(() => new Map<string, { rootPath: string }>())
const windows = vi.hoisted(() => ({ broadcastToAll: vi.fn<(channel: string, payload: unknown) => void>() }))
// The runtime's file host: each write's access, and a write that waits for the test to let it land.
const frameWrites = vi.hoisted(() => ({ access: [] as unknown[], held: null as { name: string, landed: Promise<void> } | null }))

vi.mock(import('electron'), () => ({
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
  dialog: { showOpenDialog: electron.showOpenDialog },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({ windowFromEvent: () => null, broadcastToAll: windows.broadcastToAll, onWindowClosed: () => {}, getActiveMainWindow: () => null }) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => workspaces.get(id) as ReturnType<typeof import('../workspaceManager').getWorkspaceInfo>,
}))
vi.mock(import('../runtime/runtimeManager'), async () => {
  const file = await import('../../runtime/capabilities/file')
  const { parseLocator } = await import('../../shared/runtimeLocator')
  const runtime = {
    file: {
      stat: file.statEntry,
      mkdir: file.mkdirEntry,
      writeBinary: async (filePath: string, data: Buffer, access: unknown) => {
        frameWrites.access.push(access)
        if (frameWrites.held && path.basename(filePath) === frameWrites.held.name) await frameWrites.held.landed
        await file.writeBinary(filePath, data)
        return filePath
      },
    },
  } as unknown as Runtime
  return {
    resolveLocator: (locator: string) => ({ runtimeId: parseLocator(locator).runtimeId, path: parseLocator(locator).path, runtime }),
  } as unknown as typeof import('../runtime/runtimeManager')
})

const { registerMediaHandlers } = await import('./media')
const {
  DIALOG_OPEN_TRANSCRIPT, MEDIA_SAVE_FRAME, MEDIA_SHOW_AT, MEDIA_TRANSCRIPT_CHOICE_CHANGED, MEDIA_TRANSCRIPT_CHOICE_SET, MEDIA_TRANSCRIPT_CHOICES_GET, MEDIA_TRANSCRIPT_SEARCH,
} = await import('../../shared/ipc-channels')
const { formatLocator } = await import('../../shared/runtimeLocator')

const invoke = (channel: string, ...args: unknown[]) => electron.handlers.get(channel)!({ sender: {} }, ...args)

beforeAll(() => {
  registerMediaHandlers()
})

// Covers: T-U-033
// Requirement: REQ-015: When the user chooses Choose transcript…, the file picker shall offer only the recognized transcript extensions and start in the media's folder when that folder is on this computer.
describe('DIALOG_OPEN_TRANSCRIPT', () => {
  beforeEach(() => {
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/ws/rec/call.vtt'] })
  })

  it('offers the transcript extensions, opens in the media\'s local folder and answers with the picked file', async () => {
    const picked = await invoke(DIALOG_OPEN_TRANSCRIPT, 'ws', '/ws/rec')

    expect(picked).toBe('/ws/rec/call.vtt')
    expect(electron.showOpenDialog).toHaveBeenCalledExactlyOnceWith({
      title: 'Choose Transcript',
      properties: ['openFile'],
      defaultPath: '/ws/rec',
      filters: [{ name: 'Transcripts', extensions: ['vtt', 'srt', 'json', 'txt', 'md', 'docx'] }],
    })
  })

  it.each([
    ['a folder on another computer', 'cooperate-runtime://srv/home/me/rec'],
    ['no folder', undefined],
  ])('opens where the system chooses for %s', async (_name, startIn) => {
    await invoke(DIALOG_OPEN_TRANSCRIPT, 'ws', startIn)

    expect(electron.showOpenDialog.mock.calls[0][0]).not.toHaveProperty('defaultPath')
  })

  it('opens where the system chooses for a folder that is not text', async () => {
    await invoke(DIALOG_OPEN_TRANSCRIPT, 'ws', 42)

    expect(electron.showOpenDialog.mock.calls[0][0]).not.toHaveProperty('defaultPath')
  })

  it.each([
    ['the user cancels', { canceled: true, filePaths: ['/ws/rec/call.vtt'] }],
    ['the picker answers with no file', { canceled: false, filePaths: [] }],
  ])('answers nothing when %s', async (_name, answer) => {
    electron.showOpenDialog.mockResolvedValue(answer)

    await expect(invoke(DIALOG_OPEN_TRANSCRIPT, 'ws', '/ws/rec')).resolves.toBeNull()
  })
})

describe('MEDIA_TRANSCRIPT_SEARCH', () => {
  const cues = [0, 10, 20].map((start, index) => ({ index, start, text: index === 1 ? 'the export button' : 'other words' }))
  const search = (request: unknown) => invoke(MEDIA_TRANSCRIPT_SEARCH, request) as Array<{ start: number, firstCueIndex: number }>

  it('searches the well-formed cues and drops the malformed ones', () => {
    const hits = search({ path: '/ws/a.vtt', mtimeMs: 1, size: 2, cues: [...cues, { bogus: true }, null], query: 'export' })

    expect(hits.map(({ start, firstCueIndex }) => ({ start, firstCueIndex }))).toStrictEqual([{ start: 0, firstCueIndex: 0 }])
  })

  it.each([
    ['a start that is not a number', { index: 1, start: '300', text: 'export' }],
    ['a text that is not text', { index: 1, start: 300, text: ['export'] }],
    ['an index that is not a number', { index: '1', start: 300, text: 'export' }],
  ])('drops a cue with %s', (name, cue) => {
    const hits = search({ path: `/ws/cue-${name}.vtt`, cues: [{ index: 0, start: 0, text: 'the export plan' }, cue], query: 'export' })

    expect(hits.map(({ start }) => start)).toStrictEqual([0])
  })

  it.each([
    ['nothing', null],
    ['an empty request', {}],
    ['no cues', { path: '/ws/a.vtt', query: 'export' }],
    ['a path that is not text', { path: 1, cues, query: 'export' }],
    ['a query that is not text', { path: '/ws/b.vtt', cues, query: 7 }],
  ])('finds nothing for %s', (_name, request) => {
    expect(search(request)).toStrictEqual([])
  })
})

describe('MEDIA_TRANSCRIPT_SEARCH options and changes', () => {
  const spoken = [
    { index: 0, start: 0, text: 'the export plan', speaker: 'Ana' },
    { index: 1, start: 300, text: 'the export button', speaker: 'Ben' },
  ]
  const search = (request: Record<string, unknown>) => invoke(MEDIA_TRANSCRIPT_SEARCH, { query: 'export', ...request }) as Array<{ start: number, startLabel: string }>

  it('finds only the named speaker\'s words', () => {
    expect(search({ path: '/ws/speaker.vtt', cues: spoken, speaker: 'Ben' }).map(({ start }) => start)).toStrictEqual([300])
  })

  it('finds no more than the limit', () => {
    expect(search({ path: '/ws/limit.vtt', cues: spoken, limit: 1 })).toHaveLength(1)
  })

  it('labels times with hours when the recording is an hour or longer', () => {
    expect(search({ path: '/ws/hour.vtt', cues: spoken, duration: 3_600 }).map(({ startLabel }) => startLabel)).toStrictEqual(['0:00:00', '0:05:00'])
  })

  it('ignores a speaker, limit and duration that are not the right kind', () => {
    const hits = search({ path: '/ws/odd-options.vtt', cues: spoken, speaker: 5, limit: 'one', duration: 'long' })

    expect(hits.map(({ start, startLabel }) => ({ start, startLabel }))).toStrictEqual([{ start: 0, startLabel: '0:00' }, { start: 300, startLabel: '5:00' }])
  })

  const first = [{ index: 0, start: 0, text: 'the export plan' }]
  const moved = [{ index: 0, start: 300, text: 'the export button' }]
  const grown = [{ index: 0, start: 0, text: 'other words' }, { index: 1, start: 300, text: 'the export button' }]

  it.each([
    ['its modified time changes', { mtimeMs: 1, size: 10 }, { mtimeMs: 2, size: 10, cues: moved }],
    ['its size changes, with as many cues', { mtimeMs: 1, size: 10 }, { mtimeMs: 1, size: 11, cues: moved }],
    ['no size is sent and its cue count changes', { mtimeMs: 1 }, { mtimeMs: 1, cues: grown }],
  ])('searches a transcript afresh when %s', (name, before, after) => {
    const file = `/ws/changed-${name}.vtt`
    search({ path: file, cues: first, ...before })

    const hits = search({ path: file, ...after })

    expect(hits.map(({ start }) => start)).toStrictEqual([300])
  })
})

// Requirement: REQ-023: When a frame is saved, the frame saver shall create the folder, write the PNG through the workspace's runtime as that workspace, number a clashing name " 2", " 3" before .png up to " 999", and refuse a malformed request or a folder outside the workspace without writing.
describe('T-U-048 MEDIA_SAVE_FRAME', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
  let root: string, workspace: string
  const save = (dir: string, name: string, bytes: unknown = png, workspaceId = 'ws') => invoke(MEDIA_SAVE_FRAME, workspaceId, dir, name, bytes) as Promise<{ path: string } | { error: string }>

  beforeEach(() => {
    root = fs.realpathSync(makeTestTemp('media-frames-'))
    workspace = path.join(root, 'ws')
    fs.mkdirSync(workspace)
    workspaces.set('ws', { rootPath: workspace })
  })

  afterEach(() => {
    workspaces.clear()
    frameWrites.access = []
    frameWrites.held = null
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('creates the folder and writes the frame there', async () => {
    const dir = path.join(workspace, '.cooperate', 'frames', 'chat-1')

    const saved = await save(dir, 'call 0-14-32.png')

    expect(saved).toStrictEqual({ path: path.join(dir, 'call 0-14-32.png') })
    expect(fs.readFileSync(path.join(dir, 'call 0-14-32.png'))).toStrictEqual(png)
  })

  it('never replaces a file: a clashing name becomes " 2", " 3" before .png', async () => {
    const dir = path.join(workspace, 'rec')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'call 0-00-02.png'), 'first')
    fs.writeFileSync(path.join(dir, 'call 0-00-02 2.png'), 'second')

    const saved = await save(dir, 'call 0-00-02.png')

    expect(saved).toStrictEqual({ path: path.join(dir, 'call 0-00-02 3.png') })
    expect(fs.readFileSync(path.join(dir, 'call 0-00-02.png'), 'utf8')).toBe('first')
  })

  it('writes through the workspace\'s runtime as that workspace', async () => {
    await save(workspace, 'a.png')

    expect(frameWrites.access).toStrictEqual([{ ownerWindowId: undefined, scopeId: 'ws' }])
  })

  it('answers with the frame\'s locator on the workspace\'s own computer', async () => {
    workspaces.set('ws-remote', { rootPath: formatLocator({ runtimeId: 'srv_media', path: workspace }) })

    const saved = await save(formatLocator({ runtimeId: 'srv_media', path: workspace }), 'a.png', png, 'ws-remote')

    expect(saved).toStrictEqual({ path: formatLocator({ runtimeId: 'srv_media', path: path.join(workspace, 'a.png') }) })
    expect(fs.readFileSync(path.join(workspace, 'a.png'))).toStrictEqual(png)
  })

  it('numbers up to " 999" and answers write-failed after that, replacing nothing', async () => {
    const dir = path.join(workspace, 'rec')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'a.png'), 'taken')
    for (let n = 2; n <= 998; n++) fs.writeFileSync(path.join(dir, `a ${n}.png`), 'taken')

    await expect(save(dir, 'a.png')).resolves.toStrictEqual({ path: path.join(dir, 'a 999.png') })
    await expect(save(dir, 'a.png')).resolves.toStrictEqual({ error: 'write-failed' })
    expect(fs.readFileSync(path.join(dir, 'a 998.png'), 'utf8')).toBe('taken')
  })

  it('makes a save started while an earlier one is still writing wait its turn', async () => {
    const dir = path.join(workspace, 'rec')
    let land!: () => void
    frameWrites.held = { name: 'a 2.png', landed: new Promise<void>((resolve) => { land = resolve }) }
    const first = save(dir, 'a.png')
    const second = save(dir, 'a.png')
    await first

    const third = save(dir, 'a.png')
    land()

    await expect(Promise.all([second, third])).resolves.toStrictEqual([{ path: path.join(dir, 'a 2.png') }, { path: path.join(dir, 'a 3.png') }])
  })

  it('gives two saves of the same name at once two files', async () => {
    const dir = path.join(workspace, 'rec')

    const saved = await Promise.all([save(dir, 'call 0-00-02.png'), save(dir, 'call 0-00-02.png')])

    expect(saved).toStrictEqual([{ path: path.join(dir, 'call 0-00-02.png') }, { path: path.join(dir, 'call 0-00-02 2.png') }])
  })

  it.each([
    ['outside the workspace', () => path.join(root, 'elsewhere')],
    ['that climbs out of the workspace', () => path.join(workspace, '..', 'elsewhere')],
    ['beside the workspace with its name as a prefix', () => `${workspace}x`],
    ['on another computer, at the same path', () => formatLocator({ runtimeId: 'srv_other', path: workspace })],
  ])('refuses a folder %s and writes nothing', async (_name, dir) => {
    await expect(save(dir(), 'a.png')).resolves.toStrictEqual({ error: 'outside-workspace' })
    expect(fs.readdirSync(root)).toStrictEqual(['ws'])
  })

  it.each(['', 'a/b.png', '..\\b.png', 'a.jpg', '.png', 'a.png.txt'])('refuses the name "%s" and writes nothing', async (name) => {
    await expect(save(workspace, name)).resolves.toStrictEqual({ error: 'bad-name' })
    expect(fs.readdirSync(workspace)).toStrictEqual([])
  })

  it.each([
    ['bytes that are not an image buffer', () => ['ws', workspace, 'a.png', 'not bytes']],
    ['a workspace that is not text', () => [7, workspace, 'a.png', png]],
    ['a folder that is not text', () => ['ws', 7, 'a.png', png]],
    ['a name that is not text', () => ['ws', workspace, 7, png]],
  ])('refuses %s and writes nothing', async (_name, args) => {
    await expect(invoke(MEDIA_SAVE_FRAME, ...args())).resolves.toStrictEqual({ error: 'bad-name' })
    expect(fs.readdirSync(workspace)).toStrictEqual([])
  })

  it('refuses a workspace it does not know', async () => {
    workspaces.clear()

    await expect(save(workspace, 'a.png')).resolves.toStrictEqual({ error: 'outside-workspace' })
  })

  it('answers write-failed when the folder can\'t be made', async () => {
    fs.writeFileSync(path.join(workspace, 'rec'), 'a file where the folder would go')

    await expect(save(path.join(workspace, 'rec'), 'a.png')).resolves.toStrictEqual({ error: 'write-failed' })
  })
})

describe('MEDIA_TRANSCRIPT_CHOICE_SET and MEDIA_TRANSCRIPT_CHOICES_GET', () => {
  // The choices live in main for the whole run, so each test uses a workspace of its own.
  const choose = (workspaceId: unknown, mediaPath: unknown, transcriptPath: unknown) => invoke(MEDIA_TRANSCRIPT_CHOICE_SET, workspaceId, mediaPath, transcriptPath)
  const choices = (workspaceId: unknown) => invoke(MEDIA_TRANSCRIPT_CHOICES_GET, workspaceId)

  it('keeps a choice for the workspace and tells every window', () => {
    choose('ws-choice', '/ws/rec/call.mp4', '/ws/rec/call.vtt')

    expect(choices('ws-choice')).toStrictEqual({ '/ws/rec/call.mp4': '/ws/rec/call.vtt' })
    expect(windows.broadcastToAll).toHaveBeenCalledExactlyOnceWith(MEDIA_TRANSCRIPT_CHOICE_CHANGED, { workspaceId: 'ws-choice', mediaPath: '/ws/rec/call.mp4', transcriptPath: '/ws/rec/call.vtt' })
  })

  it('keeps the workspace\'s other choices when one is added', () => {
    choose('ws-two', '/ws/a.mp4', '/ws/a.vtt')

    choose('ws-two', '/ws/b.mp4', '/ws/b.vtt')

    expect(choices('ws-two')).toStrictEqual({ '/ws/a.mp4': '/ws/a.vtt', '/ws/b.mp4': '/ws/b.vtt' })
  })

  it('tells no window when the choice is the one already kept', () => {
    choose('ws-same', '/ws/a.mp4', '/ws/a.vtt')
    windows.broadcastToAll.mockClear()

    choose('ws-same', '/ws/a.mp4', '/ws/a.vtt')

    expect(windows.broadcastToAll).not.toHaveBeenCalled()
  })

  it('forgets a choice set to none and tells every window', () => {
    choose('ws-clear', '/ws/a.mp4', '/ws/a.vtt')
    windows.broadcastToAll.mockClear()

    choose('ws-clear', '/ws/a.mp4', null)

    expect(choices('ws-clear')).toStrictEqual({})
    expect(windows.broadcastToAll).toHaveBeenCalledExactlyOnceWith(MEDIA_TRANSCRIPT_CHOICE_CHANGED, { workspaceId: 'ws-clear', mediaPath: '/ws/a.mp4', transcriptPath: null })
  })

  it('tells no window when none is chosen for media with no choice', () => {
    choose('ws-none', '/ws/a.mp4', null)

    expect(windows.broadcastToAll).not.toHaveBeenCalled()
  })

  it.each([
    ['a workspace that is not text', 7, '/ws/a.mp4', '/ws/a.vtt'],
    ['media that is not text', 'ws-bad', 7, '/ws/a.vtt'],
    ['a transcript that is neither text nor none', 'ws-bad', '/ws/a.mp4', 7],
    ['a transcript left out', 'ws-bad', '/ws/a.mp4', undefined],
  ])('keeps nothing and tells no window for %s', (_name, workspaceId, mediaPath, transcriptPath) => {
    choose(workspaceId, mediaPath, transcriptPath)

    expect(choices('ws-bad')).toStrictEqual({})
    expect(choices(7)).toStrictEqual({})
    expect(windows.broadcastToAll).not.toHaveBeenCalled()
  })
})

// Showing the moment runs the real shared show action (`../extensions/extensionHostHandlers`); with no
// window open it answers that none can show it, which is enough to see a request get through.
describe('MEDIA_SHOW_AT', () => {
  it.each([
    ['a workspace that is not text', 7, '/ws/rec/call.mp4', 12],
    ['a file that is not text', 'ws', 7, 12],
    ['a time that is not a number', 'ws', '/ws/rec/call.mp4', '12'],
  ])('refuses %s', async (_name, workspaceId, filePath, at) => {
    workspaces.set('ws', { rootPath: '/ws' })
    onTestFinished(() => workspaces.clear())

    await expect(invoke(MEDIA_SHOW_AT, workspaceId, filePath, at)).resolves.toStrictEqual({ ok: false, code: 'bad-args' })
  })

  it('refuses a workspace it does not know', async () => {
    await expect(invoke(MEDIA_SHOW_AT, 'ws-unknown', '/ws/rec/call.mp4', 12)).resolves.toStrictEqual({ ok: false, code: 'outside-workspace' })
  })

  it('passes a known workspace\'s moment to the show action, which answers that no window is open to show it', async () => {
    workspaces.set('ws', { rootPath: '/ws' })
    onTestFinished(() => workspaces.clear())

    await expect(invoke(MEDIA_SHOW_AT, 'ws', '/ws/rec/call.mp4', 12)).resolves.toStrictEqual({ error: 'no-host-window', method: 'cate.media.open' })
  })
})
