import { describe, expect, it, test } from 'vitest'
import {
  emptySkillsConfig,
  resolveSkills,
  skillKey,
  workspaceSkillsConfig,
} from './skillsResolve'
import { BRAND } from './brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

describe('workspace skills resolution', () => {
  it('T-U-006 T-U-007 T-U-008 T-U-012 orders absolute folders for each checkout without disk access', () => {
    const config = emptySkillsConfig()
    config.global.folders = ['~/extra']
    config.workspaces['/base'] = {
      ...workspaceSkillsConfig(),
      folders: ['skills', '/outside'],
    }
    const input = {
      config,
      workspace: '/base',
      checkout: '/tree',
      home: '/home',
    }
    expect(resolveSkills(input)).toStrictEqual([
      `/tree/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-cli`,
      '/tree/.agents/skills',
      `/tree/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills`,
      '/tree/skills',
      '/outside',
      '/home/.agents/skills',
      '/home/extra',
    ])
    expect(resolveSkills(input)).toStrictEqual(resolveSkills(input))
  })
  it('T-U-009 T-U-010 T-U-018 excludes exact files but protects the required skill', () => {
    const config = emptySkillsConfig()
    config.global.off = ['/home/.agents/skills/g/SKILL.md']
    config.workspaces['/base'] = {
      ...workspaceSkillsConfig(),
      off: ['skills/a/SKILL.md', `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-cli/SKILL.md`],
      globalOff: ['/home/extra/b/SKILL.md'],
      availableTo: { 'skills/c/SKILL.md': ['claude-code'] },
    }
    const result = resolveSkills({
      config,
      workspace: '/base',
      checkout: '/tree',
      home: '/home',
      generated: ['.agents/skills/c/SKILL.md'],
    })
    expect(result.filter((p) => p.startsWith('-'))).toStrictEqual([
      '-/tree/skills/a/SKILL.md',
      '-/home/.agents/skills/g/SKILL.md',
      '-/home/extra/b/SKILL.md',
      '-/tree/skills/c/SKILL.md',
      '-/tree/.agents/skills/c/SKILL.md',
    ])
    expect(result.some((p) => /^[!+]/.test(p))).toBe(false)
  })
  it('T-U-013 T-U-017 isolates workspaces, Global and remote home', () => {
    const config = emptySkillsConfig()
    config.global.folders = ['/local-only']
    config.global.off = ['/local/off/SKILL.md']
    config.workspaces['remote'] = {
      ...workspaceSkillsConfig(),
      globalOff: ['/remote/.agents/skills/off/SKILL.md'],
    }
    expect(resolveSkills({ config, home: '/home' })).toStrictEqual([
      '/home/.agents/skills',
      '/local-only',
      '-/local/off/SKILL.md',
    ])
    const remote = resolveSkills({
      config,
      workspace: 'remote',
      checkout: '/repo',
      home: '/remote',
      remote: true,
    })
    expect(remote).not.toContain('/local-only')
    expect(remote).toContain('-/remote/.agents/skills/off/SKILL.md')
    expect(remote).not.toContain('-/local/off/SKILL.md')
  })
  it('T-U-002 uses relative keys only inside the root', () => {
    expect(skillKey('/base/skills/a/SKILL.md', '/base')).toBe(
      'skills/a/SKILL.md',
    )
    expect(skillKey('/base-other/a', '/base')).toBe('/base-other/a')
  })
})

describe('skill winners', () => {
  it('T-U-014 T-U-015 T-U-016 chooses the first enabled valid row and promotes successive namesakes', async () => {
    const { skillWinners } = await import('./skillsResolve')
    const rows = ['workspace', 'workspace', 'global'].map((scope, i) => ({
      name: 'same',
      description: 'same',
      filePath: `/${i}`,
      folder: '/',
      scope: scope as 'workspace' | 'global',
      enabled: true,
      loaded: i === 0,
      manualOnly: false,
      fromCatalog: false,
      problems: [],
    }))
    expect(skillWinners(rows).map((r) => r.overriddenBy?.filePath)).toStrictEqual([
      undefined,
      '/0',
      '/0',
    ])
    rows[0].enabled = false
    expect(skillWinners(rows).map((r) => r.overriddenBy?.filePath)).toStrictEqual([
      undefined,
      undefined,
      '/1',
    ])
    rows[1].enabled = false
    expect(
      skillWinners(rows).every(
        (r) => r.problems.length === 0 && !r.overriddenBy,
      ),
    ).toBe(true)
  })
})

test('T-U-011 protects the required skill across generated configurations and every off list', () => {
  for (let seed = 0; seed < 12; seed++) {
    const config = emptySkillsConfig(),
      required = `/tree/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-cli/SKILL.md`
    config.global.off = [required, `/home/skill-${seed}/SKILL.md`]
    config.workspaces['/base'] = {
      ...workspaceSkillsConfig(),
      folders: Array.from({ length: seed % 4 }, (_, i) => `folder-${i}`),
      off: [
        `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-cli/SKILL.md`,
        `resources/skills/${seed}/SKILL.md`,
      ],
      globalOff: [required],
    }
    const result = resolveSkills({
      config,
      workspace: '/base',
      checkout: '/tree',
      home: '/home',
    })
    expect(result[0]).toBe(`/tree/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-cli`)
    expect(result).not.toContain('-' + required)
    expect(result.some((p) => /^[!+]/.test(p))).toBe(false)
  }
})
