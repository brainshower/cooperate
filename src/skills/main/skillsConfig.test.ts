// Test Plan: workspace-skills §4.1.1
import { afterAll, describe, expect, it, vi, test } from 'vitest'
const userData = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  return mkdtempSync(join(tmpdir(), 'cate-skills-config-'))
})
vi.mock('electron', () => ({
  app: { getPath: () => userData },
}))
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  changeSkillsConfig,
  normalizeSkillsConfig,
  saveSkillsConfig,
  getSkillsConfig,
  updateSkillsConfig,
} from './skillsConfig'
import { emptySkillsConfig } from '../../shared/skillsResolve'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName
const scope = { scope: 'workspace' as const, cwd: '/repo' }
afterAll(() => fs.rm(userData, { recursive: true, force: true }))
describe('skills configuration', () => {
  it('T-U-001 T-U-002 keeps folder order, relative keys and deduplicates built-ins', () => {
    let config = emptySkillsConfig()
    for (const folder of [
      '/repo/skills',
      '/elsewhere',
      '/repo/skills',
      '/repo/.agents/skills',
    ])
      config = changeSkillsConfig(
        config,
        scope,
        { type: 'add-folder', folder },
        '/home',
      )
    expect(config.workspaces['/repo'].folders).toStrictEqual(['skills', '/elsewhere'])
    config = changeSkillsConfig(
      config,
      scope,
      { type: 'remove-folder', folder: 'skills' },
      '/home',
    )
    expect(config.workspaces['/repo'].folders).toStrictEqual(['/elsewhere'])
  })
  it('T-U-003 T-U-004 preserves workspace global-off and availability across switches', () => {
    let config = changeSkillsConfig(
      emptySkillsConfig(),
      scope,
      { type: 'switch', filePath: '/home/skill/SKILL.md', enabled: false },
      '/home',
      true,
    )
    config = changeSkillsConfig(
      config,
      scope,
      {
        type: 'available',
        filePath: '/repo/skill/SKILL.md',
        targets: ['claude-code'],
      },
      '/home',
    )
    for (const enabled of [false, true]) {
      config = changeSkillsConfig(
        config,
        { ...scope, scope: 'global' },
        { type: 'switch', filePath: '/home/skill/SKILL.md', enabled },
        '/home',
      )
      config = changeSkillsConfig(
        config,
        scope,
        { type: 'switch', filePath: '/repo/skill/SKILL.md', enabled },
        '/home',
      )
    }
    expect(config.workspaces['/repo'].globalOff).toStrictEqual([
      '/home/skill/SKILL.md',
    ])
    expect(config.workspaces['/repo'].availableTo).toStrictEqual({
      'skill/SKILL.md': ['claude-code'],
    })
    expect(() =>
      changeSkillsConfig(
        config,
        scope,
        { type: 'available', filePath: '/repo/skill/SKILL.md', targets: [] },
        '/home',
      ),
    ).toThrow('At least one')
  })
  it.each([
    null,
    [],
    { version: 2 },
    {
      version: 1,
      global: { folders: 3, off: false },
      workspaces: { bad: null },
    },
  ])('T-U-005 normalizes malformed configuration', (raw) => {
    expect(normalizeSkillsConfig(raw)).toStrictEqual(emptySkillsConfig())
  })
})

test('T-I-001 persists under userData and reads back the exact configuration', async () => {
  const config = changeSkillsConfig(
    emptySkillsConfig(),
    { scope: 'global', cwd: '' },
    { type: 'add-folder', folder: '/repo/skills' },
    '/home',
  )
  await saveSkillsConfig(config)
  expect(
    JSON.parse(
      await fs.readFile(path.join(userData, 'skills-config.json'), 'utf8'),
    ),
  ).toStrictEqual({ version: 1, global: config.global })
  expect(getSkillsConfig()).toStrictEqual(config)
  await fs.rm(userData, { recursive: true, force: true })
})

test('T-I-001 workspace mutations write only the workspace config and Global keeps its own file', async () => {
  const root = makeTestTemp('config-workspace-')
  try {
    const local = { scope: 'workspace' as const, cwd: root },
      global = { scope: 'global' as const, cwd: root }
    let config = emptySkillsConfig()
    const mutations: import('../../shared/skills').SkillsMutation[] = [
      { type: 'add-folder', folder: root + '/skills' },
      {
        type: 'switch',
        filePath: root + '/skills/demo/SKILL.md',
        enabled: false,
      },
      {
        type: 'switch',
        filePath: root + '/skills/demo/SKILL.md',
        enabled: true,
      },
      {
        type: 'available',
        filePath: root + '/skills/demo/SKILL.md',
        targets: ['claude-code'],
      },
      { type: 'remove-folder', folder: root + '/skills' },
    ]
    for (const mutation of mutations) {
      config = changeSkillsConfig(config, local, mutation, '/home')
      await saveSkillsConfig(config)
      await expect(fs.readdir(root)).resolves.toStrictEqual([TEST_PROJECT_DIR])
    }
    for (const mutation of mutations.filter((m) => m.type !== 'available')) {
      config = changeSkillsConfig(config, global, mutation, '/home')
      await saveSkillsConfig(config)
      await expect(fs.readdir(root)).resolves.toStrictEqual([TEST_PROJECT_DIR])
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(userData, { recursive: true, force: true })
  }
})

test('phase17 T-U-019 reads legacy global data without rewriting or starting its watcher',async()=>{
 const file=path.join(userData, 'skills-config.json')
 const original=JSON.stringify({version:1,global:{folders:['/saved'],off:[],catalog:[]},workspaces:{'/legacy':{folders:['old']}}},null,2)
 await fs.mkdir(userData,{recursive:true});await fs.writeFile(file,original)
 const watch=vi.fn()
 vi.doMock('chokidar',()=>({watch}))
 vi.resetModules()
 const fresh=await import('./skillsConfig')
 try{
  const config=fresh.getSkillsConfig()
  expect(config.global.folders).toStrictEqual(['/saved'])
  expect(config.workspaces).toStrictEqual({})
  expect(watch).not.toHaveBeenCalled()
  await expect(fs.readFile(file,'utf8')).resolves.toBe(original)
  await fresh.saveSkillsConfig({...config,global:{...config.global,folders:['/changed']}})
  expect(JSON.parse(await fs.readFile(file,'utf8'))).toStrictEqual({version:1,global:{folders:['/changed'],off:[],catalog:[]}})
 }finally{vi.doUnmock('chokidar');await fs.rm(userData,{recursive:true,force:true})}
})

test('phase17 T-U-023 keeps the folder, key and last-agent rules on the workspace store shape', async () => {
  const root = makeTestTemp('skills-rules-')
  try {
    const file = path.join(root, TEST_PROJECT_DIR, 'workspace-config.json')
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({
      version: 1,
      appearance: { gridStyle: 'dots' },
      skills: {
        folders: ['skills'],
        off: [],
        globalOff: ['/home/me/.agents/skills/g/SKILL.md'],
        catalog: [{ skillId: 'c', name: 'c', source: { repo: 'o/r', ref: 'main', path: 'c' } }],
        availableTo: {},
      },
    }))
    const local = { scope: 'workspace' as const, cwd: root }
    const apply = (mutation: import('../../shared/skills').SkillsMutation) =>
      updateSkillsConfig(local, (config) => changeSkillsConfig(config, local, mutation, '/home/me'))
    // Built-in folders are never listed; folders inside the workspace are saved relative.
    await apply({ type: 'add-folder', folder: path.join(root, '.agents/skills') })
    await apply({ type: 'add-folder', folder: path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills`) })
    await apply({ type: 'add-folder', folder: path.join(root, 'team/skills') })
    await apply({ type: 'switch', filePath: path.join(root, 'skills/a/SKILL.md'), enabled: false })
    await apply({
      type: 'available', filePath: path.join(root, 'skills/a/SKILL.md'), targets: ['claude-code'],
    })
    // Taking away the last agent is refused with its message and changes nothing.
    const before = await fs.readFile(file, 'utf8')
    const lastAgent = path.join(root, 'skills/a/SKILL.md')
    await expect(apply({ type: 'available', filePath: lastAgent, targets: [] }))
      .rejects.toMatchObject({ code: 'last-agent', ref: { key: 'settings:ai.skills.errors.lastAgent' } })
    await expect(fs.readFile(file, 'utf8')).resolves.toBe(before)

    const saved = JSON.parse(before)
    expect(saved.skills).toStrictEqual({
      folders: ['skills', 'team/skills'],
      off: ['skills/a/SKILL.md'],
      globalOff: ['/home/me/.agents/skills/g/SKILL.md'],
      catalog: [{ skillId: 'c', name: 'c', source: { repo: 'o/r', ref: 'main', path: 'c' } }],
      availableTo: { 'skills/a/SKILL.md': ['claude-code'] },
    })
    expect(saved.appearance).toMatchObject({ gridStyle: 'dots' })
    expect(getSkillsConfig(root).workspaces[root]).toStrictEqual(saved.skills)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
