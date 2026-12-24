// Dialog and shell handlers — opening and revealing a file, the folder, source-file and Save As pickers, canvas wallpapers and the unsaved-changes, close-terminal and terminal-link questions
// Test Plans: settings-reorg §4.3.4, remote-works-like-local §4.6.1, always-on-server-fixes §4.6.7
// NO-TRACE: opening and revealing a file, the E2E shell observer, the folder, source-file and Save
// As pickers, a wallpaper's size limit and refusals, a joined workspace's wallpaper when its server
// can't take one (Always-On Server GAP-032), this screen's unsaved-changes question, the
// close-terminal and terminal-link questions and the system-given folder check have no unit case.
// The plain confirm dialogs (close canvas, discard job, import, reload workspace, switch agent
// worktree) and the installed fonts are left to E2E (UNIT-005).
//
// The path rules, the kept grants and the wallpaper store are the real modules, with app data in a
// temp folder. The path rules let every workspace read the system temp folder, where this file's
// folders are, so `os.tmpdir()` names a folder of its own while they run. Faked: Electron (its
// dialogs answer as the test sets), the window registry, the runtime (a file grant is a message
// out), the joined server's wallpaper folder (`../serve/joinedWallpapers`, reached over the join),
// and the workspace list (`../workspaceManager`): a workspace only enters it by being opened.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { testTempFolder } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
interface MessageBoxOptions { type?: string, message: string, detail: string, buttons: string[], defaultId: number, cancelId: number, noLink?: boolean }

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  userData: '',
  picked: [] as string[],
  saves: [] as string[],
  showMessageBox: vi.fn<(window: unknown, options: MessageBoxOptions) => Promise<{ response: number }>>(),
  showOpenDialog: vi.fn<(...args: unknown[]) => Promise<Electron.OpenDialogReturnValue>>(),
  showSaveDialog: vi.fn<(...args: unknown[]) => Promise<Electron.SaveDialogReturnValue>>(),
  openPath: vi.fn<(file: string) => Promise<string>>(),
  showItemInFolder: vi.fn<(file: string) => void>(),
}))
const windows = vi.hoisted(() => ({ caller: { id: 1 } as { id: number } | undefined, open: [] as Array<{ id: number }> }))
const server = vi.hoisted(() => ({ keeps: false, fails: false, answer: null as 'not-joined' | null, files: new Map<string, Buffer>(), sent: [] as Array<{ workspaceId: string, name: string, bytes: Buffer }> }))
const forwardFileGrant = vi.hoisted(() => vi.fn<(filePath: string, windowId: number) => void>())
const workspaces = vi.hoisted(() => new Map<string, { id: string, rootPath: string, connection?: unknown }>())

vi.mock(import('electron'), () => ({
  app: { getPath: () => electron.userData },
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
  dialog: {
    showMessageBox: electron.showMessageBox,
    showSaveDialog: electron.showSaveDialog,
    showOpenDialog: electron.showOpenDialog,
  },
  shell: { openPath: electron.openPath, showItemInFolder: electron.showItemInFolder },
}) as unknown as typeof import('electron'))
vi.mock(import('../serve/joinedWallpapers'), () => ({
  joinedWallpaperRoute: () => ({ kind: server.keeps ? 'joined' : 'older', server: 'home-mac' }) as ReturnType<typeof import('../serve/joinedWallpapers').joinedWallpaperRoute>,
  readJoinedWallpaper: async (_workspaceId: string, filePath: string) => server.answer ?? (server.keeps ? server.files.get(filePath) ?? null : null),
  sendJoinedWallpaper: async (workspaceId: string, name: string, bytes: Buffer) => {
    if (server.fails) throw new Error('the server went away')
    server.sent.push({ workspaceId, name, bytes })
    const kept = `/Users/sam/Library/Application Support/CoOperate/canvas-backgrounds/0123456789abcdef${path.extname(name)}`
    server.files.set(kept, bytes)
    return kept
  },
}))
// A workspace on another computer reads its files through that computer's runtime: here, its file host reads the temp folder.
vi.mock(import('../runtime/runtimeManager'), () => ({
  forwardFileGrant,
  runtimes: {
    resolve: (runtimeId: string) => {
      if (runtimeId !== 'srv_ssh') throw new Error(`no runtime ${runtimeId} in this test`)
      return { file: { readBinary: (file: string) => fs.promises.readFile(file) } }
    },
  },
}) as unknown as typeof import('../runtime/runtimeManager'))
vi.mock(import('../workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => workspaces.get(id) as ReturnType<typeof import('../workspaceManager').getWorkspaceInfo>,
  workspaceUsingRoot: (rootPath: string) => [...workspaces.values()].find((workspace) => workspace.rootPath === rootPath) as ReturnType<typeof import('../workspaceManager').workspaceUsingRoot>,
}))
vi.mock(import('../windowRegistry'), () => ({ windowFromEvent: () => windows.caller, listWindows: () => windows.open }) as unknown as typeof import('../windowRegistry'))

const REAL_TEMP = testTempFolder()
electron.userData = fs.realpathSync(fs.mkdtempSync(path.join(REAL_TEMP, 'dialogs-user-data-')))
const { isFolderTheSystemGave, registerDialogHandlers } = await import('./dialogs')
const {
  DIALOG_CHOOSE_SOURCE_FILE, SHELL_OPEN_PATH, SHELL_SHOW_IN_FOLDER, DIALOG_OPEN_FOLDER, DIALOG_OPEN_IMAGE, DIALOG_SAVE_FILE, CANVAS_READ_BACKGROUND_IMAGE,
  DIALOG_CONFIRM_UNSAVED, DIALOG_CONFIRM_CLOSE_TERMINAL, DIALOG_TERMINAL_LINK_OPEN,
} = await import('../../shared/ipc-channels')
const { CANVAS_WALLPAPER_MAX_BYTES, CANVAS_WALLPAPER_PICKER_EXTENSIONS } = await import('../../shared/canvasWallpaper')
const { formatLocator } = await import('../../shared/runtimeLocator')
const { addAllowedRoot, removeAllowedRoot, validatePath } = await import('./pathValidation')
const { listPersistentGrants } = await import('../grantedPathStore')

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const PNG_URL = `data:image/png;base64,${PNG.toString('base64')}`
const SERVER_FOLDER = '/Users/sam/Library/Application Support/CoOperate/canvas-backgrounds'
const invoke = (channel: string, ...args: unknown[]) => electron.handlers.get(channel)!({ sender: {} }, ...args)
const managed = () => (fs.existsSync(path.join(electron.userData, 'canvas-backgrounds')) ? fs.readdirSync(path.join(electron.userData, 'canvas-backgrounds')) : [])
let temp: string, root: string

beforeAll(() => {
  registerDialogHandlers()
})

beforeEach(() => {
  vi.spyOn(os, 'tmpdir').mockReturnValue(path.join(REAL_TEMP, 'dialogs-app-temp'))
  temp = fs.realpathSync(fs.mkdtempSync(path.join(REAL_TEMP, 'dialogs-')))
  root = path.join(temp, 'project')
  fs.mkdirSync(root)
  workspaces.set('ws', { id: 'ws', rootPath: root })
  addAllowedRoot(root, 'ws')
  electron.picked = []
  electron.saves = []
  // The pickers answer with what the test picked; an empty pick is a cancel.
  electron.showOpenDialog.mockImplementation(async () => ({ canceled: electron.picked.length === 0, filePaths: electron.picked }))
  electron.showSaveDialog.mockImplementation(async () => ({ canceled: electron.saves.length === 0, filePath: electron.saves.shift() ?? '' }))
  electron.openPath.mockResolvedValue('There is no application set to open the URL')
  windows.caller = { id: 1 }
  windows.open = []
})

afterEach(() => {
  removeAllowedRoot(root, 'ws')
  workspaces.clear()
  server.keeps = false
  server.answer = null
  server.fails = false
  server.files.clear()
  server.sent = []
  fs.rmSync(temp, { recursive: true, force: true })
  fs.rmSync(path.join(electron.userData, 'canvas-backgrounds'), { recursive: true, force: true })
})

afterAll(() => {
  fs.rmSync(electron.userData, { recursive: true, force: true })
})

describe('SHELL_OPEN_PATH', () => {
  let deck: string
  beforeEach(() => {
    deck = path.join(root, 'deck.pptx')
    fs.writeFileSync(deck, 'deck')
  })

  it('reports that no app can open the file when the caller asks', async () => {
    await expect(invoke(SHELL_OPEN_PATH, deck, 'ws', true)).rejects.toThrow('There is no application set to open the URL')
  })

  it('leaves a file no app can open to the system, without an error', async () => {
    await expect(invoke(SHELL_OPEN_PATH, deck, 'ws')).resolves.toBeUndefined()
    expect(electron.openPath).toHaveBeenCalledExactlyOnceWith(deck)
  })

  it('opens a workspace file for a caller with no window', async () => {
    windows.caller = undefined

    await expect(invoke(SHELL_OPEN_PATH, deck, 'ws')).resolves.toBeUndefined()
    expect(electron.openPath).toHaveBeenCalledExactlyOnceWith(deck)
  })

  it.each([
    ['outside the workspace', () => path.join(temp, 'elsewhere.pptx'), /outside allowed directories/],
    ['on another computer', () => formatLocator({ runtimeId: 'srv_home', path: '/srv/deck.pptx' }), /Cannot open a remote file with a local application/],
  ])('refuses a file %s and opens nothing', async (_name, file, refusal) => {
    await expect(invoke(SHELL_OPEN_PATH, file(), 'ws')).rejects.toThrow(refusal)
    expect(electron.openPath).not.toHaveBeenCalled()
  })
})

describe('SHELL_SHOW_IN_FOLDER', () => {
  let deck: string
  beforeEach(() => {
    deck = path.join(root, 'deck.pptx')
    fs.writeFileSync(deck, 'deck')
  })

  it('reveals a workspace file in the system file manager', async () => {
    await expect(invoke(SHELL_SHOW_IN_FOLDER, deck, 'ws')).resolves.toStrictEqual({ ok: true })
    expect(electron.showItemInFolder).toHaveBeenCalledExactlyOnceWith(deck)
  })

  it('reveals a folder that holds a file the window may read, even outside the workspace', async () => {
    await expect(invoke(SHELL_SHOW_IN_FOLDER, temp, 'ws', deck)).resolves.toStrictEqual({ ok: true })
    expect(electron.showItemInFolder).toHaveBeenCalledExactlyOnceWith(temp)
  })

  it('reveals a workspace file for a caller with no window', async () => {
    windows.caller = undefined

    await expect(invoke(SHELL_SHOW_IN_FOLDER, deck, 'ws')).resolves.toStrictEqual({ ok: true })
    expect(electron.showItemInFolder).toHaveBeenCalledExactlyOnceWith(deck)
  })

  it('refuses a file outside the workspace and reveals nothing', async () => {
    await expect(invoke(SHELL_SHOW_IN_FOLDER, path.join(temp, 'elsewhere.pptx'), 'ws')).rejects.toThrow(/outside allowed directories/)
    expect(electron.showItemInFolder).not.toHaveBeenCalled()
  })

  it('answers that a file on another computer has nothing here to reveal', async () => {
    await expect(invoke(SHELL_SHOW_IN_FOLDER, formatLocator({ runtimeId: 'srv_home', path: '/srv/deck.pptx' }), 'ws')).resolves.toStrictEqual({ ok: false, reason: 'remote' })
    expect(electron.showItemInFolder).not.toHaveBeenCalled()
  })
})

// End-to-end tests turn on CATE_E2E_SHELL_OBSERVE to see what would open, without opening it.
describe('the E2E shell observer', () => {
  const observed = () => (globalThis as { __cateE2EShellActions?: unknown[] }).__cateE2EShellActions
  beforeEach(() => {
    vi.stubEnv('CATE_E2E_SHELL_OBSERVE', '1')
    fs.writeFileSync(path.join(root, 'deck.pptx'), 'deck')
  })
  afterEach(() => {
    delete (globalThis as { __cateE2EShellActions?: unknown[] }).__cateE2EShellActions
  })

  it('records an open instead of opening the file', async () => {
    await invoke(SHELL_OPEN_PATH, path.join(root, 'deck.pptx'), 'ws')

    expect(observed()).toStrictEqual([{ action: 'open', path: path.join(root, 'deck.pptx'), workspaceId: 'ws' }])
    expect(electron.openPath).not.toHaveBeenCalled()
  })

  it('records a reveal instead of revealing the file', async () => {
    await invoke(SHELL_SHOW_IN_FOLDER, path.join(root, 'deck.pptx'), 'ws')

    expect(observed()).toStrictEqual([{ action: 'reveal', path: path.join(root, 'deck.pptx'), workspaceId: 'ws' }])
    expect(electron.showItemInFolder).not.toHaveBeenCalled()
  })
})

describe('DIALOG_OPEN_FOLDER', () => {
  it('asks for a folder, opening where the caller says, and answers with the one picked', async () => {
    electron.picked = [root]

    await expect(invoke(DIALOG_OPEN_FOLDER, temp)).resolves.toBe(root)
    expect(electron.showOpenDialog).toHaveBeenCalledExactlyOnceWith({ properties: ['openDirectory', 'createDirectory'], title: 'Choose Project Folder', defaultPath: temp })
  })

  it.each([
    ['a relative folder', 'project'],
    ['a folder that is not text', 7],
  ])('opens where the system chooses for %s', async (_name, startIn) => {
    electron.picked = [root]

    await invoke(DIALOG_OPEN_FOLDER, startIn)

    expect(electron.showOpenDialog.mock.lastCall![0]).not.toHaveProperty('defaultPath')
  })

  it.each([
    ['the user cancels', { canceled: true, filePaths: [root] }],
    ['the picker answers with no folder', { canceled: false, filePaths: [] }],
  ])('answers nothing when %s', async (_name, answer) => {
    electron.showOpenDialog.mockResolvedValue(answer)

    await expect(invoke(DIALOG_OPEN_FOLDER)).resolves.toBeNull()
  })
})

describe('DIALOG_SAVE_FILE', () => {
  it.each([
    ['the caller\'s path over its name', { defaultPath: '/docs/draft.md', defaultName: 'draft.md' }, '/docs/draft.md'],
    ['the caller\'s name', { defaultName: 'draft.md' }, 'draft.md'],
    ['Untitled.txt when the caller sends nothing', null, 'Untitled.txt'],
  ])('suggests %s', async (_name, payload, defaultPath) => {
    await invoke(DIALOG_SAVE_FILE, payload)

    expect(electron.showSaveDialog).toHaveBeenCalledExactlyOnceWith({ id: 1 }, { title: 'Save File', defaultPath })
  })

  it.each([
    ['the user cancels', () => ({ canceled: true, filePath: path.join(temp, 'draft.md') })],
    ['the dialog answers with no file', () => ({ canceled: false, filePath: '' })],
  ])('answers nothing and grants nothing when %s', async (_name, answer) => {
    electron.showSaveDialog.mockResolvedValue(answer())

    await expect(invoke(DIALOG_SAVE_FILE, { defaultName: 'draft.md' })).resolves.toBeNull()
    expect(forwardFileGrant).not.toHaveBeenCalled()
  })

  it('allows the picked file to the window, keeps it across launches and tells the runtime', async () => {
    const picked = path.join(temp, 'draft.md')
    electron.saves = [picked]

    await expect(invoke(DIALOG_SAVE_FILE, { defaultName: 'draft.md' })).resolves.toBe(picked)
    expect(validatePath(picked, 1)).toBe(picked)
    await expect(listPersistentGrants()).resolves.toContain(picked)
    expect(forwardFileGrant).toHaveBeenCalledExactlyOnceWith(picked, 1)
  })

  it('answers with the real folder\'s path when the file is picked through a folder alias', async () => {
    fs.mkdirSync(path.join(temp, 'real'))
    fs.symlinkSync(path.join(temp, 'real'), path.join(temp, 'alias'))
    electron.saves = [path.join(temp, 'alias', 'draft.md')]

    await expect(invoke(DIALOG_SAVE_FILE, { defaultName: 'draft.md' })).resolves.toBe(path.join(temp, 'real', 'draft.md'))
  })

  it('allows the picked file to every other open window too', async () => {
    const picked = path.join(temp, 'draft.md')
    electron.saves = [picked]
    windows.open = [{ id: 1 }, { id: 2 }]

    await invoke(DIALOG_SAVE_FILE, { defaultName: 'draft.md' })

    expect(validatePath(picked, 2)).toBe(picked)
    expect(forwardFileGrant.mock.calls).toStrictEqual([[picked, 1], [picked, 2]])
  })

  it('answers with the picked path and allows nothing for a caller with no window', async () => {
    const picked = path.join(temp, 'draft.md')
    electron.saves = [picked]
    windows.caller = undefined

    await expect(invoke(DIALOG_SAVE_FILE, { defaultName: 'draft.md' })).resolves.toBe(picked)
    expect(forwardFileGrant).not.toHaveBeenCalled()
    expect(() => validatePath(picked, 1)).toThrow(/outside allowed directories/)
  })
})

// Requirement: REQ-024: When the user picks a canvas wallpaper, an image inside the workspace shall be saved as its relative path without a copy, one outside shall be copied into canvas-backgrounds and saved as the copy's full path, and a non-image or oversized file named in the settings shall not be read.
describe('T-I-081 canvas wallpapers of a workspace on this computer', () => {
  const pick = (file: string) => { electron.picked = [file]; return invoke(DIALOG_OPEN_IMAGE, 'ws') as Promise<string | null> }
  const readImage = (file: string) => invoke(CANVAS_READ_BACKGROUND_IMAGE, file, 'ws')

  it('saves an image inside the workspace as its relative path and copies nothing', async () => {
    fs.mkdirSync(path.join(root, 'art'))
    fs.writeFileSync(path.join(root, 'art', 'bg.png'), PNG)

    await expect(pick(path.join(root, 'art', 'bg.png'))).resolves.toBe(path.join('art', 'bg.png'))
    expect(electron.showOpenDialog).toHaveBeenCalledExactlyOnceWith({ id: 1 }, {
      title: 'Choose Canvas Background Image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: [...CANVAS_WALLPAPER_PICKER_EXTENSIONS] }],
    })
    expect(managed()).toStrictEqual([])
    await expect(readImage('art/bg.png')).resolves.toBe(PNG_URL)
  })

  it('copies an image outside the workspace into canvas-backgrounds and shows the copy after the original goes', async () => {
    const photo = path.join(temp, 'photo.png')
    fs.writeFileSync(photo, PNG)

    const saved = await pick(photo)
    fs.rmSync(photo)

    expect(path.dirname(saved!)).toBe(path.join(electron.userData, 'canvas-backgrounds'))
    expect(managed()).toStrictEqual([path.basename(saved!)])
    await expect(readImage(saved!)).resolves.toBe(PNG_URL)
  })

  it('picks nothing when the picker is cancelled', async () => {
    await expect(invoke(DIALOG_OPEN_IMAGE, 'ws')).resolves.toBeNull()
  })

  it.each([
    ['a non-image, by relative path', () => { fs.writeFileSync(path.join(root, 'secrets.txt'), 'token=abc'); return 'secrets.txt' }],
    ['a non-image, by full path', () => { fs.writeFileSync(path.join(root, 'secrets.txt'), 'token=abc'); return path.join(root, 'secrets.txt') }],
    ['an image over the size limit', () => {
      fs.writeFileSync(path.join(root, 'huge.png'), PNG)
      fs.truncateSync(path.join(root, 'huge.png'), CANVAS_WALLPAPER_MAX_BYTES + 1)
      return 'huge.png'
    }],
    ['a missing image', () => 'missing.png'],
  ])('reads nothing for %s named in the settings', async (_name, file) => {
    await expect(readImage(file())).resolves.toBeNull()
  })
})

describe('canvas wallpapers: limits and refusals', () => {
  const atLimit = (file: string) => { fs.writeFileSync(file, PNG); fs.truncateSync(file, CANVAS_WALLPAPER_MAX_BYTES); return file }

  it('picks nothing when the picker answers with no file', async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [] })

    await expect(invoke(DIALOG_OPEN_IMAGE, 'ws')).resolves.toBeNull()
    expect(managed()).toStrictEqual([])
  })

  it('copies a picked image into canvas-backgrounds for a workspace it does not know', async () => {
    electron.picked = [path.join(temp, 'photo.png')]
    fs.writeFileSync(electron.picked[0], PNG)

    const saved = await invoke(DIALOG_OPEN_IMAGE, 'ws-unknown') as string

    expect(path.dirname(saved)).toBe(path.join(electron.userData, 'canvas-backgrounds'))
  })

  it('reads an image by full path for a workspace it does not know', async () => {
    fs.writeFileSync(path.join(temp, 'photo.png'), PNG)

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, path.join(temp, 'photo.png'), 'ws-unknown')).resolves.toBe(PNG_URL)
  })

  it.each([
    ['a workspace it does not know', 'ws-unknown'],
    ['no workspace', undefined],
  ])('reads nothing for a relative path with %s, even one the process folder holds', async (_name, workspaceId) => {
    fs.writeFileSync(path.join(temp, 'photo.png'), PNG)
    const before = process.cwd()
    process.chdir(temp)
    onTestFinished(() => { process.chdir(before) })

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, 'photo.png', workspaceId)).resolves.toBeNull()
  })

  it('reads an image exactly at the size limit', async () => {
    const shown = await invoke(CANVAS_READ_BACKGROUND_IMAGE, atLimit(path.join(root, 'big.png')), 'ws') as string

    expect(shown.startsWith(`data:image/png;base64,${PNG.toString('base64').slice(0, 20)}`)).toBe(true)
  })

  it.each([
    ['a path that is not text', 7],
    ['no path', undefined],
  ])('reads nothing for %s', async (_name, file) => {
    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, file, 'ws')).resolves.toBeNull()
  })

  it('reads a relative path inside a workspace on another computer through its runtime', async () => {
    workspaces.set('ws-ssh', { id: 'ws-ssh', rootPath: formatLocator({ runtimeId: 'srv_ssh', path: root }), connection: { kind: 'server', runtimeId: 'srv_ssh', host: 'box', user: '' } })
    fs.writeFileSync(path.join(root, 'bg.png'), PNG)

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, 'bg.png', 'ws-ssh')).resolves.toBe(PNG_URL)
  })

  it('reads one exactly at the size limit inside a workspace on another computer', async () => {
    workspaces.set('ws-ssh', { id: 'ws-ssh', rootPath: formatLocator({ runtimeId: 'srv_ssh', path: root }), connection: { kind: 'server', runtimeId: 'srv_ssh', host: 'box', user: '' } })
    atLimit(path.join(root, 'big.png'))

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, 'big.png', 'ws-ssh')).resolves.toMatch(/^data:image\/png;base64,iVBORw0KGgo/)
  })

  it('reads nothing over the size limit inside a workspace on another computer', async () => {
    workspaces.set('ws-ssh', { id: 'ws-ssh', rootPath: formatLocator({ runtimeId: 'srv_ssh', path: root }), connection: { kind: 'server', runtimeId: 'srv_ssh', host: 'box', user: '' } })
    fs.writeFileSync(path.join(root, 'huge.png'), PNG)
    fs.truncateSync(path.join(root, 'huge.png'), CANVAS_WALLPAPER_MAX_BYTES + 1)

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, 'huge.png', 'ws-ssh')).resolves.toBeNull()
  })

  describe('of a joined workspace', () => {
    beforeEach(() => {
      server.keeps = true
      workspaces.set('ws-served', { id: 'ws-served', rootPath: formatLocator({ runtimeId: 'srv_studio', path: '/srv/website-redesign' }), connection: { kind: 'server', runtimeId: 'srv_studio', host: 'home-mac.local', user: 'sam', serverId: 'srv_studio_id' } })
    })

    it.each([
      ['a picked file over the size limit', () => {
        const file = path.join(temp, 'huge.png')
        fs.writeFileSync(file, PNG)
        fs.truncateSync(file, CANVAS_WALLPAPER_MAX_BYTES + 1)
        return file
      }],
      ['a picked folder with an image\'s name', () => { fs.mkdirSync(path.join(temp, 'folder.png')); return path.join(temp, 'folder.png') }],
    ])('sends nothing for %s', async (_name, file) => {
      electron.picked = [file()]

      await expect(invoke(DIALOG_OPEN_IMAGE, 'ws-served')).resolves.toBeNull()
      expect(server.sent).toStrictEqual([])
    })

    it('sends a picked image exactly at the size limit', async () => {
      electron.picked = [atLimit(path.join(temp, 'big.png'))]

      await expect(invoke(DIALOG_OPEN_IMAGE, 'ws-served')).resolves.toBe(`${SERVER_FOLDER}/0123456789abcdef.png`)
      expect(server.sent.map(({ bytes }) => bytes.length)).toStrictEqual([CANVAS_WALLPAPER_MAX_BYTES])
    })

    it('picks nothing, and keeps nothing here, when the server fails to keep the image', async () => {
      server.fails = true
      electron.picked = [path.join(temp, 'sunrise.png')]
      fs.writeFileSync(electron.picked[0], PNG)

      await expect(invoke(DIALOG_OPEN_IMAGE, 'ws-served')).resolves.toBeNull()
      expect(managed()).toStrictEqual([])
    })

    it('shows nothing when the server answers that the workspace is not joined', async () => {
      server.answer = 'not-joined'

      await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, `${SERVER_FOLDER}/aaaaaaaaaaaaaaaa.png`, 'ws-served')).resolves.toBeNull()
    })

    it('shows one the server has exactly at the size limit', async () => {
      server.files.set(`${SERVER_FOLDER}/big.png`, Buffer.alloc(CANVAS_WALLPAPER_MAX_BYTES))

      await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, `${SERVER_FOLDER}/big.png`, 'ws-served')).resolves.toMatch(/^data:image\/png;base64,AAAA/)
    })

    it('shows nothing the server has over the size limit', async () => {
      server.files.set(`${SERVER_FOLDER}/huge.png`, Buffer.alloc(CANVAS_WALLPAPER_MAX_BYTES + 1))

      await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, `${SERVER_FOLDER}/huge.png`, 'ws-served')).resolves.toBeNull()
    })
  })
})

describe('canvas wallpapers of a workspace joined to a server that can\'t take one', () => {
  beforeEach(() => {
    workspaces.set('ws-joined', { id: 'ws-joined', rootPath: formatLocator({ runtimeId: 'srv_home', path: '/srv/project' }), connection: { kind: 'server', runtimeId: 'srv_home', host: 'home-mac', user: '', serverId: 'srv_home_id' } })
  })

  it('picks nothing into this computer\'s canvas-backgrounds', async () => {
    electron.picked = [path.join(temp, 'here.png')]
    fs.writeFileSync(electron.picked[0], PNG)

    await expect(invoke(DIALOG_OPEN_IMAGE, 'ws-joined')).resolves.toBeNull()
    expect(managed()).toStrictEqual([])
  })

  it('never reads a full path from this computer\'s disk', async () => {
    const here = path.join(temp, 'same-name-here.png')
    fs.writeFileSync(here, PNG)

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, here, 'ws-joined')).resolves.toBeNull()
  })

  it('still reads this computer\'s copy for a workspace on a back end of its own', async () => {
    workspaces.set('ws-ssh', { id: 'ws-ssh', rootPath: formatLocator({ runtimeId: 'srv_ssh', path: '/srv/project' }), connection: { kind: 'server', runtimeId: 'srv_ssh', host: 'box', user: '' } })
    const here = path.join(temp, 'same-name-here.png')
    fs.writeFileSync(here, PNG)

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, here, 'ws-ssh')).resolves.toBe(PNG_URL)
  })
})

// Requirement: REQ-037: When a joined workspace's wallpaper is in the server's wallpaper folder, the joined screen shall show it from the server, and a wallpaper picked there shall be sent to the server's folder with the setting naming it there.
describe('T-U-23.4.31 canvas wallpapers of a joined workspace are its server\'s', () => {
  beforeEach(() => {
    server.keeps = true
    workspaces.set('ws-served', { id: 'ws-served', rootPath: formatLocator({ runtimeId: 'srv_studio', path: '/srv/website-redesign' }), connection: { kind: 'server', runtimeId: 'srv_studio', host: 'home-mac.local', user: 'sam', serverId: 'srv_studio_id' } })
  })

  it('reads a wallpaper in the server\'s folder from the server (AC1)', async () => {
    server.files.set(`${SERVER_FOLDER}/aaaaaaaaaaaaaaaa.png`, PNG)

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, `${SERVER_FOLDER}/aaaaaaaaaaaaaaaa.png`, 'ws-served')).resolves.toBe(PNG_URL)
  })

  it('shows nothing for one the server doesn\'t have', async () => {
    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, `${SERVER_FOLDER}/elsewhere.png`, 'ws-served')).resolves.toBeNull()
  })

  it('shows nothing for a name that is not an image, even one the server has', async () => {
    server.files.set(`${SERVER_FOLDER}/notes.txt`, PNG)

    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, `${SERVER_FOLDER}/notes.txt`, 'ws-served')).resolves.toBeNull()
  })

  it('sends a picked image to the server, names it there and keeps none here (AC2)', async () => {
    const picked = path.join(temp, 'sunrise.png')
    fs.writeFileSync(picked, PNG)
    electron.picked = [picked]

    const saved = await invoke(DIALOG_OPEN_IMAGE, 'ws-served')

    expect(saved).toBe(`${SERVER_FOLDER}/0123456789abcdef.png`)
    expect(server.sent).toStrictEqual([{ workspaceId: 'ws-served', name: picked, bytes: PNG }])
    expect(managed()).toStrictEqual([])
    await expect(invoke(CANVAS_READ_BACKGROUND_IMAGE, saved, 'ws-served')).resolves.toBe(PNG_URL)
  })

  it('sends nothing for a picked file that isn\'t a wallpaper image', async () => {
    electron.picked = [path.join(temp, 'notes.png.txt')]
    fs.writeFileSync(electron.picked[0], 'not an image')

    await expect(invoke(DIALOG_OPEN_IMAGE, 'ws-served')).resolves.toBeNull()
    expect(server.sent).toStrictEqual([])
  })

  it('sends nothing when the server can\'t take one', async () => {
    server.keeps = false
    electron.picked = [path.join(temp, 'sunrise.png')]
    fs.writeFileSync(electron.picked[0], PNG)

    await expect(invoke(DIALOG_OPEN_IMAGE, 'ws-served')).resolves.toBeNull()
    expect(server.sent).toStrictEqual([])
  })
})

describe('DIALOG_CHOOSE_SOURCE_FILE', () => {
  it('opens the real file behind a shortcut, keeps it allowed for the window and tells the runtime at once', async () => {
    const original = path.join(temp, 'chosen.csv')
    fs.writeFileSync(original, 'ID,Name\na,Ann\n')
    fs.symlinkSync(original, path.join(temp, 'shortcut.csv'))
    electron.picked = [path.join(temp, 'shortcut.csv')]

    const selected = await invoke(DIALOG_CHOOSE_SOURCE_FILE, 'open', ['csv'])

    expect(selected).toBe(original)
    expect(validatePath(original, 1)).toBe(original)
    await expect(listPersistentGrants()).resolves.toContain(original)
    expect(forwardFileGrant).toHaveBeenCalledExactlyOnceWith(original, 1)
  })

  it('asks again for an occupied name and a dangling shortcut, and leaves the chosen name free', async () => {
    const occupied = path.join(temp, 'occupied.xlsx')
    const dangling = path.join(temp, 'dangling.xlsx')
    const chosen = path.join(temp, 'new.xlsx')
    fs.writeFileSync(occupied, 'existing file')
    fs.symlinkSync(chosen, dangling)
    electron.saves = [occupied, dangling, chosen]
    electron.showMessageBox.mockResolvedValue({ response: 0 })

    await expect(invoke(DIALOG_CHOOSE_SOURCE_FILE, 'create', ['xlsx'])).resolves.toBe(chosen)
    const nameTaken = [{ id: 1 }, { message: 'A file with that name already exists. Choose another name.', type: 'info' }]
    expect(electron.showMessageBox.mock.calls).toStrictEqual([nameTaken, nameTaken])
    expect(fs.readFileSync(occupied, 'utf8')).toBe('existing file')
    expect(fs.existsSync(chosen)).toBe(false)
  })

  it('opens a folder, keeps it allowed for the window and asks for a folder', async () => {
    fs.mkdirSync(path.join(temp, 'exports'))
    electron.picked = [path.join(temp, 'exports')]

    await expect(invoke(DIALOG_CHOOSE_SOURCE_FILE, 'folder', [])).resolves.toBe(path.join(temp, 'exports'))
    expect(electron.showOpenDialog).toHaveBeenCalledExactlyOnceWith({ id: 1 }, { properties: ['openDirectory'], filters: [] })
    expect(validatePath(path.join(temp, 'exports'), 1)).toBe(path.join(temp, 'exports'))
  })

  it('offers only the plain lowercase formats it was sent, named in capitals', async () => {
    electron.picked = []

    await invoke(DIALOG_CHOOSE_SOURCE_FILE, 'open', ['csv', 'XLSX', 7, '.json', 'tsv;rm', 'abcdefghijklm', 'tsv'])

    expect(electron.showOpenDialog).toHaveBeenCalledExactlyOnceWith({ id: 1 }, { properties: ['openFile'], filters: [{ name: 'CSV, TSV', extensions: ['csv', 'tsv'] }] })
  })

  it('offers every file when the formats are not a list', async () => {
    electron.picked = []

    await invoke(DIALOG_CHOOSE_SOURCE_FILE, 'open', 'csv')

    expect(electron.showOpenDialog).toHaveBeenCalledExactlyOnceWith({ id: 1 }, { properties: ['openFile'], filters: [] })
  })

  it('offers the formats in the Save dialog when creating', async () => {
    electron.saves = [path.join(temp, 'new.xlsx')]

    await invoke(DIALOG_CHOOSE_SOURCE_FILE, 'create', ['xlsx'])

    expect(electron.showSaveDialog).toHaveBeenCalledExactlyOnceWith({ id: 1 }, { filters: [{ name: 'XLSX', extensions: ['xlsx'] }] })
  })

  it.each([
    ['a mode it does not know, even with a file picked', 'delete', () => ({ canceled: false, filePaths: [path.join(temp, 'chosen.csv')] })],
    ['a cancelled picker', 'open', () => ({ canceled: true, filePaths: [path.join(temp, 'chosen.csv')] })],
    ['a picker that answers with no file', 'open', () => ({ canceled: false, filePaths: [] })],
  ])('chooses nothing for %s', async (_name, mode, answer) => {
    fs.writeFileSync(path.join(temp, 'chosen.csv'), 'ID\n')
    electron.showOpenDialog.mockResolvedValue(answer())

    await expect(invoke(DIALOG_CHOOSE_SOURCE_FILE, mode, ['csv'])).resolves.toBeNull()
    expect(forwardFileGrant).not.toHaveBeenCalled()
  })

  it.each([
    ['a cancelled Save dialog', () => ({ canceled: true, filePath: path.join(temp, 'new.xlsx') })],
    ['a Save dialog that answers with no file', () => ({ canceled: false, filePath: '' })],
  ])('creates nothing for %s', async (_name, answer) => {
    electron.showSaveDialog.mockResolvedValue(answer())

    await expect(invoke(DIALOG_CHOOSE_SOURCE_FILE, 'create', ['xlsx'])).resolves.toBeNull()
    expect(forwardFileGrant).not.toHaveBeenCalled()
  })

  it('chooses nothing for a caller with no window', async () => {
    electron.picked = [path.join(temp, 'chosen.csv')]
    fs.writeFileSync(electron.picked[0], 'ID\n')
    windows.caller = undefined

    await expect(invoke(DIALOG_CHOOSE_SOURCE_FILE, 'open', ['csv'])).resolves.toBeNull()
    expect(electron.showOpenDialog).not.toHaveBeenCalled()
  })
})

// Covers: T-U-23.3.22
// Requirement: REQ-017: When a panel another screen has unsaved edits in is closed, the question shall name that screen (several as a list) and the file (several counted), offer Close Anyway and Cancel with Cancel the default, and close only on Close Anyway; this screen's own edits keep Save, Don't Save and Cancel.
describe('DIALOG_CONFIRM_UNSAVED', () => {
  const ask = (payload: unknown) => invoke(DIALOG_CONFIRM_UNSAVED, payload)
  const shown = () => electron.showMessageBox.mock.lastCall![1]

  it('names one screen and the file, and offers Close Anyway or Cancel with Cancel the default', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 0 })

    await expect(ask({ fileName: 'notes.txt', elsewhere: { screens: ['Made-up Laptop'] } })).resolves.toBe('discard')
    expect(shown()).toStrictEqual({
      type: 'warning',
      message: 'Made-up Laptop has unsaved edits in notes.txt.',
      detail: 'Closing it here closes it there too, and those edits are lost.',
      buttons: ['Close Anyway', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    })
  })

  it.each([1, 2])('cancels on any answer but Close Anyway (answer %i)', async (response) => {
    electron.showMessageBox.mockResolvedValue({ response })

    await expect(ask({ fileName: 'notes.txt', elsewhere: { screens: ['Made-up Laptop'] } })).resolves.toBe('cancel')
  })

  it('lists several screens and counts the files', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 1 })

    await ask({ fileCount: 2, multiple: true, elsewhere: { screens: ['Made-up Laptop', 'Made-up Studio'] } })

    expect(shown()).toMatchObject({
      message: 'Made-up Laptop and Made-up Studio have unsaved edits in 2 files.',
      detail: 'Closing them here closes them there too, and those edits are lost.',
    })
  })

  it('names only the screens sent as text', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 1 })

    await ask({ fileName: 'notes.txt', elsewhere: { screens: ['Made-up Laptop', '', 7, ['Made-up Studio']] } })

    expect(shown().message).toBe('Made-up Laptop has unsaved edits in notes.txt.')
  })

  it.each([
    ['several screens and a named file', { fileName: 'notes.txt', elsewhere: { screens: ['Made-up Laptop', 'Made-up Studio'] } }, 'Made-up Laptop and Made-up Studio have unsaved edits in notes.txt.'],
    ['one screen and counted files', { fileCount: 2, multiple: true, elsewhere: { screens: ['Made-up Laptop'] } }, 'Made-up Laptop has unsaved edits in 2 files.'],
    ['no screen named', { fileName: 'notes.txt', elsewhere: { screens: [] } }, 'Another screen has unsaved edits in notes.txt.'],
    ['screens that are not a list', { fileName: 'notes.txt', elsewhere: { screens: 'Made-up Laptop' } }, 'Another screen has unsaved edits in notes.txt.'],
  ])('words the question for %s', async (_name, payload, message) => {
    electron.showMessageBox.mockResolvedValue({ response: 1 })

    await ask(payload)

    expect(shown().message).toBe(message)
  })

  it('keeps Save, Don\'t Save and Cancel for this screen\'s own edits', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 2 })

    await ask({ fileName: 'notes.txt', filePath: '/docs/notes.txt' })

    expect(shown()).toStrictEqual({
      type: 'warning',
      message: 'Do you want to save the changes you made to notes.txt?',
      detail: '/docs/notes.txt\n\nYour changes will be lost if you don\'t save them.',
      buttons: ['Save', 'Don\'t Save', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
    })
  })
})

describe('DIALOG_CONFIRM_UNSAVED for this screen\'s own edits', () => {
  const ask = (payload: unknown) => invoke(DIALOG_CONFIRM_UNSAVED, payload)
  const shown = () => electron.showMessageBox.mock.lastCall![1]

  it.each([[0, 'save'], [1, 'discard'], [2, 'cancel']])('answers %i as %s', async (response, answer) => {
    electron.showMessageBox.mockResolvedValue({ response })

    await expect(ask({ fileName: 'notes.txt' })).resolves.toBe(answer)
  })

  it.each([
    ['a named file', { fileName: 'notes.txt', filePath: '/docs/notes.txt' }, 'Do you want to save the changes you made to notes.txt?', '/docs/notes.txt\n\nYour changes will be lost if you don\'t save them.'],
    ['a counted set of files', { fileCount: 3, multiple: true }, 'Do you want to save the changes you made to 3 files?', 'Your changes will be lost if you don\'t save them.'],
    ['several unnamed files', { multiple: true }, 'Do you want to save the changes you made to these files?', 'Your changes will be lost if you don\'t save them.'],
    ['an untitled file', { fileName: 'Untitled' }, 'Do you want to save the changes you made to Untitled?', 'This file has not been saved yet. Save will prompt for a location.\n\nYour changes will be lost if you don\'t save them.'],
    ['no details at all', null, 'Do you want to save the changes you made to this file?', 'This file has not been saved yet. Save will prompt for a location.\n\nYour changes will be lost if you don\'t save them.'],
  ])('asks about %s', async (_name, payload, message, detail) => {
    electron.showMessageBox.mockResolvedValue({ response: 2 })

    await ask(payload)

    expect(shown()).toMatchObject({ message, detail })
  })
})

describe('DIALOG_CONFIRM_CLOSE_TERMINAL', () => {
  const ask = (payload: unknown) => invoke(DIALOG_CONFIRM_CLOSE_TERMINAL, payload)
  const shown = () => electron.showMessageBox.mock.lastCall![1]

  it('names the running process for one terminal, with Cancel the default', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 1 })

    await expect(ask({ count: 1, processName: ' npm run dev ' })).resolves.toBe('cancel')
    expect(shown()).toStrictEqual({
      type: 'warning',
      message: '“npm run dev” is still running. Close this terminal?',
      detail: 'The process running in this terminal will be terminated.',
      buttons: ['Close', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    })
  })

  it('closes on Close', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 0 })

    await expect(ask({ count: 1 })).resolves.toBe('close')
  })

  it.each([
    ['several terminals, even with a process named', { count: 3, processName: 'vim' }, 'Close 3 terminals that are still running?', 'The processes running in these terminals will be terminated.'],
    ['one terminal with no process named', { count: 1, processName: '  ' }, 'This terminal is still running. Close it?', 'The process running in this terminal will be terminated.'],
    ['a count below one', { count: 0, processName: 'vim' }, '“vim” is still running. Close this terminal?', 'The process running in this terminal will be terminated.'],
    ['no details at all', null, 'This terminal is still running. Close it?', 'The process running in this terminal will be terminated.'],
  ])('asks about %s', async (_name, payload, message, detail) => {
    electron.showMessageBox.mockResolvedValue({ response: 1 })

    await ask(payload)

    expect(shown()).toMatchObject({ message, detail })
  })
})

describe('DIALOG_TERMINAL_LINK_OPEN', () => {
  const ask = (payload: unknown) => invoke(DIALOG_TERMINAL_LINK_OPEN, payload)

  it('asks where to open the link, showing it, with On Canvas the default', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 2 })

    await ask({ url: 'http://localhost:5173' })

    expect(electron.showMessageBox).toHaveBeenCalledExactlyOnceWith({ id: 1 }, {
      type: 'question',
      message: 'Open link',
      detail: 'http://localhost:5173\n\nYou can change this later in Global Settings → Browser.',
      buttons: ['On Canvas', 'In System Browser', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
    })
  })

  it.each([[0, 'canvas'], [1, 'external'], [2, 'cancel']])('answers %i as %s', async (response, answer) => {
    electron.showMessageBox.mockResolvedValue({ response })

    await expect(ask({ url: 'http://localhost:5173' })).resolves.toBe(answer)
  })

  it('shows no link when none was sent', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 2 })

    await ask(null)

    expect(electron.showMessageBox.mock.lastCall![1].detail).toBe('\n\nYou can change this later in Global Settings → Browser.')
  })
})

describe('isFolderTheSystemGave', () => {
  it('is true for a folder', async () => {
    await expect(isFolderTheSystemGave(temp)).resolves.toBe(true)
  })

  it('is false for a file', async () => {
    fs.writeFileSync(path.join(temp, 'a.txt'), 'a')

    await expect(isFolderTheSystemGave(path.join(temp, 'a.txt'))).resolves.toBe(false)
  })
})
