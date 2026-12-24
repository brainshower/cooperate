import { expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/skills-checked' } }))
import { checkedSkills, type LoaderResult } from './skillsCheck'
import {
  emptySkillsConfig,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
const file = '/repo/.agents/skills/Draft_Helper/SKILL.md'
const input = () => ({
  config: emptySkillsConfig(),
  workspace: '/repo',
  cwd: '/repo',
  home: '/home',
})
const raw = (): LoaderResult => ({
  ok: true,
  files: [],
  loaded: [],
  diagnostics: [],
})
test('T-U-024 T-U-020 emits one unclosed-header problem for two pi diagnostics', () => {
  const result = raw()
  result.files = [
    {
      path: file,
      enabled: true,
      content: '---\nname: demo\ndescription: text\n\nExample: body',
    },
  ]
  result.diagnostics = [
    'description is required',
    'name contains invalid characters',
  ].map((message) => ({ type: 'warning', path: file, message }))
  expect(checkedSkills(result, input())[0].problems).toStrictEqual([
    {
      kind: 'header-not-closed',
      severity: 'error',
      text: "The header block isn't closed — add `---` after line 3.",
      messageRef: { key: 'settings:ai.skills.problems.headerNotClosed', params: { line: 3 } },
      action: 'edit',
    },
  ])
})
test('T-U-021 gives a skill omitted by pi its folder name and empty description', () => {
  const result = raw()
  result.files = [
    {
      path: file,
      enabled: true,
      frontmatter: { name: 'different', description: 'unusable' },
    },
  ]
  expect(checkedSkills(result, input())[0]).toMatchObject({
    name: 'Draft_Helper',
    description: '',
    loaded: false,
  })
})
test('T-U-022 reads switched-off metadata and suppresses broken-file diagnostics', () => {
  const result = raw(),
    context = input()
  context.config.workspaces['/repo'] = {
    ...workspaceSkillsConfig(),
    off: ['.agents/skills/Draft_Helper/SKILL.md'],
  }
  result.files = [
    {
      path: file,
      enabled: false,
      content: '---\nname: file-name',
      frontmatter: { name: 'file-name', description: 'From file' },
    },
  ]
  result.diagnostics = [
    { type: 'warning', path: file, message: 'description is required' },
  ]
  expect(checkedSkills(result, context)[0]).toMatchObject({
    name: 'file-name',
    description: 'From file',
    enabled: false,
    problems: [],
  })
})
test('T-U-023 excludes generated rows and their collision diagnostics', () => {
  const result = raw(),
    canonical = '/repo/.cooperate/agent/skills/demo/SKILL.md'
  result.files = [
    { path: canonical, enabled: true },
    { path: file, enabled: true },
  ]
  result.loaded = [
    {
      name: 'demo',
      description: 'Demo',
      filePath: canonical,
      disableModelInvocation: false,
    },
  ]
  result.diagnostics = [
    {
      type: 'collision',
      path: file,
      message: 'collision',
      collision: {
        winnerPath: canonical,
        loserPath: file,
        name: 'demo',
        resourceType: 'skill',
      },
    },
  ]
  const rows = checkedSkills(result, {
    ...input(),
    generated: ['.agents/skills/Draft_Helper/SKILL.md'],
  })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    filePath: canonical,
    problems: [],
    overriddenBy: undefined,
  })
})

test('T-I-024 retired skillDiscovery is absent from the check and screen dependencies', async () => {
  const fs = await import('node:fs/promises')
  for (const file of [
    'src/skills/main/skillsCheck.ts',
    'src/skills/main/skillsService.ts',
    'src/renderer/settings/SkillsSettings.tsx',
  ]) {
    await expect(fs.readFile(file, 'utf8')).resolves.not.toMatch(
      /from\s+['"][^'"]*skillDiscovery/,
    )
  }
  await expect(
    fs.stat('src/skills/main/skillDiscovery.ts'),
  ).rejects.toMatchObject({ code: 'ENOENT' })
})
