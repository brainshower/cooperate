// Test Plan: workspace-skills §4.1.3
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/cate-skills-config-test' },
}))
import log from '../../main/logger'
import { fileRuntime } from '../../skills/test/runtime'
import { installSkillsSetting } from './installSkillsSetting'
import {
  emptySkillsConfig,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
import { makeTestTemp } from '../../test/testTempFolder'
let root: string
beforeEach(async () => {
  root = makeTestTemp('skills-writer-')
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})
test('T-I-002 T-I-005 T-I-006 replaces only skills at every call', async () => {
  const runtime = fileRuntime(root)
  const file = path.join(root, '.cooperate/agent/settings.json')
  await runtime.file.writeFile(
    file,
    JSON.stringify({
      skills: ['hand-edit'],
      packages: ['leave-me'],
      unknown: { a: 1 },
    }),
  )
  const config = emptySkillsConfig()
  await installSkillsSetting(runtime, root, root, config)
  config.workspaces[root] = { ...workspaceSkillsConfig(), folders: ['extra'] }
  await installSkillsSetting(runtime, root, root, config)
  const data = JSON.parse(await fs.readFile(file, 'utf8'))
  expect(data).toMatchObject({ packages: ['leave-me'], unknown: { a: 1 } })
  expect(data.skills).toContain(path.join(root, 'extra'))
  expect(data.skills).not.toContain('hand-edit')
})
test.each(['', '[]', '{broken'])(
  'T-I-003 T-I-004 handles empty/corrupt settings %s',
  async (raw) => {
    const runtime = fileRuntime(root)
    const file = path.join(root, '.cooperate/agent/settings.json')
    await runtime.file.writeFile(file, raw)
    const warn = vi.spyOn(log, 'warn')
    await expect(
      installSkillsSetting(runtime, root, root, emptySkillsConfig()),
    ).resolves.toBe(raw === '')
    if (raw !== '')
      expect(warn).toHaveBeenCalledWith(
        expect.any(String),
        file,
        expect.any(String),
      )
    warn.mockRestore()
    await expect(fs.readFile(file, 'utf8')).resolves.toStrictEqual(
      raw === '' ? expect.stringContaining('"skills"') : raw,
    )
  },
)
test('T-I-007 T-I-016 uses a remote runtime and worktree paths', async () => {
  const runtime = fileRuntime(root, 'ssh-test')
  const tree = path.join(root, 'worktree')
  const config = emptySkillsConfig()
  config.global.folders = ['/local-only']
  config.workspaces['cooperate-runtime://ssh-test/base'] = {
    ...workspaceSkillsConfig(),
    folders: ['skills'],
  }
  await expect(
    installSkillsSetting(
      runtime,
      tree,
      'cooperate-runtime://ssh-test/base',
      config,
    ),
  ).resolves.toBe(true)
  const raw = await runtime.file.readFile(
    path.join(tree, '.cooperate/agent/settings.json'),
  )
  expect(raw).toContain(tree + '/skills')
  expect(raw).not.toContain('/local-only')
})
