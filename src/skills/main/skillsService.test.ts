import { beforeEach, expect, it, vi } from 'vitest'
import type { SkillsConfigFile, CheckedSkill } from '../../shared/skills'
const state = vi.hoisted(() => ({
  config: undefined as unknown as SkillsConfigFile,
  check: vi.fn(),
  write: vi.fn(),
  copy: vi.fn(),
  notify: vi.fn(),
  home: vi.fn(),
  grant: vi.fn(),
  read: vi.fn(),
  stat: vi.fn(),
  roots: vi.fn(),
  save: vi.fn(),
  mkdir: vi.fn(),
  // When set, the service reads and writes the real workspace and global stores.
  realConfig: false,
  userData: '/data',
}))
vi.mock('../../main/extensions/extensionSkills', () => ({installedExtensionSkills: async () => []}))
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))
vi.mock('./skillsConfig', async (original) => {
  const real = await original<typeof import('./skillsConfig')>()
  return {
    ...real,
    getSkillsConfig: (root?: string) =>
      state.realConfig ? real.getSkillsConfig(root) : state.config,
    updateSkillsConfig: async (
      scope: import('../../shared/skills').SkillsScope,
      change: (config: SkillsConfigFile) => SkillsConfigFile,
    ) => {
      if (state.realConfig) return real.updateSkillsConfig(scope, change)
      const next = change(structuredClone(state.config))
      state.save()
      state.config = next
      return next
    },
  }
})
vi.mock('./seedWorkspaceCliSkill', () => ({ seedCateCliSkill: async () => {} }))
vi.mock('./skillsCheck', () => ({ checkSkills: state.check }))
vi.mock('./skillsGenerated', () => ({
  generatedExclusions: async () => [],
  reconcileGenerated: state.copy,
}))
vi.mock('./skillsChanges', () => ({ notifySkillsAdded: state.notify }))
vi.mock('../../agent/main/installSkillsSetting', () => ({
  installSkillsSetting: state.write,
}))
vi.mock('../../main/runtime/runtimeManager', () => ({
  runtimes: {
    isConnected: () => false,
    resolve: (id: string) => ({
      id,
      addAllowedRoot: state.roots,
      grantFileAccess: state.grant,
      file: {
        homeDirectory: state.home,
        readFile: state.read,
        stat: state.stat,
        mkdir: state.mkdir,
      },
    }),
  },
}))
import {
  emptySkillsConfig,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
import {
  rescanSkills,
  mutateSkills,
  readCheckedFile,
  serializeSkills,
} from './skillsService'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName
const scope = { scope: 'workspace' as const, cwd: '/repo' }
const row: CheckedSkill = {
  name: 'demo',
  description: 'Demo',
  filePath: '/repo/.agents/skills/demo/SKILL.md',
  folder: '/repo/.agents/skills',
  scope: 'workspace',
  enabled: true,
  loaded: true,
  manualOnly: false,
  fromCatalog: false,
  problems: [],
}
beforeEach(() => {
  vi.clearAllMocks()
  state.config = emptySkillsConfig()
  state.home.mockResolvedValue('/home')
  state.read.mockResolvedValue('body')
  state.stat.mockResolvedValue({ isDirectory: true })
  state.check.mockResolvedValue({ ok: true, skills: [row], missingFolders: [] })
  state.write.mockResolvedValue(true)
})
it('T-I-017 T-I-021 checks main checkout after writing settings and reconciles before returning', async () => {
  await rescanSkills(scope)
  expect(state.write.mock.invocationCallOrder[0]).toBeLessThan(
    state.check.mock.invocationCallOrder[0],
  )
  expect(state.check).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      cwd: '/repo',
      workspace: '/repo',
      home: '/home',
    }),
  )
  expect(state.copy).toHaveBeenCalled()
  expect(state.write).toHaveBeenCalledTimes(2)
})
it('T-I-010 T-I-011 T-I-038 switches without modifying source, protects required rows and preserves preferences', async () => {
  await rescanSkills(scope)
  await mutateSkills(scope, {
    type: 'switch',
    filePath: row.filePath,
    enabled: false,
  })
  expect(state.config.workspaces['/repo'].off).toStrictEqual([
    '.agents/skills/demo/SKILL.md',
  ])
  expect(state.notify).toHaveBeenCalledWith(scope)
  await mutateSkills(scope, {
    type: 'switch',
    filePath: row.filePath,
    enabled: true,
  })
  expect(state.notify).toHaveBeenCalledWith(scope)
  state.check.mockResolvedValue({
    ok: true,
    skills: [{ ...row, scope: 'required' }],
    missingFolders: [],
  })
  await rescanSkills(scope)
  await expect(
    mutateSkills(scope, {
      type: 'switch',
      filePath: row.filePath,
      enabled: false,
    }),
  ).rejects.toThrow('Required')
})
it('locks direct Pi access, defaults all agents and rejects unknown paths', async () => {
  await rescanSkills(scope)
  await expect(
    mutateSkills(scope, {
      type: 'available',
      filePath: row.filePath,
      targets: [TEST_AGENT_DIR],
    }),
  ).rejects.toThrow('The agent reads this folder directly.')
  await expect(readCheckedFile(scope, '/secret')).rejects.toThrow(
    'last skills check',
  )
  await readCheckedFile(scope, row.filePath, 11)
  expect(state.grant).toHaveBeenCalledWith(row.filePath, 11)
})
it('T-I-079 remote uses its home and paths; config stays local and unreachable preserves prior snapshot metadata', async () => {
  const remote = {
    scope: 'workspace' as const,
    cwd: 'cooperate-runtime://server/repo',
  }
  state.config.workspaces[remote.cwd] = workspaceSkillsConfig()
  await rescanSkills(remote)
  expect(state.check).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'server' }),
    expect.objectContaining({ remote: true, cwd: '/repo', home: '/home' }),
  )
  await expect(
    mutateSkills(remote, { type: 'add-folder', folder: 'relative' }),
  ).rejects.toThrow('absolute')
  state.home.mockRejectedValue(new Error('offline'))
  expect((await rescanSkills(remote)).result).toMatchObject({
    ok: false,
    reason: 'unreachable',
  })
})
it('serializes across scopes and recovers from failed mutations without losing later work', async () => {
  const calls: string[] = []
  let release!: () => void
  const first = serializeSkills(scope, async () => {
    calls.push('first')
    await new Promise<void>((r) => {
      release = r
    })
    throw new Error('failed')
  })
  const rejected = expect(first).rejects.toThrow('failed')
  const second = serializeSkills({ scope: 'global', cwd: '' }, async () => {
    calls.push('second')
    return true
  })
  await vi.waitFor(() => expect(calls).toStrictEqual(['first']))
  release()
  await rejected
  expect(await second).toBe(true)
  expect(calls).toStrictEqual(['first', 'second'])
})

it('T-I-020 T-I-031 Global check does not create home skills folders or grant their parent', async () => {
  state.check.mockResolvedValue({ ok: true, skills: [], missingFolders: [] })
  const result = await rescanSkills({ scope: 'global', cwd: '' })
  expect(result.result).toStrictEqual({ ok: true, skills: [], missingFolders: [] })
  expect(state.mkdir).toHaveBeenCalledTimes(1)
  expect(state.mkdir).toHaveBeenCalledWith('/data/skills-check')
  expect(state.roots).toHaveBeenCalledWith('/home/.agents/skills', 'local')
  expect(state.roots).not.toHaveBeenCalledWith('/home/.agents', 'local')
})

it('phase17 T-I-082 readers use the workspace store; skills-config.json keeps only global', async () => {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const temp = makeTestTemp('skills-readers-')
  const root = path.join(temp, 'repo')
  const globalFile = path.join(temp, 'skills-config.json')
  const global = { version: 1, global: { folders: ['/shared/skills'], off: [], catalog: [] } }
  await fs.mkdir(path.join(root, TEST_PROJECT_DIR), { recursive: true })
  await fs.writeFile(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`), JSON.stringify({
    version: 1, skills: { folders: ['team'], off: ['team/old/SKILL.md'] },
  }))
  await fs.writeFile(globalFile, JSON.stringify(global))
  state.userData = temp
  state.realConfig = true
  const local = { scope: 'workspace' as const, cwd: root }
  try {
    await rescanSkills(local)
    const read = expect.objectContaining({
      workspaces: {
        [root]: expect.objectContaining({ folders: ['team'], off: ['team/old/SKILL.md'] }),
      },
    })
    expect(state.check)
      .toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ config: read }))
    expect(state.write).toHaveBeenCalledWith(expect.anything(), root, root, read, [])
    expect(state.roots).toHaveBeenCalledWith(path.join(root, 'team'), 'local')

    await mutateSkills(local, { type: 'add-folder', folder: path.join(root, 'more') })
    const configFile = path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`)
    const saved = JSON.parse(await fs.readFile(configFile, 'utf8'))
    expect(saved.skills.folders).toStrictEqual(['team', 'more'])
    expect(JSON.parse(await fs.readFile(globalFile, 'utf8'))).toStrictEqual(global)
  } finally {
    state.realConfig = false
    state.userData = '/data'
    await fs.rm(temp, { recursive: true, force: true })
  }
})

it("phase17 T-I-084 a workspace skills change notifies that workspace's chats only", async () => {
  const first = { scope: 'workspace' as const, cwd: '/repo', workspaceId: 'ws-1' }
  state.config.workspaces['/other'] = workspaceSkillsConfig()
  await mutateSkills(first, { type: 'add-folder', folder: '/repo/team' })
  expect(state.notify).toHaveBeenCalledTimes(1)
  expect(state.notify).toHaveBeenCalledWith(first)
  expect(state.notify).not.toHaveBeenCalledWith(expect.objectContaining({ cwd: '/other' }))
  expect(state.notify).not.toHaveBeenCalledWith(expect.objectContaining({ scope: 'global' }))
  // A refused change reloads nobody.
  state.notify.mockClear()
  const required = { ...row, scope: 'required' as const }
  state.check.mockResolvedValue({ ok: true, skills: [required], missingFolders: [] })
  await rescanSkills(first)
  await expect(mutateSkills(first, { type: 'switch', filePath: row.filePath, enabled: false }))
    .rejects.toThrow('Required')
  expect(state.notify).not.toHaveBeenCalled()
})
