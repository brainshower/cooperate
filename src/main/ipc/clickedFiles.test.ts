// Clicked files — a clicked link to a file outside the workspace allows that file for the window
// Test Plan: panel-links §4.1
// The path rules (`./pathValidation`) and the kept grants (`../grantedPathStore`, in a temp
// folder) are the real modules. The path rules let every workspace read the system temp folder,
// where this file's folders are, so `os.tmpdir()` names a folder of its own while they run. Faked: Electron (its shell opens folders), the runtime, whose
// grant to the workspace's computer is a message out, and the workspace list
// (`../workspaceManager`): a workspace only enters it by being opened through the app.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

const electron = vi.hoisted(() => ({
  userData: '',
  openPath: vi.fn<(folder: string) => Promise<string>>(),
}))
const runtime = vi.hoisted(() => ({ forwardFileGrantSettled: vi.fn<(locator: string, windowId: number) => Promise<void>>() }))
const workspaces = vi.hoisted(() => new Map<string, { rootPath: string }>())

vi.mock(import('electron'), () => ({
  app: { getPath: () => electron.userData },
  shell: { openPath: electron.openPath },
}) as unknown as typeof import('electron'))
vi.mock(import('../workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => workspaces.get(id) as ReturnType<typeof import('../workspaceManager').getWorkspaceInfo>,
}))
vi.mock(import('../runtime/runtimeManager'), () => ({ forwardFileGrantSettled: runtime.forwardFileGrantSettled }) as unknown as typeof import('../runtime/runtimeManager'))

electron.userData = fs.realpathSync(makeTestTemp('clicked-user-data-'))
const { allowClickedFile, notePanelLinkClick } = await import('./clickedFiles')
const { addAllowedRoot, removeAllowedRoot, validatePath } = await import('./pathValidation')
const { listPersistentGrants } = await import('../grantedPathStore')

const REAL_TEMP = testTempFolder()
const WINDOW = 7
const REMOTE_FILE = 'cooperate-runtime://srv_a1/home/dev/notes.md'
let outside: string, root: string, theme: string

beforeEach(() => {
  vi.spyOn(os, 'tmpdir').mockReturnValue(path.join(REAL_TEMP, 'clicked-app-temp'))
  outside = fs.realpathSync(fs.mkdtempSync(path.join(REAL_TEMP, 'clicked-outside-')))
  root = fs.realpathSync(fs.mkdtempSync(path.join(REAL_TEMP, 'clicked-workspace-')))
  fs.mkdirSync(path.join(outside, 'ideas'))
  theme = path.join(outside, 'ideas', 'theme.md')
  fs.writeFileSync(theme, '# Theme\n')
  fs.writeFileSync(path.join(outside, 'ideas', 'beside.md'), '# Beside\n')
  fs.writeFileSync(path.join(root, 'inside.md'), '# Inside\n')
  workspaces.set('ws', { rootPath: root })
  workspaces.set('remote', { rootPath: 'cooperate-runtime://srv_a1/srv/proj' })
  workspaces.set('remote-slash', { rootPath: 'cooperate-runtime://srv_a1/srv/slash/' })
  workspaces.set('remote-slashes', { rootPath: 'cooperate-runtime://srv_a1/srv/slashes//' })
  addAllowedRoot(root, 'ws')
  electron.openPath.mockResolvedValue('')
  runtime.forwardFileGrantSettled.mockResolvedValue()
})

afterEach(() => {
  removeAllowedRoot(root, 'ws')
  workspaces.clear()
  fs.rmSync(outside, { recursive: true, force: true })
  fs.rmSync(root, { recursive: true, force: true })
})

afterAll(() => {
  fs.rmSync(electron.userData, { recursive: true, force: true })
})

const click = (locator: unknown, extra: Partial<Parameters<typeof allowClickedFile>[0]> = {}) =>
  allowClickedFile({ windowId: WINDOW, workspaceId: 'ws', locator, clicked: true, ...extra })

// Requirement: REQ-008.1, REQ-008.2, REQ-008.3, REQ-008.5: When the user clicks a link to a file outside the workspace's folders, the clicking window shall be allowed that exact file, never its folder, kept across launches and allowed on the workspace's computer before the answer comes back; a folder there shall open in the system file manager, and on a remote workspace only the remote computer shall be told.
describe('T-U-023 a clicked file outside the workspace', () => {
  it('allows that exact file for the clicking window only', async () => {
    await expect(click(theme)).resolves.toStrictEqual({ locator: theme })

    expect(validatePath(theme, WINDOW)).toBe(theme)
    expect(() => validatePath(theme, WINDOW + 1)).toThrow(/outside allowed directories/)
    expect(() => validatePath(path.join(outside, 'ideas', 'beside.md'), WINDOW)).toThrow(/outside allowed directories/)
  })

  it('keeps the file allowed across launches and tells the workspace\'s computer', async () => {
    await click(theme)

    await expect(listPersistentGrants()).resolves.toContain(theme)
    expect(runtime.forwardFileGrantSettled).toHaveBeenCalledExactlyOnceWith(theme, WINDOW)
  })

  it('answers with the same real file it allows when the link goes through a folder alias', async () => {
    const alias = path.join(outside, 'alias')
    fs.symlinkSync(path.join(outside, 'ideas'), alias, process.platform === 'win32' ? 'junction' : 'dir')

    await expect(click(path.join(alias, 'theme.md'))).resolves.toStrictEqual({ locator: theme })
    expect(validatePath(theme, WINDOW)).toBe(theme)
  })

  it('opens a folder outside the workspace in the system file manager and allows nothing', async () => {
    const ideas = path.join(outside, 'ideas')

    await expect(click(ideas)).resolves.toBe('folder')
    expect(electron.openPath).toHaveBeenCalledExactlyOnceWith(ideas)
    expect(() => validatePath(theme, WINDOW)).toThrow(/outside allowed directories/)
  })

  it('answers none when the system can\'t open the folder', async () => {
    electron.openPath.mockResolvedValue('no application')

    await expect(click(path.join(outside, 'ideas'))).resolves.toBe('none')
  })

  it('on a remote workspace allows the exact file on its own computer only, and keeps nothing here', async () => {
    await expect(click(REMOTE_FILE, { workspaceId: 'remote' })).resolves.toStrictEqual({ locator: REMOTE_FILE })
    expect(runtime.forwardFileGrantSettled).toHaveBeenCalledExactlyOnceWith(REMOTE_FILE, WINDOW)
    await expect(listPersistentGrants()).resolves.not.toContain(REMOTE_FILE)
    expect(electron.openPath).not.toHaveBeenCalled()
  })

  it('answers only once the workspace\'s computer holds the grant, so the read that follows is not refused', async () => {
    let landed!: () => void
    const granted = new Promise<void>((resolve) => { landed = resolve })
    runtime.forwardFileGrantSettled.mockReturnValue(granted)
    let answered = false
    const answer = click(theme).then((value) => { answered = true; return value })
    await vi.waitFor(() => { expect(runtime.forwardFileGrantSettled).toHaveBeenCalledWith(theme, WINDOW) })
    await Promise.resolve()
    const answeredBeforeGrant = answered

    landed()

    await expect(answer).resolves.toStrictEqual({ locator: theme })
    expect(answeredBeforeGrant).toBe(false)
  })
})

// Each test has its own workspace, since an extension panel's click is kept per workspace.
// Requirement: REQ-008.4: If a window asks to allow a file outside the workspace without its own click, then nothing shall be allowed unless an extension panel in the same workspace was just clicked, and then only once for that click.
describe('T-U-024 an extension panel\'s click', () => {
  const panelWorkspace = (id: string) => { workspaces.set(id, { rootPath: root }); return id }

  it('allows nothing without a click', async () => {
    const workspaceId = panelWorkspace('ws-no-click')

    await expect(click(theme, { workspaceId, clicked: false, now: 1_000 })).resolves.toBe('none')
  })

  it('lets the window allow one file shortly after it', async () => {
    const workspaceId = panelWorkspace('ws-in-time')
    notePanelLinkClick(workspaceId, 20_000)

    await expect(click(theme, { workspaceId, clicked: false, now: 20_100 })).resolves.toStrictEqual({ locator: theme })
  })

  it('lets the window allow one file exactly ten seconds after it', async () => {
    const workspaceId = panelWorkspace('ws-at-limit')
    notePanelLinkClick(workspaceId, 1_000)

    await expect(click(theme, { workspaceId, clicked: false, now: 11_000 })).resolves.toStrictEqual({ locator: theme })
  })

  it('allows nothing more than ten seconds after it', async () => {
    const workspaceId = panelWorkspace('ws-late')
    notePanelLinkClick(workspaceId, 1_000)

    await expect(click(theme, { workspaceId, clicked: false, now: 11_001 })).resolves.toBe('none')
  })

  it('allows nothing in another workspace', async () => {
    const workspaceId = panelWorkspace('ws-other')
    notePanelLinkClick(panelWorkspace('ws-clicked'), 20_000)

    await expect(click(theme, { workspaceId, clicked: false, now: 20_100 })).resolves.toBe('none')
  })

  it('is used up by the file it allows', async () => {
    const workspaceId = panelWorkspace('ws-used')
    notePanelLinkClick(workspaceId, 20_000)
    await click(theme, { workspaceId, clicked: false, now: 20_100 })

    await expect(click(path.join(outside, 'ideas', 'beside.md'), { workspaceId, clicked: false, now: 20_200 })).resolves.toBe('none')
  })
})

// Requirement: REQ-008.1, REQ-008.2, REQ-008.6: If a clicked path is not an existing file or folder outside the workspace's folders, given as an absolute path on the workspace's computer, then nothing shall be allowed and nothing shall open.
describe('T-U-025 nothing is allowed', () => {
  it.each([
    ['a path inside the workspace', () => path.join(root, 'inside.md'), 'ws'],
    ['a missing file inside the workspace', () => path.join(root, 'missing.md'), 'ws'],
    ['a missing file outside it', () => path.join(outside, 'missing.md'), 'ws'],
    ['a relative path', () => 'docs/a.md', 'ws'],
    ['another computer\'s path', () => REMOTE_FILE, 'ws'],
    ['a path in a remote workspace\'s own folder', () => 'cooperate-runtime://srv_a1/srv/proj/a.md', 'remote'],
    ['a remote workspace\'s folder itself', () => 'cooperate-runtime://srv_a1/srv/proj', 'remote'],
    ['a path in a remote workspace\'s folder written with a trailing slash', () => 'cooperate-runtime://srv_a1/srv/slash/a.md', 'remote-slash'],
    ['a path in a remote workspace\'s folder written with two trailing slashes', () => 'cooperate-runtime://srv_a1/srv/slashes/a.md', 'remote-slashes'],
    ['a relative path that names a file outside from the app\'s working folder', () => path.relative(process.cwd(), theme), 'ws'],
    ['a relative path that names a folder outside from the app\'s working folder', () => `${path.relative(process.cwd(), path.join(outside, 'ideas'))}/`, 'ws'],
    ['a path that is not text', () => 42, 'ws'],
    ['an unknown workspace', () => theme, 'unknown'],
    ['no path', () => undefined, 'ws'],
    ['an empty path', () => '', 'ws'],
  ])('for %s', async (_name, locator, workspaceId) => {
    await expect(click(locator(), { workspaceId })).resolves.toBe('none')
    expect(runtime.forwardFileGrantSettled).not.toHaveBeenCalled()
    expect(electron.openPath).not.toHaveBeenCalled()
  })

  // A named pipe stands for anything on disk that is neither a file nor a folder.
  it.skipIf(process.platform === 'win32')('for something outside that is neither a file nor a folder', async () => {
    const pipe = path.join(outside, 'pipe')
    execFileSync('mkfifo', [pipe])

    await expect(click(pipe)).resolves.toBe('none')
    expect(() => validatePath(pipe, WINDOW)).toThrow(/outside allowed directories/)
    expect(electron.openPath).not.toHaveBeenCalled()
  })

  it('for a file in another folder the workspace may already read', async () => {
    addAllowedRoot(path.join(outside, 'ideas'), 'ws')
    onTestFinished(() => removeAllowedRoot(path.join(outside, 'ideas'), 'ws'))

    await expect(click(theme)).resolves.toBe('none')
    expect(runtime.forwardFileGrantSettled).not.toHaveBeenCalled()
  })
})
