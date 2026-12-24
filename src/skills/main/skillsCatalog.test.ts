import { beforeEach, afterEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { SkillsConfigFile, SkillEntry } from '../../shared/skills'
const state = vi.hoisted(() => ({
  config: undefined as unknown as SkillsConfigFile,
  runtime: undefined as unknown,
  save: vi.fn(),
  fetch: vi.fn(),
  cache: vi.fn(),
  read: vi.fn(),
  bundled: vi.fn(),
}))
vi.mock('./skillsConfig', () => ({
  getSkillsConfig: () => state.config,
  updateSkillsConfig: async (
    _scope: unknown,
    change: (config: SkillsConfigFile) => SkillsConfigFile,
  ) => {
    const next = change(structuredClone(state.config))
    state.save(next)
    state.config = next
    return next
  },
}))
vi.mock('./githubCrawl', () => ({ fetchSkillFiles: state.fetch }))
vi.mock('./bundledSkills', () => ({ bundledFilesForEntry: state.bundled }))
vi.mock('./skillSources', () => ({ getToken: () => undefined }))
vi.mock('./skillStore', () => ({ cache: state.cache, read: state.read }))
vi.mock('../../main/runtime/runtimeManager', () => ({
  runtimes: { resolve: () => state.runtime },
}))
import { fileRuntime, writeSkill } from '../test/runtime'
import { emptySkillsConfig, workspaceSkillsConfig } from '../../shared/skillsResolve'
import { addCatalogSkill } from './skillsCatalog'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName
let root: string
const entry: SkillEntry = {
  id: 'repo/demo',
  name: 'demo',
  description: 'demo',
  source: { repo: 'owner/repo', ref: 'main', path: 'demo' },
  tags: [],
  format: 'skill-md',
  provenance: 'user',
  sourceId: 'repo',
}
const bundle = [
  {
    relPath: 'SKILL.md',
    text: '---\nname: demo\ndescription: demo\n---\nBody',
  },
]
beforeEach(async () => {
  root = makeTestTemp('catalog-')
  state.save.mockReset()
  state.config = emptySkillsConfig()
  state.runtime = fileRuntime(root)
  state.fetch.mockReset().mockResolvedValue(bundle)
  state.cache.mockReset().mockResolvedValue(undefined)
  state.read.mockReset().mockResolvedValue(bundle)
  state.bundled.mockReset().mockResolvedValue(null)
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})
test('T-I-056 adds workspace and Global to fixed destinations, caches and records source', async () => {
  const runtime = fileRuntime(root)
  await addCatalogSkill(
    { scope: 'workspace', cwd: root },
    entry,
    runtime,
    root,
    root,
  )
  await expect(
    fs.readFile(
      path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/demo/SKILL.md`),
      'utf8',
    ),
  ).resolves.toContain('Body')
  expect(
    JSON.parse(await fs.readFile(path.join(root, `${TEST_PROJECT_DIR}/skills.json`), 'utf8'))
      .skills[0],
  ).toMatchObject({ skillId: entry.id, targetId: TEST_AGENT_DIR })
  expect(state.config.workspaces[root].catalog).toStrictEqual([
    { skillId: entry.id, name: entry.name, source: entry.source },
  ])
  await addCatalogSkill(
    { scope: 'global', cwd: '' },
    entry,
    runtime,
    root,
    root,
  )
  await expect(
    fs.readFile(path.join(root, '.agents/skills/demo/SKILL.md'), 'utf8'),
  ).resolves.toContain('Body')
  expect(state.cache).toHaveBeenCalledWith(entry.id, bundle)
})
test('T-I-058 refuses unowned folders and leaves an installed skill unchanged when updating offline', async () => {
  const runtime = fileRuntime(root)
  const scope = { scope: 'workspace' as const, cwd: root }
  const file = await writeSkill(
    path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills`),
    'demo',
    'demo',
    'User-owned',
  )
  await expect(
    addCatalogSkill(scope, entry, runtime, root, root),
  ).rejects.toThrow('already exists')
  await expect(fs.readFile(file, 'utf8')).resolves.toContain('User-owned')
  await fs.rm(path.dirname(file), { recursive: true })
  await addCatalogSkill(scope, entry, runtime, root, root)
  const before = await fs.readFile(file, 'utf8')
  state.fetch.mockRejectedValue(new Error('offline'))
  await expect(
    addCatalogSkill(scope, entry, runtime, root, root, true),
  ).rejects.toThrow('offline')
  await expect(fs.readFile(file, 'utf8')).resolves.toBe(before)
})
test('T-I-057 T-I-058 supports offline adds from cache and rejects unsafe bundles before writing', async () => {
  const runtime = fileRuntime(root)
  state.fetch.mockRejectedValueOnce(new Error('offline'))
  await addCatalogSkill(
    { scope: 'global', cwd: '' },
    entry,
    runtime,
    root,
    root,
  )
  await expect(
    fs.readFile(path.join(root, '.agents/skills/demo/SKILL.md'), 'utf8'),
  ).resolves.toContain('Body')
  state.fetch.mockResolvedValue([
    { relPath: '../escape', text: 'bad' },
    ...bundle,
  ])
  await expect(
    addCatalogSkill(
      { scope: 'workspace', cwd: root },
      entry,
      runtime,
      root,
      root,
    ),
  ).rejects.toThrow()
  await expect(
    fs
      .stat(path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/demo`))
      .catch(() => null),
  ).resolves.toBeNull()
})

test('T-I-059 preserves off and availability during update and rolls back files/manifest on config save failure', async () => {
  const runtime = fileRuntime(root)
  const scope = { scope: 'workspace' as const, cwd: root }
  await addCatalogSkill(scope, entry, runtime, root, root)
  const key = `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/demo/SKILL.md`
  state.config.workspaces[root].off = [key]
  state.config.workspaces[root].availableTo[key] = ['claude-code']
  state.fetch.mockResolvedValue([
    { relPath: 'SKILL.md', text: bundle[0].text + ' new content' },
    { relPath: 'guide.txt', text: 'new guide' },
  ])
  await addCatalogSkill(scope, entry, runtime, root, root, true)
  await expect(fs.readFile(path.join(root, key), 'utf8')).resolves.toContain(
    'new content',
  )
  await expect(
    fs.readFile(
      path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/demo/guide.txt`),
      'utf8',
    ),
  ).resolves.toBe('new guide')
  expect(state.config.workspaces[root].off).toStrictEqual([key])
  expect(state.config.workspaces[root].availableTo[key]).toStrictEqual([
    'claude-code',
  ])
  const before = await fs.readFile(path.join(root, key), 'utf8')
  const manifest = await fs.readFile(
    path.join(root, `${TEST_PROJECT_DIR}/skills.json`),
    'utf8',
  )
  state.fetch.mockResolvedValue([
    { relPath: 'SKILL.md', text: bundle[0].text + ' changed' },
  ])
  state.save.mockImplementation(() => {
    throw new Error('disk full')
  })
  await expect(
    addCatalogSkill(scope, entry, runtime, root, root, true),
  ).rejects.toThrow('disk full')
  await expect(fs.readFile(path.join(root, key), 'utf8')).resolves.toBe(before)
  await expect(fs.readFile(path.join(root, `${TEST_PROJECT_DIR}/skills.json`), 'utf8')).resolves.toBe(
    manifest,
  )
})

test('installs a first-party entry from the app bundle without fetching GitHub', async () => {
  const firstParty: SkillEntry = { ...entry, id: 'cate/demo', firstParty: true }
  state.bundled.mockResolvedValue([
    { relPath: 'SKILL.md', text: '---\nname: demo\ndescription: demo\n---\nBundled body' },
    { relPath: 'workflows/step.md', text: 'Step' },
  ])
  await addCatalogSkill({ scope: 'workspace', cwd: root }, firstParty, fileRuntime(root), root, root)
  expect(state.fetch).not.toHaveBeenCalled()
  const dir = path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/demo`)
  await expect(fs.readFile(path.join(dir, 'SKILL.md'), 'utf8')).resolves.toContain('Bundled body')
  await expect(fs.readFile(path.join(dir, 'workflows/step.md'), 'utf8')).resolves.toBe('Step')
})

test('falls back to GitHub when the bundle has no copy of the entry', async () => {
  await addCatalogSkill({ scope: 'workspace', cwd: root }, { ...entry, firstParty: true }, fileRuntime(root), root, root)
  expect(state.bundled).toHaveBeenCalled()
  expect(state.fetch).toHaveBeenCalledTimes(1)
})
test('keeps a Skills change made while a catalog skill is downloading', async () => {
  const runtime = fileRuntime(root)
  const scope = { scope: 'workspace' as const, cwd: root }
  state.fetch.mockImplementation(async () => {
    const changed = structuredClone(state.config)
    changed.workspaces[root] ??= workspaceSkillsConfig()
    changed.workspaces[root].off = ['skills/other/SKILL.md']
    state.config = changed
    return bundle
  })
  await addCatalogSkill(scope, entry, runtime, root, root)
  expect(state.config.workspaces[root].off).toStrictEqual(['skills/other/SKILL.md'])
  expect(state.config.workspaces[root].catalog).toStrictEqual([
    { skillId: entry.id, name: entry.name, source: entry.source },
  ])
})
