// Test Plan: cooperate-rename §4.1.2
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'fs/promises'
import path from 'path'
import { simpleGit } from 'simple-git'
import { CATE_GITIGNORE_CONTENT, ensureCateGitignore } from './projectStateGitignore'
import { BRAND } from '../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'
import { makeTestTemp } from '../test/testTempFolder'

describe(ensureCateGitignore, () => {
  let root: string

  beforeEach(async () => {
    root = makeTestTemp('gitignore-')
  })

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true })
  })

  it('creates the dir and writes an ignore-all-but-workspace.json rule', async () => {
    const cateDir = path.join(root, BRAND.pinned.projectDirName)
    await ensureCateGitignore(cateDir)

    const content = await fsp.readFile(path.join(cateDir, '.gitignore'), 'utf-8')
    expect(content).toContain('\n*\n')
    expect(content).toContain('!.gitignore')
    expect(content).toContain('!workspace.json')
    // session.json, *.bak, the cate-agent dir and worktrees are all covered by `*`.
    expect(content).not.toContain('session.json')
  })

  it('leaves an existing .gitignore untouched', async () => {
    const cateDir = path.join(root, BRAND.pinned.projectDirName)
    await fsp.mkdir(cateDir, { recursive: true })
    await fsp.writeFile(path.join(cateDir, '.gitignore'), 'custom\n', 'utf-8')

    await ensureCateGitignore(cateDir)

    const content = await fsp.readFile(path.join(cateDir, '.gitignore'), 'utf-8')
    expect(content).toBe('custom\n')
  })

  it('phase17 T-I-062 git ignores .cooperate/workspace-config.json under the unchanged rules', async () => {
    // The rules predate the workspace configuration file and must not need to name it.
    expect(CATE_GITIGNORE_CONTENT).not.toContain('workspace-config')
    const git = simpleGit(root)
    await git.init()
    const cateDir = path.join(root, BRAND.pinned.projectDirName)
    await ensureCateGitignore(cateDir)
    await fsp.writeFile(path.join(cateDir, 'workspace-config.json'), '{"version":1}\n')
    await fsp.writeFile(path.join(cateDir, 'workspace.json'), '{}\n')

    await expect(git.checkIgnore(['.cooperate/workspace-config.json'])).resolves.toStrictEqual([
      '.cooperate/workspace-config.json',
    ])
    // The shared files stay visible to git, so the rule isn't simply "ignore .cooperate".
    await expect(git.checkIgnore(['.cooperate/workspace.json', '.cooperate/.gitignore'])).resolves.toStrictEqual([])
    const status = await git.status()
    expect(status.not_added).toContain('.cooperate/workspace.json')
    expect(status.not_added).not.toContain('.cooperate/workspace-config.json')
    await expect(fsp.readFile(path.join(cateDir, '.gitignore'), 'utf-8')).resolves.toBe(CATE_GITIGNORE_CONTENT)
  })
})

describe('T-U-20.1.04 the .gitignore follows the brand registry', () => {
  afterEach(() => { vi.doUnmock('../shared/brand'); vi.resetModules() })
  it('T-U-20.1.04 names the configured agent folder and never the old one', async () => {
    vi.resetModules()
    vi.doMock(import('../shared/brand'), () => swappedBrandModule())
    const { CATE_GITIGNORE_CONTENT: content } = await import('./projectStateGitignore')
    expect(content).toContain(`the ${SWAPPED_PINNED.agentDirName} dir`)
    expect(content).not.toContain('cate-agent')
    expect(content).toContain('!workspace.json')
  })
  it('T-U-20.1.04 the real registry names its own agent folder', () => {
    expect(CATE_GITIGNORE_CONTENT).toContain(`the ${BRAND.pinned.agentDirName} dir`)
  })
})
