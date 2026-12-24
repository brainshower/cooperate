// Test Plan: optimization-capture §4.2.5
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { JournalInput } from '../../main/journal/envelope'
import type { Runtime } from '../../main/runtime/types'

const fixture = vi.hoisted(() => ({ runtime: undefined as Runtime | undefined, userData: '' }))
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), getPath: () => fixture.userData } }))
vi.mock('chokidar', () => ({ watch: () => ({ on: vi.fn(), close: vi.fn() }) }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../../main/workspaceConfigStore', () => ({ getWorkspaceConfig: () => ({ terminalAgents: { teachCateCommand: true } }) }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: () => fixture.runtime } }))
vi.mock('../../main/extensions/extensionSkills', () => ({ agentExtensionSkillPaths: async () => [] }))

import { fileRuntime, writeSkill } from '../../skills/test/runtime'
import { seedCateCliSkill } from '../../skills/main/seedWorkspaceCliSkill'
import { SEEDED_SKILL_SLUGS } from '../../skills/main/seededSkills'
import { installSkillsSetting } from './installSkillsSetting'
import { AgentJournal, type JournalSkillRoots } from './agentJournal'
import { emptySkillsConfig } from '../../shared/skillsResolve'
import { bundledSkillName } from '../../shared/bundledNames'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('journal-seeded-skills-'))
  fixture.userData = path.join(root, 'user-data')
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

test('T-U-24.1.26 names every skill CoOperate seeded built-in and a person\'s skill beside them user, in the real seeded layout', async () => {
  const project = path.join(root, 'project')
  const home = path.join(root, 'home')
  await fs.mkdir(project, { recursive: true })
  const runtime = fileRuntime(home)
  fixture.runtime = runtime
  await seedCateCliSkill(project)
  const skills = path.join(project, PROJECT_AGENT_DIR, 'skills')
  const seeded = SEEDED_SKILL_SLUGS.map(slug => path.join(skills, bundledSkillName(slug), 'SKILL.md'))
  for (const file of seeded) await expect(fs.stat(file), file).resolves.toBeTruthy()
  // A skill the person added in the same folder CoOperate seeds into.
  const own = await writeSkill(skills, 'fixture-own-skill')

  let roots: JournalSkillRoots | undefined
  await expect(installSkillsSetting(runtime, project, project, emptySkillsConfig(), [], value => { roots = value })).resolves.toBe(true)
  expect(roots).toBeDefined()
  const events: JournalInput[] = []
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'fixture-actor', panel: () => 'fixture-panel',
    write: event => { events.push(event); return true }, recording: () => true,
    skills: { ...roots!, read: file => runtime.file.readBinary!(file) },
  })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Fixture', goal: '', guidanceHash: '' })
  const reads = [...seeded, own, path.relative(project, seeded[1])]
  reads.forEach((file, index) => {
    journal.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'read-' + index, args: { path: file } })
    journal.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'read-' + index, result: { content: [] } })
  })
  await vi.waitFor(() => expect(events.filter(event => event.kind === 'agent.skill.load')).toHaveLength(reads.length))
  expect(events.filter(event => event.kind === 'agent.skill.load').map(event => [event.data?.name, event.data?.source])).toStrictEqual([
    ...SEEDED_SKILL_SLUGS.map(slug => [bundledSkillName(slug), 'built-in']),
    ['fixture-own-skill', 'user'],
    [bundledSkillName(SEEDED_SKILL_SLUGS[1]), 'built-in'],
  ])
})
