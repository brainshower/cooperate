import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { WORKSPACE_ABOUT_SET, WORKSPACE_ABOUT_OPEN } from '../shared/ipc-channels'
const fixture = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: any[]) => Promise<any>>(), notify: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: (...args: any[]) => Promise<any>) => fixture.handlers.set(channel, handler) } }))
vi.mock('./workspaceManager', () => ({ getWorkspaceInfo: () => ({ id: 'ws', rootPath: fixture.root }) }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn(), windowFromEvent: () => undefined }))
vi.mock('./ipc/pathValidation', () => ({ grantFileAccess: vi.fn() }))
vi.mock('./grantedPathStore', () => ({ recordPersistentGrant: vi.fn() }))
vi.mock('../skills/main/skillsChanges', () => ({ notifySkillsAdded: fixture.notify }))
vi.mock('./workspaceFileRuntime', () => ({ workspaceFileRuntime: () => ({ runtime: { file: {
  homeDirectory: async () => temp, readFile: (file: string) => fs.readFile(file, 'utf8'), mkdir: (dir: string) => fs.mkdir(dir, { recursive: true }), writeFile: (file: string, value: string) => fs.writeFile(file, value), remove: (file: string) => fs.rm(file, { force: true }),
} } }) }))
import { mirrorWorkspaceAbout, readWorkspaceAbout, refreshWorkspaceAbout, registerWorkspaceAboutHandlers, releaseWorkspaceAbout } from './workspaceAbout'
import { BRAND } from '../shared/brand'
import { makeTestTemp } from '../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName
registerWorkspaceAboutHandlers()
let temp: string
const invoke = (channel: string, ...args: unknown[]) => fixture.handlers.get(channel)!({}, 'ws', ...args)
beforeEach(async () => {
  temp = makeTestTemp('workspace-about-')
  fixture.root = path.join(temp, 'project'); await fs.mkdir(fixture.root)
  fixture.notify.mockClear()
})
afterEach(async () => { releaseWorkspaceAbout(fixture.root); await fs.rm(temp, { recursive: true, force: true }) })
test('phase17 T-I-073 saving, clearing and mirroring change no project instruction file', async () => {
  // Byte-compare the project's own instruction files in the main checkout and a worktree.
  const protectedFiles = ['AGENTS.md', 'CLAUDE.md', 'AGENTS.override.md']
  const checkout = path.join(temp, 'worktree'); await fs.mkdir(checkout)
  for (const folder of [fixture.root, checkout]) {
    for (const file of protectedFiles) await fs.writeFile(path.join(folder, file), `Project instructions in ${file}`)
  }
  const unchanged = async () => {
    for (const folder of [fixture.root, checkout]) {
      for (const file of protectedFiles) {
        await expect(fs.readFile(path.join(folder, file), 'utf8')).resolves.toBe(`Project instructions in ${file}`)
      }
    }
  }
  const owned = path.join(fixture.root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/AGENTS.md`)
  const mirrored = path.join(checkout, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/AGENTS.md`)

  // Save writes only the app-owned file.
  await expect(invoke(WORKSPACE_ABOUT_SET, 'Describe the workspace')).resolves.toStrictEqual({ ok: true })
  await expect(fs.readFile(owned, 'utf8')).resolves.toBe('Describe the workspace')
  expect(fixture.notify).toHaveBeenCalledWith({ scope: 'workspace', cwd: fixture.root, workspaceId: 'ws' })
  await unchanged()
  // Mirroring writes only the worktree's app-owned copy.
  await mirrorWorkspaceAbout(fixture.root, checkout)
  await expect(fs.readFile(mirrored, 'utf8')).resolves.toBe('Describe the workspace')
  await unchanged()
  // Clearing removes both app-owned copies and nothing else.
  await invoke(WORKSPACE_ABOUT_SET, '')
  await expect(fs.stat(owned)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.stat(mirrored)).rejects.toMatchObject({ code: 'ENOENT' })
  await unchanged()

  // A mirror target whose .cooperate/agent is a link back to the project root is refused,
  // so the mirror can't overwrite the project's AGENTS.md through it.
  await invoke(WORKSPACE_ABOUT_SET, 'Managed text')
  const linked = path.join(temp, 'linked-checkout'); await fs.mkdir(path.join(linked, TEST_PROJECT_DIR), { recursive: true })
  await fs.writeFile(path.join(linked, 'AGENTS.md'), 'Project-owned')
  await fs.symlink('..', path.join(linked, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}`))
  await expect(mirrorWorkspaceAbout(fixture.root, linked)).rejects.toThrow('symbolic link')
  await expect(fs.readFile(path.join(linked, 'AGENTS.md'), 'utf8')).resolves.toBe('Project-owned')
  await unchanged()
})
test('Open in editor creates an empty description and refuses unrelated files', async () => {
  const file = await invoke(WORKSPACE_ABOUT_OPEN)
  expect(file).toBe(path.join(fixture.root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/AGENTS.md`))
  await expect(fs.readFile(file, 'utf8')).resolves.toBe('')
  await expect(invoke(WORKSPACE_ABOUT_OPEN, path.join(temp, 'unrelated.md'))).rejects.toThrow('Not an instructions file')
})
test('phase17 T-I-072 lists the actual file read in each folder, closest first, and warns about the override', async () => {
  await fs.writeFile(path.join(fixture.root, 'AGENTS.md'), 'A')
  await fs.writeFile(path.join(fixture.root, 'AGENTS.override.md'), 'Override')
  await fs.writeFile(path.join(fixture.root, 'CLAUDE.md'), 'C')
  await fs.writeFile(path.join(temp, 'CLAUDE.MD'), 'Parent')
  await fs.mkdir(path.join(fixture.root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}`), { recursive: true })
  await fs.writeFile(path.join(fixture.root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/AGENTS.override.md`), 'Owned override')
  const snapshot = await readWorkspaceAbout('ws')
  expect(snapshot.also.slice(0, 2).map(file => file.toLowerCase())).toStrictEqual([path.join(fixture.root, 'AGENTS.override.md'), path.join(temp, 'CLAUDE.MD')].map(file => file.toLowerCase()))
  expect(snapshot.override).toBe(path.join(fixture.root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/AGENTS.override.md`))
})
test('phase17 T-I-074 mirrors About into a worktree on start and after edits, and removes a cleared copy', async () => {
  const checkout = path.join(temp, 'worktree'); await fs.mkdir(checkout)
  await invoke(WORKSPACE_ABOUT_SET, 'First')
  await mirrorWorkspaceAbout(fixture.root, checkout)
  const copy = path.join(checkout, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/AGENTS.md`)
  await expect(fs.readFile(copy, 'utf8')).resolves.toBe('First')
  await invoke(WORKSPACE_ABOUT_SET, 'Second')
  await expect(fs.readFile(copy, 'utf8')).resolves.toBe('Second')
  await invoke(WORKSPACE_ABOUT_SET, '')
  await expect(fs.stat(copy)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('phase17 T-I-074 an outside edit or removal of the main file updates or removes the worktree copy', async () => {
  const directory = path.join(fixture.root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}`)
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(directory, 'AGENTS.md'), 'Start')
  await refreshWorkspaceAbout('ws')
  const checkout = path.join(temp, 'worktree'); await fs.mkdir(checkout)
  await mirrorWorkspaceAbout(fixture.root, checkout)
  const copy = path.join(checkout, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/AGENTS.md`)
  await expect(fs.readFile(copy, 'utf8')).resolves.toBe('Start')
  await fs.writeFile(path.join(directory, 'AGENTS.md'), 'Edited outside')
  await vi.waitFor(async () => await expect(fs.readFile(copy, 'utf8')).resolves.toBe('Edited outside'), { timeout: 5000 })
  await fs.rm(path.join(directory, 'AGENTS.md'))
  await vi.waitFor(async () => await expect(fs.stat(copy).catch(() => null)).resolves.toBeNull(), { timeout: 5000 })
})

test('phase17 T-I-075 observes a local outside edit after registration without a settings GET', async () => {
  const directory = path.join(fixture.root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}`)
  await fs.mkdir(directory, { recursive: true })
  await refreshWorkspaceAbout('ws')
  await fs.writeFile(path.join(directory, 'AGENTS.md'), 'Outside edit')
  await vi.waitFor(() => expect(fixture.notify).toHaveBeenCalledWith({ scope: 'workspace', cwd: fixture.root, workspaceId: 'ws' }), { timeout: 5000 })
})

test('phase17 T-I-072 returns the remote home as a runtime locator', async () => {
  const root = fixture.root
  fixture.root = `cooperate-runtime://srv_test${root}`
  await fs.writeFile(path.join(temp, 'AGENTS.md'), 'Parent')
  const snapshot = await readWorkspaceAbout('ws')
  expect(snapshot.home).toBe(`cooperate-runtime://srv_test${temp}`)
  expect(snapshot.also).toContain(`cooperate-runtime://srv_test${temp}/AGENTS.md`)
})

test('phase17 T-I-072 returns an empty effective-file list when no ancestor contains instructions', async () => {
  const read=vi.spyOn(fs,'readFile').mockRejectedValue(new Error('ENOENT'))
  try { expect((await readWorkspaceAbout('ws')).also).toStrictEqual([]) } finally {read.mockRestore()}
})
