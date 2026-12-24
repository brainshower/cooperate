import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => '/tmp/cate-test-data',
  },
}))
import { fileRuntime, writeSkill } from '../test/runtime'
import {
  emptySkillsConfig,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
import { checkSkills, noSignInReply, runSkillsLoader } from './skillsCheck'
import { installSkillsSetting } from '../../agent/main/installSkillsSetting'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

let root: string
beforeEach(async () => {
  root = makeTestTemp('skills-check-')
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})
describe('real pi skills check', () => {
  it('S1 T-I-009 T-I-019 T-I-020 returns enabled, disabled, failed and overridden rows without a chat or package install', async () => {
    const runtime = fileRuntime(root)
    const config = emptySkillsConfig()
    config.workspaces[root] = {
      ...workspaceSkillsConfig(),
      folders: ['skills'],
      off: ['skills/off/SKILL.md'],
    }
    await writeSkill(path.join(root, 'skills'), 'good')
    await writeSkill(path.join(root, 'skills'), 'off')
    await writeSkill(path.join(root, 'skills'), 'bad', 'bad', '')
    await writeSkill(path.join(root, 'skills'), 'one', 'same')
    await writeSkill(path.join(root, 'skills'), 'two', 'same')
    await installSkillsSetting(runtime, root, root, config)
    const before = Date.now()
    const result = await checkSkills(runtime, {
      config,
      workspace: root,
      cwd: root,
      home: root,
    })
    expect(Date.now() - before).toBeLessThan(5000)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.message)
    expect(result.skills).toHaveLength(5)
    expect(result.skills.find((s) => s.name === 'good')?.loaded).toBe(true)
    expect(result.skills.find((s) => s.name === 'off')).toMatchObject({
      enabled: false,
      loaded: false,
      problems: [],
    })
    expect(
      result.skills.find((s) => s.name === 'bad')?.problems[0],
    ).toMatchObject({ kind: 'no-description', severity: 'error' })
    expect(result.skills.filter((s) => s.overriddenBy)).toHaveLength(1)
    expect(await fs.readdir(path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}`))).toStrictEqual([
      'settings.json',
    ])
  }, 10000)
  it('T-I-014 T-I-022 checks Global without a workspace and required skills ahead of namesakes', async () => {
    const config = emptySkillsConfig()
    const runtime = fileRuntime(root)
    await writeSkill(path.join(root, '.agents/skills'), 'global')
    const global = await checkSkills(runtime, { config, cwd: root, home: root })
    expect(global.ok && global.skills.map((s) => s.scope)).toStrictEqual(['global'])
    await writeSkill(path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills`), 'cooperate-cli')
    await writeSkill(path.join(root, '.agents/skills'), 'cooperate-cli')
    const result = await checkSkills(runtime, {
      config,
      workspace: root,
      cwd: root,
      home: root,
    })
    expect(
      result.ok && result.skills.find((s) => s.scope === 'required')?.loaded,
    ).toBe(true)
    expect(
      result.ok &&
        result.skills.find(
          (s) =>
            s.filePath === path.join(root, '.agents/skills/cooperate-cli/SKILL.md'),
        )?.overriddenBy?.scope,
    ).toBe('required')
  }, 10000)
  it('T-I-023 stops a hung process and rejects invalid results', async () => {
    const runtime = fileRuntime(root)
    runtime.agent.start = vi.fn().mockResolvedValue({ id: 'hang', pid: 1 })
    runtime.agent.stop = vi.fn()
    await expect(
      runSkillsLoader(
        runtime,
        { config: emptySkillsConfig(), cwd: root, home: root },
        30,
      ),
    ).rejects.toThrow('timed out')
    expect(runtime.agent.stop).toHaveBeenCalled()
    expect(await fs.readdir(root)).toStrictEqual([])
  })
})

it('validates terminal-only skills without letting them shadow Cate global winners', async () => {
  const runtime = fileRuntime(root)
  const config = emptySkillsConfig()
  const home = path.join(root, 'home')
  const one = await writeSkill(
    path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills`),
    'same',
  )
  const bad = await writeSkill(
    path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills`),
    'bad',
    'bad',
    '',
  )
  await writeSkill(path.join(home, '.agents/skills'), 'same')
  config.workspaces[root] = {
    ...workspaceSkillsConfig(),
    availableTo: {
      [one.slice(root.length + 1)]: ['claude-code'],
      [bad.slice(root.length + 1)]: ['claude-code'],
    },
  }
  const result = await checkSkills(runtime, {
    config,
    workspace: root,
    cwd: root,
    home,
  })
  expect(result.ok).toBe(true)
  if (!result.ok) throw Error(result.message)
  expect(result.skills.find((s) => s.scope === 'global')).toMatchObject({
    loaded: true,
    overriddenBy: undefined,
  })
  expect(result.skills.find((s) => s.name === 'bad')?.problems).toContainEqual(
    expect.objectContaining({ kind: 'no-description', severity: 'error' }),
  )
}, 10000)
it('T-U-019 T-I-020 ignores project packages/extensions and reports only missing user folders', async () => {
  const runtime = fileRuntime(root)
  const config = emptySkillsConfig()
  config.workspaces[root] = { ...workspaceSkillsConfig(), folders: ['missing'] }
  await fs.mkdir(path.join(root, '.pi'), { recursive: true })
  const sentinel = path.join(root, '.pi/settings.json')
  const raw = JSON.stringify({
    packages: ['npm:nonexistent-cate-must-not-install'],
    skills: ['/must-not-read'],
    extensions: ['/must-not-execute'],
  })
  await fs.writeFile(sentinel, raw)
  const result = await checkSkills(runtime, {
    config,
    workspace: root,
    cwd: root,
    home: path.join(root, 'home'),
  })
  expect(result.ok && result.missingFolders).toStrictEqual([
    path.join(root, 'missing'),
  ])
  expect(result.ok && result.skills).toStrictEqual([])
  expect(await fs.readFile(sentinel, 'utf8')).toBe(raw)
  expect(await fs.readdir(path.join(root, '.pi'))).toStrictEqual(['settings.json'])
}, 10000)

it.each(['exit', 'json'])(
  'T-I-023 fails a %s check without retaining scratch files',
  async (mode) => {
    const runtime = fileRuntime(root)
    runtime.agent.start = vi.fn(async (options, _event, exited) => {
      if (mode === 'exit') exited(options.id, 1, 'check failed')
      else {
        const input = JSON.parse(options.env!.COOPERATE_SKILLS_CHECK_INPUT!)
        await fs.writeFile(input.output, 'not json')
        exited(options.id, 0, '')
      }
      return { id: options.id, pid: 1 }
    }) as typeof runtime.agent.start
    runtime.agent.stop = vi.fn()
    const result = await checkSkills(runtime, {
      config: emptySkillsConfig(),
      cwd: root,
      home: root,
    })
    expect(result.ok).toBe(false)
    expect(await fs.readdir(root)).toStrictEqual([])
  },
)
it('T-I-009 pi agrees across workspace/global, built-in, and added-folder precedence', async () => {
  const runtime = fileRuntime(root)
  const config = emptySkillsConfig()
  const home = path.join(root, 'home')
  config.workspaces[root] = {
    ...workspaceSkillsConfig(),
    folders: ['early', 'late'],
  }
  const expected = new Map<string, string>()
  for (const [name, first, second] of [
    ['across', '.agents/skills', 'HOME/.agents/skills'],
    ['builtins', '.agents/skills', `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/skills`],
    ['added', 'early', 'late'],
    ['user-global', 'early', 'HOME/.agents/skills'],
  ]) {
    const locate = (folder: string) =>
      folder.startsWith('HOME/')
        ? path.join(home, folder.slice(5))
        : path.join(root, folder)
    expected.set(name, await writeSkill(locate(first), name))
    await writeSkill(locate(second), name)
  }
  const result = await checkSkills(runtime, {
    config,
    workspace: root,
    cwd: root,
    home,
  })
  if (!result.ok) throw Error(result.message)
  for (const [name, winner] of expected) {
    const rows = result.skills.filter((s) => s.name === name)
    expect(rows.find((s) => s.loaded)?.filePath).toBe(winner)
    expect(rows.find((s) => s.overriddenBy)?.overriddenBy?.filePath).toBe(
      winner,
    )
  }
}, 10000)

it('T-I-020 T-I-022 checks Global with a missing agents folder without creating it', async () => {
  const home = path.join(root, 'empty-home'),
    cwd = path.join(root, 'scratch')
  await fs.mkdir(home)
  await fs.mkdir(cwd)
  const result = await checkSkills(fileRuntime(root), {
    config: emptySkillsConfig(),
    cwd,
    home,
  })
  expect(result).toMatchObject({ ok: true, skills: [], missingFolders: [] })
  expect(await fs.readdir(home)).toStrictEqual([])
}, 10000)

describe('sign-ins during the check', () => {
  it('starts Pi through the launcher with the credential protocol and answers every request with no sign-ins', async () => {
    const runtime = fileRuntime(root)
    await writeSkill(path.join(root, '.agents/skills'), 'global')
    const start = vi.spyOn(runtime.agent, 'start')
    const replies: string[] = []
    const writeLine = runtime.agent.writeLine.bind(runtime.agent)
    runtime.agent.writeLine = (id, line) => { replies.push(line); writeLine(id, line) }
    const result = await checkSkills(runtime, { config: emptySkillsConfig(), cwd: root, home: root })
    expect(result.ok && result.skills.map((s) => s.name)).toStrictEqual(['global'])
    const env = start.mock.calls[0][0].env!
    expect(env.COOPERATE_AUTH_VERSION).toBe('1')
    expect(env.COOPERATE_AUTH_TOKEN).toMatch(/^[0-9a-f]{64}$/)
    expect(env.COOPERATE_AUTH_PARENT).toBe('')
    // Pi asked which sign-ins exist, and every answer was empty.
    expect(replies.length).toBeGreaterThan(0)
    for (const reply of replies.map((line) => JSON.parse(line) as Record<string, unknown>)) {
      expect(reply).toMatchObject({ type: 'cate_credentials_response', success: true })
      expect(reply.data === undefined || (Array.isArray(reply.data) && reply.data.length === 0)).toBe(true)
    }
  }, 10000)

  it('uses a new token for each check', async () => {
    const runtime = fileRuntime(root)
    const start = vi.spyOn(runtime.agent, 'start')
    await checkSkills(runtime, { config: emptySkillsConfig(), cwd: root, home: root })
    await checkSkills(runtime, { config: emptySkillsConfig(), cwd: root, home: root })
    const [first, second] = start.mock.calls.map((call) => call[0].env!.COOPERATE_AUTH_TOKEN)
    expect(first).not.toBe(second)
  }, 10000)
})

describe('noSignInReply', () => {
  const token = 'a'.repeat(64)
  const frame = (overrides: Record<string, unknown> = {}) => JSON.stringify({ type: 'cate_credentials', version: 1, token, id: 'auth-1', request: { operation: 'list' }, ...overrides })

  it('answers a list request with an empty list', () => {
    expect(JSON.parse(noSignInReply(frame(), token)!)).toStrictEqual({ type: 'cate_credentials_response', id: 'auth-1', success: true, data: [] })
  })

  it('answers a read request with no credential', () => {
    expect(JSON.parse(noSignInReply(frame({ id: 'auth-2', request: { operation: 'read', providerId: 'anthropic' } }), token)!))
      .toStrictEqual({ type: 'cate_credentials_response', id: 'auth-2', success: true })
  })

  it.each([
    ['the wrong token', frame({ token: 'b'.repeat(64) })],
    ['another protocol version', frame({ version: 2 })],
    ['an unknown operation', frame({ request: { operation: 'write' } })],
    ['a read with no provider', frame({ request: { operation: 'read' } })],
    ['an id over 100 characters', frame({ id: 'x'.repeat(101) })],
    ['a missing id', frame({ id: undefined })],
    ['an ordinary Pi line', JSON.stringify({ type: 'response', id: 'r1', success: true })],
    ['a line that is not JSON', 'Loading skills…'],
    ['JSON null', 'null'],
  ])('ignores %s', (_label, line) => {
    expect(noSignInReply(line, token)).toBeNull()
  })
})
