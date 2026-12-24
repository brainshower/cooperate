// Coverage for seedCateCliSkill: the teachCateCommand gate, cate-agent
// always seeded, dir-presence gating for other targets, version-hashed seed
// markers (a changed bundle refreshes an unedited copy; edits are never
// clobbered, uninstalls stick), and marker-only handling of a pre-existing
// manual install. Uses an in-memory fake runtime.file and the REAL bundled
// resources/skills/cooperate-cli dir (app.getAppPath() → repo root).

import { applyBrandTokens, BRAND } from '../../shared/brand'
import crypto from 'crypto'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'

const settingsState = vi.hoisted(() => ({ teachCateCommand: true as unknown }))
const resolve = vi.hoisted(() => vi.fn())

const profile = vi.hoisted(() => ({ userData: '', appRoot: '' }))
vi.mock('electron', () => ({
  app: { getAppPath: () => profile.appRoot || process.cwd(), getPath: () => profile.userData },
}))
vi.mock('chokidar', () => ({ watch: () => ({ on: vi.fn(), close: vi.fn() }) }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../../main/workspaceConfigStore', () => ({ getWorkspaceConfig: () => ({ terminalAgents: { teachCateCommand: settingsState.teachCateCommand } }) }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve } }))

import { seedCateCliSkill } from './seedWorkspaceCliSkill'
import { swappedAppRoot, swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

const WS = '/ws'
const MANIFEST = `${WS}/${TEST_PROJECT_DIR}/skills.json`
const CATE_AGENT_SKILL = `${WS}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-cli/SKILL.md`
const CATE_AGENT_RESEARCH_SKILL = `${WS}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-research/SKILL.md`
const CATE_AGENT_ARTIFACT_SKILL = `${WS}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-artifact/SKILL.md`
const BUILD_EXTENSION_DIR = `${WS}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-build-extension`
const BUILD_EXTENSION_SKILL = `${BUILD_EXTENSION_DIR}/SKILL.md`
const CLAUDE_SKILL = `${WS}/.claude/skills/cooperate-cli/SKILL.md`
/** Versioned seed marker for a target: `<skillId>:<target>@<12-hex hash>`. */
const markerFor = (target: string, skillId = 'cate/cooperate-cli') => new RegExp(`^${skillId.replace('/', '\\/')}:${target}@[0-9a-f]{12}$`)

/** The seeder's content hash for a single-SKILL.md install with `text`. */
function hashOf(text: string): string {
  return crypto.createHash('sha256').update('SKILL.md').update('\0').update(text).update('\0').digest('hex').slice(0, 12)
}

// In-memory host filesystem behind runtime.file. mkdir is lax about parents —
// the installer's mkdirp walks level-by-level anyway. Keys are normalized to
// forward slashes: the local runtime builds paths with path.join, which uses
// backslashes on Windows, while the test constants are POSIX.
let files: Map<string, string>
let dirs: Set<string>

const norm = (p: string): string => p.replace(/\\/g, '/')

function makeRuntime() {
  return {
    file: {
      readFile: async (p: string) => {
        const v = files.get(norm(p))
        if (v === undefined) throw new Error(`ENOENT: ${p}`)
        return v
      },
      writeFile: async (p: string, content: string) => {
        files.set(norm(p), content)
      },
      writeBinary: async (p: string, buf: Buffer) => {
        files.set(norm(p), buf.toString('utf8'))
      },
      mkdir: async (p: string) => {
        dirs.add(norm(p))
      },
      stat: async (p: string) => {
        if (dirs.has(norm(p))) return { isDirectory: true, isFile: false }
        if (files.has(norm(p))) return { isDirectory: false, isFile: true }
        throw new Error(`ENOENT: ${p}`)
      },
      // Shallow listing derived from the flat file map (the seeder reads an
      // install back through this to hash it).
      readDir: async (p: string) => {
        const prefix = `${norm(p)}/`
        const out = new Map<string, { name: string; isDirectory: boolean }>()
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue
          const rest = key.slice(prefix.length)
          const name = rest.split('/')[0]
          if (name) out.set(name, { name, isDirectory: rest.includes('/') })
        }
        return [...out.values()]
      },
    },
  }
}

function manifest(): { skills: Array<{ skillId: string; targetId: string }>; seeded?: string[] } {
  return JSON.parse(files.get(MANIFEST) ?? '{"skills":[]}')
}

beforeEach(() => {
  settingsState.teachCateCommand = true
  files = new Map()
  dirs = new Set([WS])
  resolve.mockReset()
  resolve.mockReturnValue(makeRuntime())
})

describe(seedCateCliSkill, () => {
  it('T-U-111 teaches agents to list installed extensions and look again at any time', async () => {
    await seedCateCliSkill(WS)
    const text = files.get(CATE_AGENT_SKILL)
    expect(text).toContain(`\`${BRAND.pinned.cliCommand} --help\` to see the installed extensions`)
    expect(text).toContain('look again at any time')
    expect(text).toContain(`${BRAND.pinned.cliCommand} <extension> <action> --help`)
  })

  it('phase17 T-I-094 with teaching off, adds no terminal-agent copy, keeps existing ones, and still seeds Pi', async () => {
    dirs.add(`${WS}/.claude`)
    settingsState.teachCateCommand = false
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_SKILL)).toContain('name: cooperate-cli')
    expect([...files.keys()].filter(file => file.includes('/.claude/'))).toStrictEqual([])
    expect(manifest().skills.map(row => row.targetId)).not.toContain('claude-code')

    // Turned on, the terminal agent gets its copy; turned off again, that copy stays.
    settingsState.teachCateCommand = true
    await seedCateCliSkill(WS)
    const copy = files.get(CLAUDE_SKILL)
    expect(copy).toContain('name: cooperate-cli')
    const before = manifest()
    settingsState.teachCateCommand = false
    await seedCateCliSkill(WS)
    expect(files.get(CLAUDE_SKILL)).toBe(copy)
    expect(manifest()).toStrictEqual(before)
    expect(manifest().skills).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ skillId: 'cate/cooperate-cli', targetId: 'claude-code' }),
      expect.objectContaining({ skillId: 'cate/cooperate-cli', targetId: TEST_AGENT_DIR }),
    ]))
  })

  it('phase17 T-I-050 seeds both Pi skills with teaching off and old cliSkillInstallEnabled false', async () => {
    profile.userData = makeTestTemp('seed-profile-')
    const settingsFile = await import('../../main/settingsFile')
    try {
      // A profile from before the switch moved: the old install switch is still off on disk.
      const stored = path.join(profile.userData, 'settings.json')
      fs.writeFileSync(stored, JSON.stringify({ cliSkillInstallEnabled: false }))
      settingsFile.loadSettingsSync()
      dirs.add(`${WS}/.claude`)
      settingsState.teachCateCommand = false
      await seedCateCliSkill(WS)
      expect(files.get(CATE_AGENT_SKILL)).toContain('name: cooperate-cli')
      expect(files.get(CATE_AGENT_RESEARCH_SKILL)).toContain('name: cooperate-research')
      const piRows = manifest().skills.filter(row => row.targetId === TEST_AGENT_DIR)
      expect(piRows.map(row => row.skillId).sort()).toStrictEqual(['cate/cooperate-artifact', 'cate/cooperate-build-extension', 'cate/cooperate-cli', 'cate/cooperate-design', 'cate/cooperate-pptx', 'cate/cooperate-research'])
      expect([...files.keys()].filter(file => !file.startsWith(`${WS}/${TEST_PROJECT_DIR}/`))).toStrictEqual([])
    } finally {
      settingsFile.flushPendingWritesSync()
      fs.rmSync(profile.userData, { recursive: true, force: true })
    }
  })

  it('T-I-015 seeds cate-agent always, skips targets whose tool dir is absent', async () => {
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_SKILL)).toContain('name: cooperate-cli')
    expect(files.get(CATE_AGENT_RESEARCH_SKILL)).toContain('name: cooperate-research')
    // The bundle names the product with brand tokens; the seeded copy has them filled.
    expect(files.get(CATE_AGENT_SKILL)).toContain(`# ${BRAND.name} CLI`)
    expect(files.get(CATE_AGENT_SKILL)).not.toContain('{{brand.')
    expect(files.has(CLAUDE_SKILL)).toBe(false)
    expect(dirs.has(`${WS}/.agents`)).toBe(false)
    const m = manifest()
    expect(m.skills).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ skillId: 'cate/cooperate-cli', targetId: TEST_AGENT_DIR }),
      expect.objectContaining({ skillId: 'cate/cooperate-research', targetId: TEST_AGENT_DIR }),
    ]))
    expect(m.seeded).toStrictEqual(expect.arrayContaining([
      expect.stringMatching(markerFor(TEST_AGENT_DIR)),
      expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-research')),
    ]))
  })

  it('shares an in-flight seed between workspace opening and Pi startup', async () => {
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve })
    const began = new Promise<void>(resolve => { entered = resolve })
    const runtime = makeRuntime()
    const originalReadFile = runtime.file.readFile
    runtime.file.readFile = async (p: string) => {
      if (p === MANIFEST) {
        entered()
        await waiting
      }
      return originalReadFile(p)
    }
    resolve.mockReturnValue(runtime)
    const opening = seedCateCliSkill(WS)
    await began
    const startingPi = seedCateCliSkill(WS)
    expect(resolve).toHaveBeenCalledTimes(1)
    release()
    await Promise.all([opening, startingPi])
    expect(files.get(CATE_AGENT_SKILL)).toContain('name: cooperate-cli')
  })

  it('seeds a target once its tool dir exists', async () => {
    dirs.add(`${WS}/.claude`)
    await seedCateCliSkill(WS)
    expect(files.has(CLAUDE_SKILL)).toBe(true)
    const m = manifest()
    // Both cooperate-cli and cooperate-research are seeded for cate-agent; cooperate-cli also for claude-code
    expect(m.seeded).toStrictEqual(expect.arrayContaining([
      expect.stringMatching(markerFor('claude-code')),
      expect.stringMatching(markerFor(TEST_AGENT_DIR)),
      expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-research')),
    ]))
  })

  it('seeds cooperate-research for cate-agent only, even when other tool dirs exist', async () => {
    dirs.add(`${WS}/.claude`)
    await seedCateCliSkill(WS)
    expect(files.has(CLAUDE_SKILL)).toBe(true)
    expect(files.has(`${WS}/.claude/skills/cooperate-research/SKILL.md`)).toBe(false)
    const m = manifest()
    expect(m.skills.filter((s) => s.skillId === 'cate/cooperate-research').map((s) => s.targetId)).toStrictEqual([TEST_AGENT_DIR])
    expect(m.seeded!.filter((s) => s.startsWith('cate/cooperate-research:'))).toStrictEqual([
      expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-research')),
    ])
  })

  it('a tool dir appearing later is picked up by the next open', async () => {
    await seedCateCliSkill(WS)
    expect(files.has(CLAUDE_SKILL)).toBe(false)
    dirs.add(`${WS}/.claude`)
    await seedCateCliSkill(WS)
    expect(files.has(CLAUDE_SKILL)).toBe(true)
  })

  it('never rewrites a seeded copy (edits survive re-open)', async () => {
    await seedCateCliSkill(WS)
    files.set(CATE_AGENT_SKILL, 'user edited')
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_SKILL)).toBe('user edited')
  })

  it('an uninstall sticks: marker present but skill gone -> not reinstalled', async () => {
    await seedCateCliSkill(WS)
    // Simulate the modal's uninstall: file and manifest entry removed, marker kept.
    files.delete(CATE_AGENT_SKILL)
    files.set(MANIFEST, JSON.stringify({ skills: [], seeded: [`cate/cooperate-cli:${TEST_AGENT_DIR}`] }))
    await seedCateCliSkill(WS)
    expect(files.has(CATE_AGENT_SKILL)).toBe(false)
  })

  it('a pre-existing manual install just gets its marker, no overwrite', async () => {
    files.set(CATE_AGENT_SKILL, 'manually installed, edited')
    files.set(
      MANIFEST,
      JSON.stringify({ skills: [{ skillId: 'cate/cooperate-cli', name: 'cooperate-cli', targetId: TEST_AGENT_DIR, path: CATE_AGENT_SKILL, origin: 'local' }] }),
    )
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_SKILL)).toBe('manually installed, edited')
    // cooperate-cli marker is added; cooperate-research is also seeded fresh
    expect(manifest().seeded).toStrictEqual(expect.arrayContaining([
      expect.stringMatching(markerFor(TEST_AGENT_DIR)),
      expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-research')),
    ]))
  })

  it('T-U-034 seeds cooperate-artifact for the agent only', async () => {
    dirs.add(`${WS}/.claude`)
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_ARTIFACT_SKILL)).toContain('name: cooperate-artifact')
    expect(files.has(`${WS}/.claude/skills/cooperate-artifact/SKILL.md`)).toBe(false)
    expect(manifest().skills.filter(s => s.skillId === 'cate/cooperate-artifact').map(s => s.targetId)).toStrictEqual([TEST_AGENT_DIR])
    expect(manifest().seeded).toStrictEqual(expect.arrayContaining([expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-artifact'))]))
  })

  // PPTX Presentations Test Plan §4.2.9 (REQ-012 AC4).
  it('T-U-064 seeds cooperate-pptx for the agent only, with its references and scripts', async () => {
    dirs.add(`${WS}/.claude`)
    await seedCateCliSkill(WS)
    const dir = `${WS}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-pptx`
    expect(files.get(`${dir}/SKILL.md`)).toContain('name: cooperate-pptx')
    expect(files.has(`${dir}/reference/read-and-edit.md`)).toBe(true)
    expect(files.has(`${dir}/scripts/fill-from-examples.ts`)).toBe(true)
    expect(files.has(`${WS}/.claude/skills/cooperate-pptx/SKILL.md`)).toBe(false)
    expect(manifest().skills.filter(s => s.skillId === 'cate/cooperate-pptx').map(s => s.targetId)).toStrictEqual([TEST_AGENT_DIR])
  })

  it('T-U-134 seeds both design references for the built-in agent', async () => {
    dirs.add(`${WS}/.claude`)
    await seedCateCliSkill(WS)
    const dir = `${WS}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills/cooperate-design`
    expect(files.get(`${dir}/SKILL.md`)).toContain('name: cooperate-design')
    expect(files.get(`${dir}/references/extensions.md`)).toContain('Refresh')
    expect(files.get(`${dir}/references/artifacts.md`)).toContain('bg-background')
    expect(manifest().skills.filter(s => s.skillId === 'cate/cooperate-design').map(s => s.targetId)).toStrictEqual([TEST_AGENT_DIR])
  })

  it('T-U-034 refreshes an unedited cooperate-artifact copy and keeps an edited one', async () => {
    await seedCateCliSkill(WS)
    const m = manifest()
    const old = 'older cooperate-artifact bundle'
    files.set(CATE_AGENT_ARTIFACT_SKILL, old)
    files.set(MANIFEST, JSON.stringify({ skills: m.skills, seeded: [...m.seeded!.filter(s => !s.startsWith('cate/cooperate-artifact:')), `cate/cooperate-artifact:${TEST_AGENT_DIR}@${hashOf(old)}`] }))
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_ARTIFACT_SKILL)).toContain('name: cooperate-artifact')
    expect(manifest().seeded!.find(s => s.startsWith(`cate/cooperate-artifact:${TEST_AGENT_DIR}@`))).not.toContain(hashOf(old))

    const after = manifest()
    files.set(CATE_AGENT_ARTIFACT_SKILL, 'user edited')
    files.set(MANIFEST, JSON.stringify({ skills: after.skills, seeded: [...after.seeded!.filter(s => !s.startsWith('cate/cooperate-artifact:')), `cate/cooperate-artifact:${TEST_AGENT_DIR}@000000000000`] }))
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_ARTIFACT_SKILL)).toBe('user edited')
  })

  it('T-U-001 seeds cooperate-build-extension for the agent only, with its references and the reference extension', async () => {
    dirs.add(`${WS}/.claude`)
    await seedCateCliSkill(WS)
    const md = files.get(BUILD_EXTENSION_SKILL)
    expect(md).toContain('name: cooperate-build-extension')
    // The product is named by its token in the bundle and by its name once seeded.
    expect(md).toContain(BRAND.name)
    expect(md).not.toContain('{{brand.')
    for (const file of ['references/manifest.md', 'references/panel.md', 'references/data.md', 'references/upgrades.md',
      'reference/manifest.json', 'reference/index.html', 'reference/main.jsx', 'reference/actions.mjs', 'reference/upgrade.js',
      'reference/sample/item.yaml', 'reference/sample-format-1/item.yaml']) {
      expect(files.has(`${BUILD_EXTENSION_DIR}/${file}`), file).toBe(true)
    }
    // Code and data are seeded as shipped, with the host API global's token filled.
    for (const file of ['reference/main.jsx', 'reference/ReadingList.jsx', 'reference/manifest.json', 'reference/sample/item.yaml']) {
      expect(files.get(`${BUILD_EXTENSION_DIR}/${file}`), file).toBe(applyBrandTokens(fs.readFileSync(path.join('resources/skills/cooperate-build-extension', file), 'utf8')))
      expect(files.get(`${BUILD_EXTENSION_DIR}/${file}`), file).not.toContain('{{brand.')
    }
    expect(files.get(`${BUILD_EXTENSION_DIR}/reference/main.jsx`)).toContain(`const ${BRAND.pinned.extensionGlobal} = window.${BRAND.pinned.extensionGlobal}\n`)
    expect([...files.keys()].filter(file => file.includes('/.claude/') && file.includes('cooperate-build-extension'))).toStrictEqual([])
    expect(manifest().skills.filter(s => s.skillId === 'cate/cooperate-build-extension').map(s => s.targetId)).toStrictEqual([TEST_AGENT_DIR])
    expect(manifest().seeded).toStrictEqual(expect.arrayContaining([expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-build-extension'))]))
  })

  it('T-U-001 refreshes an unedited cooperate-build-extension copy on update and keeps a user-edited one', async () => {
    await seedCateCliSkill(WS)
    const shipped = files.get(BUILD_EXTENSION_SKILL)!
    const current = manifest().seeded!.find(s => s.startsWith(`cate/cooperate-build-extension:${TEST_AGENT_DIR}@`))!
    const withMarker = (marker: string) => {
      const m = manifest()
      files.set(MANIFEST, JSON.stringify({ skills: m.skills, seeded: [...m.seeded!.filter(s => !s.startsWith('cate/cooperate-build-extension:')), marker] }))
    }
    const hashInstalled = () => {
      const h = crypto.createHash('sha256')
      const prefix = `${BUILD_EXTENSION_DIR}/`
      for (const key of [...files.keys()].filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length)).sort((a, b) => a.localeCompare(b))) {
        h.update(key).update('\0').update(files.get(prefix + key)!).update('\0')
      }
      return h.digest('hex').slice(0, 12)
    }

    // An older app's bundle, untouched by the user: its marker carries its own hash.
    files.set(BUILD_EXTENSION_SKILL, 'older cooperate-build-extension bundle')
    files.set(`${BUILD_EXTENSION_DIR}/reference/main.jsx`, 'older panel')
    withMarker(`cate/cooperate-build-extension:${TEST_AGENT_DIR}@${hashInstalled()}`)
    await seedCateCliSkill(WS)
    expect(files.get(BUILD_EXTENSION_SKILL)).toBe(shipped)
    expect(files.get(`${BUILD_EXTENSION_DIR}/reference/main.jsx`)).toBe(applyBrandTokens(fs.readFileSync('resources/skills/cooperate-build-extension/reference/main.jsx', 'utf8')))
    expect(manifest().seeded).toContain(current)

    // Edited by the user since an older seed: the copy is kept, whichever file was edited.
    files.set(`${BUILD_EXTENSION_DIR}/references/panel.md`, 'user edited')
    withMarker(`cate/cooperate-build-extension:${TEST_AGENT_DIR}@000000000000`)
    await seedCateCliSkill(WS)
    expect(files.get(`${BUILD_EXTENSION_DIR}/references/panel.md`)).toBe('user edited')
    expect(files.get(BUILD_EXTENSION_SKILL)).toBe(shipped)
    expect(manifest().seeded).toContain(`cate/cooperate-build-extension:${TEST_AGENT_DIR}@000000000000`)
  })

  it('refreshes an unedited copy from an older bundle', async () => {
    await seedCateCliSkill(WS)
    // Rewind the install to an "older bundle": old content plus a marker
    // carrying that content's hash (what the older app would have written).
    const old = 'old bundle content'
    const m = manifest()
    files.set(CATE_AGENT_SKILL, old)
    // Keep only the cooperate-cli marker (simulating an older bundle that only had cooperate-cli)
    files.set(MANIFEST, JSON.stringify({ skills: m.skills, seeded: [`cate/cooperate-cli:${TEST_AGENT_DIR}@${hashOf(old)}`] }))
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_SKILL)).toContain('name: cooperate-cli')
    // cooperate-cli is refreshed, cooperate-research is seeded fresh
    const seeded = manifest().seeded!
    expect(seeded).toStrictEqual(expect.arrayContaining([
      expect.stringMatching(markerFor(TEST_AGENT_DIR)),
      expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-research')),
    ]))
    expect(seeded.find(s => s.startsWith(`cate/cooperate-cli:${TEST_AGENT_DIR}@`))).not.toContain(hashOf(old))
  })

  it('never overwrites an edited copy, even across bundle versions', async () => {
    await seedCateCliSkill(WS)
    // Seeded by an old bundle (marker hash ≠ current bundle) and then edited by
    // the user (content hash ≠ marker hash): the edit wins, the marker stays.
    const m = manifest()
    files.set(CATE_AGENT_SKILL, 'user edited')
    files.set(MANIFEST, JSON.stringify({ skills: m.skills, seeded: [`cate/cooperate-cli:${TEST_AGENT_DIR}@000000000000`] }))
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_SKILL)).toBe('user edited')
    // cooperate-cli marker is preserved (user edit); cooperate-research is seeded fresh
    expect(manifest().seeded).toStrictEqual(expect.arrayContaining([
      `cate/cooperate-cli:${TEST_AGENT_DIR}@000000000000`,
      expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-research')),
    ]))
  })

  it('a pre-hash marker migrates: the copy is refreshed and the marker gains a hash', async () => {
    await seedCateCliSkill(WS)
    const m = manifest()
    files.set(CATE_AGENT_SKILL, 'stale pre-rework doc')
    // Simulate a pre-hash marker (no @hash suffix) for cooperate-cli only
    files.set(MANIFEST, JSON.stringify({ skills: m.skills, seeded: [`cate/cooperate-cli:${TEST_AGENT_DIR}`] }))
    await seedCateCliSkill(WS)
    expect(files.get(CATE_AGENT_SKILL)).toContain('name: cooperate-cli')
    // cooperate-cli gets a hash, cooperate-research is seeded fresh
    expect(manifest().seeded).toStrictEqual(expect.arrayContaining([
      expect.stringMatching(markerFor(TEST_AGENT_DIR)),
      expect.stringMatching(markerFor(TEST_AGENT_DIR, 'cate/cooperate-research')),
    ]))
  })

  it('is a no-op when the runtime is not connected yet', async () => {
    resolve.mockImplementation(() => {
      throw new Error('not connected')
    })
    await expect(seedCateCliSkill(WS)).resolves.toBeUndefined()
    expect(files.size).toBe(0)
  })
})

describe('T-U-20.1.05 seed markers and folders follow the brand registry', () => {
  it('T-U-20.1.05 seeds under the configured project and agent folders, and the marker names the agent folder', async () => {
    vi.resetModules()
    vi.doMock('../../shared/brand', () => swappedBrandModule())
    profile.appRoot = swappedAppRoot()
    try {
      const { seedCateCliSkill: seed } = await import('./seedWorkspaceCliSkill')
      await seed(WS)
      const project = `${WS}/${SWAPPED_PINNED.projectDirName}`
      const stored = JSON.parse(files.get(`${project}/skills.json`) ?? 'null') as { skills: Array<{ targetId: string; path: string }>; seeded: string[] }
      expect(stored).not.toBeNull()
      expect(stored.skills.length).toBeGreaterThan(0)
      expect(stored.skills.map(row => row.targetId)).toStrictEqual(stored.skills.map(() => SWAPPED_PINNED.agentDirName))
      expect(stored.seeded.length).toBeGreaterThan(0)
      for (const marker of stored.seeded) expect(marker).toMatch(new RegExp(`:${SWAPPED_PINNED.agentDirName}@[0-9a-f]{12}$`))
      const written = [...files.keys()]
      expect(written.filter(file => file.endsWith('/SKILL.md')).every(file => file.startsWith(`${project}/${SWAPPED_PINNED.agentDirName}/skills/`))).toBe(true)
      expect(written.filter(file => file.includes('/.cooperate/') || file.includes('cate-agent'))).toStrictEqual([])
      expect(JSON.stringify(stored)).not.toContain('cate-agent')
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
      fs.rmSync(profile.appRoot, { recursive: true, force: true })
      profile.appRoot = ''
    }
  })
})

describe('T-U-20.1.17 bundled skill names follow the brand registry', () => {
  async function seedSwapped(): Promise<void> {
    vi.resetModules()
    vi.doMock('../../shared/brand', () => swappedBrandModule())
    profile.appRoot = swappedAppRoot()
    try {
      const { seedCateCliSkill: seed } = await import('./seedWorkspaceCliSkill')
      await seed(WS)
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
      fs.rmSync(profile.appRoot, { recursive: true, force: true })
      profile.appRoot = ''
    }
  }
  const prefix = SWAPPED_PINNED.skillPrefix
  const agentSkills = `${WS}/${SWAPPED_PINNED.projectDirName}/${SWAPPED_PINNED.agentDirName}/skills`

  it('T-U-20.1.17 seeds every bundled skill under the configured prefix, folder and name: field alike', async () => {
    await seedSwapped()
    const stored = JSON.parse(files.get(`${WS}/${SWAPPED_PINNED.projectDirName}/skills.json`) ?? 'null') as { skills: Array<{ skillId: string; name: string }>; seeded: string[] }
    for (const slug of ['cli', 'research', 'artifact', 'build-extension', 'pptx']) {
      const skill = files.get(`${agentSkills}/${prefix}${slug}/SKILL.md`)
      expect(skill, slug).toMatch(new RegExp(`^name: ${prefix}${slug}$`, 'm'))
      expect(stored.skills.map(row => row.name), slug).toContain(`${prefix}${slug}`)
      expect(stored.seeded.some(marker => marker.startsWith(`cate/${prefix}${slug}:`)), slug).toBe(true)
    }
    const written = [...files.keys()]
    expect(written.filter(file => /\/skills\/cate-/.test(file))).toStrictEqual([])
    for (const file of written.filter(file => file.endsWith('/SKILL.md'))) {
      expect(files.get(file), file).not.toMatch(/^name: cate-/m)
      expect(files.get(file), file).not.toContain('{{brand.')
    }
  })

  it('T-U-20.1.17 the "teach the command" gate seeds the renamed CLI skill for a terminal agent, and only when on', async () => {
    dirs.add(`${WS}/.claude`)
    settingsState.teachCateCommand = false
    await seedSwapped()
    expect([...files.keys()].filter(file => file.includes('/.claude/'))).toStrictEqual([])
    settingsState.teachCateCommand = true
    await seedSwapped()
    const copy = files.get(`${WS}/.claude/skills/${prefix}cli/SKILL.md`)
    expect(copy).toMatch(new RegExp(`^name: ${prefix}cli$`, 'm'))
    expect(files.has(`${WS}/.claude/skills/cooperate-cli/SKILL.md`)).toBe(false)
  })

  it('T-U-20.1.17 a bundled skill missing under the configured name is skipped, not seeded under another name', async () => {
    vi.resetModules()
    vi.doMock('../../shared/brand', () => swappedBrandModule())
    // No swapped app folder: the repo holds only the current prefix's folders.
    try {
      const { seedCateCliSkill: seed } = await import('./seedWorkspaceCliSkill')
      await seed(WS)
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
    }
    expect([...files.keys()].filter(file => file.endsWith('/SKILL.md'))).toStrictEqual([])
  })
})
