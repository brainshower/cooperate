import { BRAND } from '../../shared/brand'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/cate-skills-test' } }))
import { fileRuntime, writeSkill } from '../test/runtime'
import { reconcileGenerated, generatedExclusions } from './skillsGenerated'
import { workspaceSkillsConfig } from '../../shared/skillsResolve'
import type { CheckedSkill } from '../../shared/skills'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
let root: string
beforeEach(async () => {
  root = makeTestTemp('generated-')
  await fs.mkdir(path.join(root, '.claude'))
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})
async function row(): Promise<CheckedSkill> {
  const filePath = await writeSkill(path.join(root, 'skills'), 'demo')
  return {
    name: 'demo',
    description: 'A skill',
    filePath,
    folder: path.join(root, 'skills'),
    scope: 'workspace',
    enabled: true,
    loaded: true,
    manualOnly: false,
    fromCatalog: false,
    problems: [],
  }
}
it('T-I-068 T-I-071 copies bundled bytes only for agents in use, then updates an unedited copy', async () => {
  const runtime = fileRuntime(root)
  const skill = await row()
  const config = workspaceSkillsConfig()
  await fs.writeFile(
    path.join(root, 'skills/demo/image.bin'),
    Buffer.from([0, 255, 17]),
  )
  await reconcileGenerated(runtime, root, [skill], config, ['claude-code'])
  const copy = path.join(root, '.claude/skills/demo')
  const ledger = JSON.parse(
    await fs.readFile(path.join(root, `${TEST_PROJECT_DIR}/skills-generated.json`), 'utf8'),
  )
  expect(ledger.copies).toStrictEqual([
    expect.objectContaining({
      targetId: 'claude-code',
      canonicalKey: 'skills/demo/SKILL.md',
      contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    }),
  ])
  expect(await fs.readFile(path.join(copy, 'image.bin'))).toStrictEqual(
    Buffer.from([0, 255, 17]),
  )
  expect(await fs.stat(path.join(root, '.codex')).catch(() => null)).toBeNull()
  await fs.writeFile(skill.filePath, 'updated')
  await reconcileGenerated(runtime, root, [skill], config, ['claude-code'])
  expect(await fs.readFile(path.join(copy, 'SKILL.md'), 'utf8')).toBe('updated')
})
it('T-I-069 T-I-072 T-I-076 removes copies on off/source deletion while retaining canonical files', async () => {
  const runtime = fileRuntime(root)
  const skill = await row()
  const config = workspaceSkillsConfig()
  const copy = path.join(root, '.claude/skills/demo')
  await reconcileGenerated(runtime, root, [skill], config, ['claude-code'])
  skill.enabled = false
  await reconcileGenerated(runtime, root, [skill], config, ['claude-code'])
  expect(await fs.stat(copy).catch(() => null)).toBeNull()
  expect(await fs.readFile(skill.filePath, 'utf8')).toContain('description')
  skill.enabled = true
  await reconcileGenerated(runtime, root, [skill], config, ['claude-code'])
  await reconcileGenerated(runtime, root, [], config, ['claude-code'])
  expect(await fs.stat(copy).catch(() => null)).toBeNull()
})
it('T-I-070 T-I-073 T-I-075 never overwrites or deletes a user-edited or unowned copy', async () => {
  const runtime = fileRuntime(root)
  const skill = await row()
  const config = workspaceSkillsConfig()
  const copy = path.join(root, '.claude/skills/demo/SKILL.md')
  await reconcileGenerated(runtime, root, [skill], config, ['claude-code'])
  await fs.writeFile(copy, 'hand edited')
  await reconcileGenerated(runtime, root, [skill], config, ['claude-code'])
  expect(skill.problems).toContainEqual({
    kind: 'agent-has-own',
    severity: 'warning',
    text: `Claude Code already has its own demo; ${BRAND.name} left it alone.`,
  })
  await reconcileGenerated(runtime, root, [], config, ['claude-code'])
  expect(await fs.readFile(copy, 'utf8')).toBe('hand edited')
})
it('excludes generated Pi copies and leaves canonical .agents files alone', async () => {
  const runtime = fileRuntime(root)
  const skill = await row()
  const config = workspaceSkillsConfig()
  await fs.mkdir(path.join(root, '.agents'))
  await reconcileGenerated(runtime, root, [skill], config, ['pi-native'])
  expect(await generatedExclusions(runtime, root)).toContain(
    '.agents/skills/demo/SKILL.md',
  )
  const direct = {
    ...skill,
    filePath: path.join(root, '.agents/skills/demo/SKILL.md'),
  }
  await fs.writeFile(path.join(root, `${TEST_PROJECT_DIR}/skills-generated.json`), 'corrupt')
  await reconcileGenerated(runtime, root, [direct], config, ['pi-native'])
  expect(await fs.readFile(direct.filePath, 'utf8')).toContain('description')
})

it('T-I-074 uses the first eligible winner per terminal independently of Cate and reports write failures', async () => {
  const runtime = fileRuntime(root)
  const first = await row()
  const second = {
    ...first,
    filePath: await writeSkill(
      path.join(root, 'other'),
      'demo',
      'demo',
      'Second copy',
    ),
    problems: [],
  }
  const config = workspaceSkillsConfig()
  config.availableTo['skills/demo/SKILL.md'] = ['claude-code']
  await reconcileGenerated(runtime, root, [first, second], config, [
    'claude-code',
  ])
  expect(
    await fs.readFile(path.join(root, '.claude/skills/demo/SKILL.md'), 'utf8'),
  ).not.toContain('Second copy')
  await reconcileGenerated(runtime, root, [], config, ['claude-code'])
  runtime.file.writeBinary = vi.fn().mockRejectedValue(new Error('read-only'))
  await reconcileGenerated(runtime, root, [first], config, ['claude-code'])
  expect(first.problems).toContainEqual(
    expect.objectContaining({ kind: 'copy-failed', action: 'retry' }),
  )
})
it('T-I-072 never copies a Global skill to terminal folders', async () => {
  const runtime = fileRuntime(root)
  const skill = { ...(await row()), scope: 'global' as const }
  await reconcileGenerated(runtime, root, [skill], workspaceSkillsConfig(), [
    'claude-code',
  ])
  expect(
    await fs.stat(path.join(root, '.claude/skills/demo')).catch(() => null),
  ).toBeNull()
})
