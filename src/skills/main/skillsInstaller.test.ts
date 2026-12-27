// Skill installation — materialized bundles and manifest paths
// NO-TRACE: workspace skill installation and portable manifest behavior
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkillEntry } from '../../shared/skills'

const resolve = vi.hoisted(() => vi.fn<() => ReturnType<typeof makeRuntime>>())
vi.mock(import('electron'), () => ({ app: { getPath: () => '/tmp' } }) as never)
vi.mock(import('../../main/logger'), () => ({
  default: { warn: vi.fn<() => void>(), info: vi.fn<() => void>(), error: vi.fn<() => void>() },
}) as never)
vi.mock(import('../../main/runtime/runtimeManager'), () => ({ runtimes: { resolve } }) as never)

import { writeSkillToWorkspace } from './skillsInstaller'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

const WS = '/workspace'
const MANIFEST = `${WS}/${TEST_PROJECT_DIR}/skills.json`
const norm = (value: string): string => value.replace(/\\/g, '/')

let files: Map<string, string>
let dirs: Set<string>
let removeError: Error | null
let removed: string[]

function makeRuntime() {
  return {
    file: {
      readFile: async (file: string) => {
        const value = files.get(norm(file))
        if (value == null) throw new Error(`ENOENT: ${file}`)
        return value
      },
      writeFile: async (file: string, content: string) => {
        files.set(norm(file), content)
        return file
      },
      writeBinary: async (file: string, content: Buffer) => {
        files.set(norm(file), content.toString('base64'))
        return file
      },
      mkdir: async (dir: string) => {
        dirs.add(norm(dir))
      },
      remove: async (target: string) => {
        removed.push(norm(target))
        if (removeError) throw removeError
        files.delete(norm(target))
      },
    },
  }
}

function entry(): SkillEntry {
  return {
    id: 'owner/repo/demo',
    name: 'Demo Skill',
    description: 'demo',
    tags: [],
    format: 'skill-md',
    source: { repo: 'owner/repo', ref: 'main', path: 'skills/demo' },
    provenance: 'curated',
    sourceId: 'owner/repo',
  }
}

function manifest(): {
  skills: Array<{ skillId: string; targetId: string; path: string }>
  seeded?: string[]
} {
  return JSON.parse(files.get(MANIFEST) ?? '{"skills":[]}')
}

beforeEach(() => {
  files = new Map()
  dirs = new Set([WS])
  removed = []
  removeError = null
  resolve.mockReset().mockReturnValue(makeRuntime())
})

describe('skillsInstaller workspace manifest', () => {
  it('materializes the target root', async () => {
    await writeSkillToWorkspace({
      skillId: entry().id,
      name: entry().name,
      targetId: TEST_AGENT_DIR,
      cwd: WS,
      origin: 'local',
      files: [{ relPath: 'SKILL.md', text: 'body' }],
    })

    expect(
      files.get(`${WS}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/demo-skill/SKILL.md`),
    ).toContain('body')
    expect(manifest().skills).toHaveLength(1)
    expect(norm(manifest().skills[0].path)).toBe(
      `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/demo-skill/SKILL.md`,
    )
  })

  it('replaces only the matching target entry and preserves seed markers', async () => {
    files.set(
      MANIFEST,
      JSON.stringify({
        skills: [
          {
            skillId: entry().id,
            name: 'old',
            targetId: 'codex',
            path: '/old',
            origin: 'local',
          },
          {
            skillId: entry().id,
            name: 'Demo Skill',
            targetId: 'claude-code',
            path: '/claude',
            origin: 'local',
          },
        ],
        seeded: [`cate/cooperate-cli:${TEST_AGENT_DIR}`],
      }),
    )

    await writeSkillToWorkspace({
      skillId: entry().id,
      name: entry().name,
      targetId: 'codex',
      cwd: WS,
      origin: 'local',
      files: [
        { relPath: 'SKILL.md', text: '---\nname: wrong\n---\nbody' },
        { relPath: 'references/guide.md', text: 'guide' },
      ],
    })

    expect(files.get(`${WS}/.codex/skills/demo-skill/SKILL.md`)).toContain(
      'name: demo-skill',
    )
    expect(
      files.get(`${WS}/.codex/skills/demo-skill/references/guide.md`),
    ).toBe('guide')
    const skills = manifest().skills.map((skill) => ({
      ...skill,
      path: norm(skill.path),
    }))
    expect(skills).toStrictEqual([
      expect.objectContaining({ targetId: 'claude-code', path: '/claude' }),
      expect.objectContaining({
        skillId: entry().id,
        targetId: 'codex',
        path: '.codex/skills/demo-skill/SKILL.md',
      }),
    ])
    expect(manifest().seeded).toStrictEqual([`cate/cooperate-cli:${TEST_AGENT_DIR}`])
  })

  it('ignores manifest rows for targets this version dropped', async () => {
    files.set(
      MANIFEST,
      JSON.stringify({
        skills: [
          {
            skillId: entry().id,
            name: entry().name,
            targetId: 'antigravity',
            path: '/ws/.agent/skills/demo/SKILL.md',
            origin: 'local',
          },
          {
            skillId: entry().id,
            name: entry().name,
            targetId: 'claude-code',
            path: '/claude',
            origin: 'local',
          },
        ],
        seeded: ['cate/cooperate-cli:antigravity@abc'],
      }),
    )

    // Installing for a live target must succeed, not throw.
    await writeSkillToWorkspace({
      skillId: entry().id,
      name: entry().name,
      targetId: 'grok',
      cwd: WS,
      origin: 'local',
      files: [{ relPath: 'SKILL.md', text: 'body' }],
    })

    expect(files.get(`${WS}/.grok/skills/demo-skill/SKILL.md`)).toContain(
      'name: demo-skill',
    )
    // The stale row is gone from the persisted manifest; live rows are kept.
    expect(manifest().skills.map((s) => s.targetId)).toStrictEqual([
      'claude-code',
      'grok',
    ])
    // Its files on disk are NOT touched — only the tracking row is dropped.
    expect(removed).toStrictEqual([])
  })

  it('rejects traversal paths before changing the workspace or manifest', async () => {
    files.set(MANIFEST, JSON.stringify({ skills: [], seeded: ['keep-me'] }))
    const beforeDirs = new Set(dirs)

    await expect(
      writeSkillToWorkspace({
        skillId: entry().id,
        name: entry().name,
        targetId: 'codex',
        cwd: WS,
        origin: 'local',
        files: [
          { relPath: 'SKILL.md', text: 'body' },
          { relPath: '../../outside.md', text: 'escaped' },
        ],
      }),
    ).rejects.toThrow('Unsafe skill file path')

    expect(dirs).toStrictEqual(beforeDirs)
    expect(files.get(MANIFEST)).toBe(
      JSON.stringify({ skills: [], seeded: ['keep-me'] }),
    )
    expect(files.has(`${WS}/.codex/outside.md`)).toBe(false)
  })
})
