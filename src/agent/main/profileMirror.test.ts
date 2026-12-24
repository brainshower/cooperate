// Test Plans: phase-3b-pi-runtime §4.4, context-service §4.1.29, pi-agent-panel §4.1.4
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Runtime } from '../../main/runtime/types'
import { composePrompt, mirrorProfile, readProfileRoles } from './profileMirror'
import { applyBrandTokens, BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

let userData: string
let profile: string
let files: Map<string, string>
let runtime: Runtime
const home = `/remote/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}`
const agents = `${home}/agents`
const bundledSource = path.resolve('src/agent/profile')
const role = (name: string, description = `${name} description`) => `---\nname: ${name}\ndescription: ${description}\n---\nRole body\n`

beforeEach(async () => {
  userData = makeTestTemp('profile-mirror-')
  profile = path.join(userData, 'agent', 'profile')
  await fs.mkdir(path.join(profile, 'agents'), { recursive: true })
  await fs.writeFile(path.join(profile, 'SYSTEM.md'), 'Profile fixture\n')
  files = new Map()
  runtime = { id: 'ssh:test', file: {
    readFile: vi.fn(async (file: string) => {
      if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return files.get(file)!
    }),
    writeFile: vi.fn(async (file: string, content: string) => { files.set(file, content); return file }),
    mkdir: vi.fn(async () => {}),
    remove: vi.fn(async (file: string) => {
      if (!files.delete(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    }),
  } } as unknown as Runtime
})
afterEach(async () => { await fs.rm(userData, { recursive: true, force: true }) })

describe('profile mirroring', () => {
  it('T-U-3b.4.04 composes verbatim system text and roles in supplied directory order', () => {
    expect(composePrompt('Original\n', [{ name: 'z', description: 'Last' }, { name: 'a', description: 'First' }]))
      .toBe('Original\n\n\n## Available roles for spawn_agent\n- z — Last\n- a — First')
  })
  it('T-U-3b.4.21 mirrors every Markdown role and records exactly their names on a remote runtime', async () => {
    await fs.writeFile(path.join(profile, 'agents', 'analyst.md'), role('analyst'))
    await fs.writeFile(path.join(profile, 'agents', 'invalid.md'), 'No frontmatter')
    await fs.writeFile(path.join(profile, 'agents', 'notes.txt'), 'not a role')
    await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
    expect(files.get(`${agents}/analyst.md`)).toBe(role('analyst'))
    expect(files.get(`${agents}/invalid.md`)).toBe('No frontmatter')
    expect(JSON.parse(files.get(`${agents}/.profile-mirror.json`)!)).toStrictEqual(['analyst.md', 'invalid.md'])
    expect([...files.keys()]).toStrictEqual([`${agents}/analyst.md`, `${agents}/invalid.md`, `${agents}/.profile-mirror.json`, `${home}/profile/system-prompt.md`])
  })
  it('T-U-3b.4.22 removes a deleted mirrored role and shrinks the manifest', async () => {
    await fs.writeFile(path.join(profile, 'agents', 'analyst.md'), role('analyst'))
    await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
    await fs.unlink(path.join(profile, 'agents', 'analyst.md'))
    await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
    expect(files.has(`${agents}/analyst.md`)).toBe(false)
    expect(JSON.parse(files.get(`${agents}/.profile-mirror.json`)!)).toStrictEqual([])
  })
  it('T-U-3b.4.23 preserves files not owned by the mirror across repeated mirrors', async () => {
    files.set(`${agents}/private.md`, 'private')
    for (let i = 0; i < 2; i++) {
      await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
      expect(files.get(`${agents}/private.md`)).toBe('private')
    }
    expect(runtime.file.remove).not.toHaveBeenCalledWith(`${agents}/private.md`)
  })
  it('T-U-3b.4.24 removes baseline legacy roles once and preserves later unmanifested replacements', async () => {
    for (const name of ['scout.md', 'planner.md', 'worker.md']) {
      files.set(`${agents}/${name}`, await fs.readFile(path.resolve('src/test/piHarness/fixtures/agents-legacy', name), 'utf8'))
    }
    await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
    for (const name of ['scout.md', 'planner.md', 'worker.md']) expect(files.has(`${agents}/${name}`)).toBe(false)
    files.set(`${agents}/scout.md`, 'user replacement')
    vi.mocked(runtime.file.remove).mockClear()
    await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
    expect(files.get(`${agents}/scout.md`)).toBe('user replacement')
    expect(runtime.file.remove).not.toHaveBeenCalled()
  })
  it('T-U-3b.4.26 lists a user-added profile role in the composed prompt', async () => {
    await fs.writeFile(path.join(profile, 'agents', 'analyst.md'), role('analyst'))
    const target = await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
    expect(files.get(target)).toBe(composePrompt('Profile fixture\n', [{ name: 'analyst', description: 'analyst description' }]))
  })
  it('T-U-3b.4.27 excludes roles without string name and description, following Pi directory order', async () => {
    const entries = { 'z.md': role('z'), 'a.md': role('a'), 'missing-name.md': '---\ndescription: hi\n---', 'missing-description.md': '---\nname: nope\n---', 'numeric.md': '---\nname: 5\ndescription: nope\n---' }
    for (const [name, body] of Object.entries(entries)) await fs.writeFile(path.join(profile, 'agents', name), body)
    const expected = (await fs.readdir(path.join(profile, 'agents'))).filter((name) => name === 'z.md' || name === 'a.md').map((file) => ({ name: file[0], description: `${file[0]} description` }))
    await expect(readProfileRoles(profile)).resolves.toStrictEqual(expected)
  })
  it('AUX-3b.4.01 uses the bundled prompt after deletion without reseeding the profile', async () => {
    const seedRecord = '{"SYSTEM.md":"previous-seed-hash"}'
    await fs.writeFile(path.join(profile, '.seed.json'), seedRecord)
    await fs.unlink(path.join(profile, 'SYSTEM.md'))
    const warn = vi.fn()
    const target = await mirrorProfile(runtime, '/remote/work', userData, bundledSource, warn)
    const bundledText = await fs.readFile(path.join(bundledSource, 'SYSTEM.md'), 'utf8')
    expect(files.get(target)).toBe(composePrompt(bundledText, []))
    await expect(fs.stat(path.join(profile, 'SYSTEM.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.readFile(path.join(profile, '.seed.json'), 'utf8')).resolves.toBe(seedRecord)
    expect(warn).toHaveBeenCalledExactlyOnceWith(`[profile] prompt missing: ${path.join(profile, 'SYSTEM.md')}; using bundled SYSTEM.md`)
  })
  it('AUX-3b.4.02 mirrors malformed role YAML but lists only the other valid roles', async () => {
    const broken = '---\nname: broken\ndescription: Reads sources: web\n---\nRole body\n'
    await fs.writeFile(path.join(profile, 'agents', 'broken.md'), broken)
    await fs.writeFile(path.join(profile, 'agents', 'analyst.md'), role('analyst'))
    const warn = vi.fn()
    const target = await mirrorProfile(runtime, '/remote/work', userData, bundledSource, warn)
    expect(files.get(`${agents}/broken.md`)).toBe(broken)
    expect(JSON.parse(files.get(`${agents}/.profile-mirror.json`)!)).toStrictEqual(['analyst.md', 'broken.md'])
    expect(files.get(target)).toBe(composePrompt('Profile fixture\n', [{ name: 'analyst', description: 'analyst description' }]))
    await expect(readProfileRoles(profile, warn)).resolves.toStrictEqual([{ name: 'analyst', description: 'analyst description' }])
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith('[profile] skipping role with malformed YAML: broken.md')
  })
  it('phase17 T-I-076 leaves the workspace description AGENTS.md in the agent folder untouched', async () => {
    const about = 'Workspace description written by the person\n'
    files.set(`${home}/AGENTS.md`, about)
    // A profile that carries its own AGENTS.md must not overwrite the workspace's one.
    await fs.writeFile(path.join(profile, 'AGENTS.md'), 'Profile instructions\n')
    await fs.writeFile(path.join(profile, 'agents', 'analyst.md'), role('analyst'))
    for (let i = 0; i < 2; i++) await mirrorProfile(runtime, '/remote/work', userData, bundledSource)
    expect(files.get(`${home}/AGENTS.md`)).toBe(about)
    const touched = [
      ...vi.mocked(runtime.file.writeFile).mock.calls.map(([file]) => file),
      ...vi.mocked(runtime.file.remove).mock.calls.map(([file]) => file),
    ]
    expect(touched.length).toBeGreaterThan(0)
    expect(touched.filter(file => /AGENTS(\.override)?\.md$/i.test(file))).toStrictEqual([])
  })

})

describe('Pi agent profile (Context Service REQ-029 AC8)', () => {
  it('T-U-047 SYSTEM.md tells agents about cooperate context and cooperate context --live', async () => {
    const system = applyBrandTokens(await fs.readFile(path.join(bundledSource, 'SYSTEM.md'), 'utf8'))
    expect(system).toContain(`\`${BRAND.pinned.cliCommand} context\``)
    expect(system).toContain(`\`${BRAND.pinned.cliCommand} context --live\``)
    expect(system).toMatch(/last captured/i)
  })
})

test('T-U-010 T-U-011 gives primary and workers distinct goal instructions', async () => {
  const { assembleRolePrompt } = await import('./profileMirror')
  const system = await fs.readFile(path.join(bundledSource, 'SYSTEM.md'), 'utf8')
  expect(system).toContain('set_goal')
  expect(system).toContain('After the first request, call `set_goal` with a one-line goal (at most 110 characters).')
  expect(system).toContain('Call it again only when the user clearly changes direction.')
  expect(system).not.toContain('Use available subagent roles')
  const prompt = assembleRolePrompt({ operationalRules: 'Read sources.', defaultPersona: 'Careful.' })
  expect(prompt).toContain('Your goal is set by the agent that spawned you')
  expect(prompt).toContain('ask_user')
  expect(composePrompt('Override', [])).toContain('spawn_agent')
})
test('T-U-098 all bundled worker prompts forbid changing their own goal and omit legacy subagent', async () => {
  const { assembleRolePrompt, parseSpawnRole } = await import('./profileMirror')
  for (const file of (await fs.readdir(path.join(bundledSource, 'agents'))).filter(file => file.endsWith('.md'))) {
    const role = parseSpawnRole(await fs.readFile(path.join(bundledSource, 'agents', file), 'utf8'))
    const prompt = assembleRolePrompt(role)
    expect(prompt, file).toContain('you must not try to change it')
    expect(prompt, file).not.toMatch(/\bsubagent\b/)
    expect(prompt, file).not.toContain('set_goal')
  }
  expect(composePrompt(await fs.readFile(path.join(bundledSource, 'SYSTEM.md'), 'utf8'), await readProfileRoles(bundledSource))).not.toMatch(/\bsubagent\b/)
})
