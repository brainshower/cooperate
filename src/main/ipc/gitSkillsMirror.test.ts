// Git worktree handlers — a new worktree is given the workspace's installed skills
// NO-TRACE: no Test Plan case; the skill mirror's own rules are proven in
// src/skills/main/skillsMirror.test.ts, this file proves the worktree handlers hand it the
// workspace's folder.
//
// Faked: Electron, the window registry and the runtime (its git host makes the worktree folder;
// its file host is the runtime's real file capability on a temp folder). The workspace list
// (`../workspaceManager`) is faked too: a workspace only enters it by being opened through the app.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../runtime/types'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>

const electron = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }))
const workspaces = vi.hoisted(() => new Map<string, { rootPath: string }>())

vi.mock(import('electron'), () => ({
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({ windowFromEvent: () => ({ id: 7 }) }) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => workspaces.get(id) as ReturnType<typeof import('../workspaceManager').getWorkspaceInfo>,
}))
vi.mock(import('../runtime/runtimeManager'), async () => {
  const file = await import('../../runtime/capabilities/file')
  const makeWorktree = async (_repo: string, branch: string | number, target: string) => {
    await fs.promises.mkdir(target, { recursive: true })
    return { path: target, branch: String(branch) }
  }
  const runtime = {
    file: {
      readFile: file.readFile,
      readBinary: file.readBinary,
      writeFile: async (filePath: string, content: string) => { await file.writeFile(filePath, content); return filePath },
      writeBinary: async (filePath: string, data: Buffer) => { await file.writeBinary(filePath, data); return filePath },
      readDir: (dir: string) => file.readDir(dir, new Set()),
      stat: file.statEntry,
      remove: file.removeEntry,
      rename: async (from: string, to: string) => { await file.renameEntry(from, to); return to },
      mkdir: file.mkdirEntry,
    },
    vcs: { worktreeAdd: makeWorktree, worktreeAddFromPr: makeWorktree },
  } as unknown as Runtime
  return {
    runtimes: { resolve: () => runtime },
    resolveLocator: (locator: string) => ({ runtimeId: 'local', path: locator, runtime }),
  } as unknown as typeof import('../runtime/runtimeManager')
})

const { registerHandlers } = await import('./git')
const { GIT_WORKTREE_ADD, GIT_WORKTREE_ADD_FROM_PR } = await import('../../shared/ipc-channels')
const { PROJECT_DIR } = await import('../../shared/brandFolders')
const { formatLocator } = await import('../../shared/runtimeLocator')

let root: string, workspaceRoot: string, repo: string

/** Install the demo skill in a folder, the way the skills manager leaves it. */
function installSkill(folder: string, text: string): void {
  const skill = path.join(folder, '.codex', 'skills', 'demo-skill')
  fs.mkdirSync(skill, { recursive: true })
  fs.writeFileSync(path.join(skill, 'SKILL.md'), text)
  fs.mkdirSync(path.join(folder, PROJECT_DIR), { recursive: true })
  fs.writeFileSync(path.join(folder, PROJECT_DIR, 'skills.json'), JSON.stringify({
    skills: [{ skillId: 'owner/repo/demo', name: 'Demo Skill', targetId: 'codex', path: path.join(skill, 'SKILL.md'), origin: 'local' }],
  }))
}

const skillIn = (worktree: string) => fs.readFileSync(path.join(worktree, '.codex', 'skills', 'demo-skill', 'SKILL.md'), 'utf8')

beforeAll(() => {
  registerHandlers()
})

beforeEach(() => {
  root = fs.realpathSync(makeTestTemp('git-skills-'))
  workspaceRoot = path.join(root, 'workspace')
  repo = path.join(root, 'repo')
  installSkill(workspaceRoot, 'the workspace skill')
  installSkill(repo, 'the repository skill')
  workspaces.set('workspace-1', { rootPath: workspaceRoot })
})

afterEach(() => {
  workspaces.clear()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('GIT_WORKTREE_ADD', () => {
  it('gives the new worktree the skills of its workspace\'s folder and answers with the worktree', async () => {
    const target = path.join(repo, 'worktrees', 'feature')

    const result = await electron.handlers.get(GIT_WORKTREE_ADD)!({}, repo, 'feature', target, { createBranch: true }, 'workspace-1')

    expect(result).toStrictEqual({ path: target, branch: 'feature' })
    expect(skillIn(target)).toBe('the workspace skill')
  })

  it('takes the skills from the repository\'s folder when no workspace is named', async () => {
    const target = path.join(repo, 'worktrees', 'feature')

    await electron.handlers.get(GIT_WORKTREE_ADD)!({}, repo, 'feature', target, { createBranch: true })

    expect(skillIn(target)).toBe('the repository skill')
  })

  it('refuses a worktree folder on another computer than its repository, and makes nothing', async () => {
    const target = formatLocator({ runtimeId: 'srv_other', path: '/srv/worktrees/feature' })

    await expect(electron.handlers.get(GIT_WORKTREE_ADD)!({}, repo, 'feature', target, undefined, 'workspace-1'))
      .rejects.toMatchObject({ code: 'worktree-runtime-mismatch' })
    expect(fs.existsSync(path.join(repo, 'worktrees'))).toBe(false)
  })
})

describe('GIT_WORKTREE_ADD_FROM_PR', () => {
  it('gives a pull request\'s new worktree the skills of its workspace\'s folder', async () => {
    const target = path.join(repo, 'worktrees', 'pr-12')

    const result = await electron.handlers.get(GIT_WORKTREE_ADD_FROM_PR)!({}, repo, 12, target, undefined, 'workspace-1')

    expect(result).toStrictEqual({ path: target, branch: '12' })
    expect(skillIn(target)).toBe('the workspace skill')
  })
})
