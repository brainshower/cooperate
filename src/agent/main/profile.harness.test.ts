// Test Plan: phase-3b-pi-runtime §4.4
import { applyBrandTokens } from '../../shared/brand'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { handleCodingEvent, useCodingStore } from '../renderer/codingStore'
import { startPi, requireHarnessNode, type PiHarness } from '../../test/piHarness/harness'
import { writeFauxExtension, type FauxStep } from '../../test/piHarness/fauxExtension'
import { AgentLifecycleController } from './agentLifecycle'
import { composePrompt, readProfileRoles } from './profileMirror'
import { makeTestTemp } from '../../test/testTempFolder'

const active: Array<{ pi: PiHarness; lifecycle: AgentLifecycleController }> = []
const dirs: string[] = []
const profile = path.resolve('src/agent/profile')
const subagent = path.resolve('node_modules/@earendil-works/pi-coding-agent/examples/extensions/subagent/index.ts')
const suite = requireHarnessNode() ? describe.skip : describe

async function harness(steps: FauxStep[], options: { context?: string; subagent?: boolean } = {}) {
  const rootDir = makeTestTemp('profile-')
  dirs.push(rootDir)
  const system = applyBrandTokens(await readFile(path.join(profile, 'SYSTEM.md'), 'utf8'))
  const roles = await readProfileRoles(profile)
  const prompt = path.join(rootDir, 'host-prompt.md')
  await writeFile(prompt, composePrompt(system, roles))
  if (options.context) await writeFile(path.join(rootDir, 'AGENTS.md'), options.context)
  const pi = await startPi(steps, {
    rootDir,
    noContextFiles: options.context ? false : true,
    args: ['--system-prompt', prompt, ...(options.subagent ? ['-e', subagent] : [])],
  })
  const lifecycle = new AgentLifecycleController(pi.client, {
    publish(event) { handleCodingEvent(pi.dir, event as { type: string }) },
  })
  active.push({ pi, lifecycle })
  await pi.client.getState() // RPC barrier: extensions must finish loading before post-start edits.
  pi.consume((event) => {
    handleCodingEvent(pi.dir, event as { type: string })
    lifecycle.dispatch(event as { type: string })
  })
  return { pi, lifecycle, system, roles }
}

async function turn(pi: PiHarness, lifecycle: AgentLifecycleController, finalText: string) {
  await pi.client.prompt('Perform the scripted profile scenario.')
  await pi.waitFor('agent_settled')
  expect(pi.events.filter((event) => event.type === 'agent_settled')).toHaveLength(1)
  expect(lifecycle.lifecycle.state).toBe('settled')
  expect(useCodingStore.getState().panels[pi.dir].running).toBe(false)
  expect(useCodingStore.getState().panels[pi.dir].messages.at(-1)).toMatchObject({ text: finalText })
  expect(pi.events.some((event) => event.type === 'message_end' && JSON.stringify(event).includes(finalText))).toBe(true)
}

afterEach(async () => {
  const errors = active.flatMap(({ pi }) => pi.consumerErrors)
  const cleanup = await Promise.allSettled(active.splice(0).map(async ({ pi, lifecycle }) => {
    lifecycle.dispose()
    await pi.stop()
  }))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 5 : 0, retryDelay: 100 })))
  expect(cleanup.filter((result) => result.status === 'rejected')).toStrictEqual([])
  expect(errors).toStrictEqual([])
})

suite('Phase 3b.4 knowledge-work profile through real Pi RPC', { timeout: 30_000 }, () => {
  test('T-I-3b.4.01 replaces the coding prompt with SYSTEM.md and all three role descriptions', async () => {
    const { pi, lifecycle, system, roles } = await harness([{ type: 'message', text: 'profile loaded' }])
    await turn(pi, lifecycle, 'profile loaded')
    const captured = await readFile(path.join(pi.dir, 'faux-system-prompt.txt'), 'utf8')
    expect(captured.startsWith(system)).toBe(true)
    expect(roles.map((role) => role.name).sort()).toStrictEqual(['planner', 'researcher', 'writer'])
    for (const role of roles) {
      expect(captured).toContain(role.name)
      expect(captured).toContain(role.description)
    }
    expect(captured.toLowerCase()).not.toContain('expert coding assistant')
  })

  test('T-I-3b.4.02 preserves AGENTS.md inside Pi project_context with a custom system prompt', async () => {
    const context = 'Project-specific knowledge-work instruction: cite the violet archive.'
    const { pi, lifecycle } = await harness([{ type: 'message', text: 'context loaded' }], { context })
    await turn(pi, lifecycle, 'context loaded')
    expect(pi.spawnOptions.args).not.toContain('--no-context-files')
    const captured = await readFile(path.join(pi.dir, 'faux-system-prompt.txt'), 'utf8')
    const projectContext = captured.match(/<project_context>([\s\S]*?)<\/project_context>/)?.[1]
    expect(projectContext).toContain(context)
  })

  test('T-I-3b.4.03 retains the default write tool and creates a file through real Pi', async () => {
    const { pi, lifecycle } = await harness([{ type: 'tool', name: 'write', args: { path: 'profile-output.txt', content: 'knowledge-work artifact' }, resultIncludes: 'Successfully wrote', then: 'artifact written' }])
    await turn(pi, lifecycle, 'artifact written')
    await expect(readFile(path.join(pi.dir, 'profile-output.txt'), 'utf8')).resolves.toBe('knowledge-work artifact')
    const ended = pi.events.find((event) => event.type === 'tool_execution_end' && event.toolName === 'write')
    expect(ended?.isError).toBe(false)
    expect(JSON.stringify(useCodingStore.getState().panels[pi.dir].messages)).toContain('profile-output.txt')
  })

  test('T-I-3b.4.04 discovers a role added after start and runs a deterministic real subagent child', async () => {
    const childText = 'The newly added archivist completed its task.'
    const { pi, lifecycle } = await harness([{ type: 'tool', name: 'subagent', args: { agent: 'archivist', task: 'Read the archive.' }, resultIncludes: childText, then: 'child result observed' }], { subagent: true })
    // Only the child sees this auto-discovered extension: its parent is already running.
    const childDir = path.join(pi.dir, 'child-fixture')
    await mkdir(childDir)
    const extension = await writeFauxExtension(childDir, [{ type: 'message', text: childText }])
    const extensionsDir = path.join(pi.agentDir, 'extensions')
    await mkdir(extensionsDir, { recursive: true })
    await writeFile(path.join(extensionsDir, 'faux-provider.ts'), `${await readFile(extension, 'utf8')}\nwriteFileSync(${JSON.stringify(path.join(childDir, 'pid.txt'))}, String(process.pid))\n`)
    await mkdir(path.join(pi.agentDir, 'agents'), { recursive: true })
    await writeFile(path.join(pi.agentDir, 'agents', 'archivist.md'), '---\nname: archivist\ndescription: Reads the archive.\ntools: read, grep, find, ls\n---\nYou are the newly added archivist.\n')
    await turn(pi, lifecycle, 'child result observed')
    const ended = pi.events.find((event) => event.type === 'tool_execution_end' && event.toolName === 'subagent')
    expect(ended?.isError).toBe(false)
    expect(JSON.stringify(ended)).toContain(childText)
    const result = ended?.result as { details: { results: Array<{ agent: string; agentSource: string; exitCode: number }> } }
    expect(result.details.results).toHaveLength(1)
    expect(result.details.results[0]).toMatchObject({ agent: 'archivist', agentSource: 'user', exitCode: 0 })
    const childPid = Number(await readFile(path.join(childDir, 'pid.txt'), 'utf8'))
    expect(Number.isInteger(childPid) && childPid > 0).toBe(true)
    expect(() => process.kill(childPid, 0)).toThrow(/ESRCH/)
    await expect(readFile(path.join(childDir, 'faux-system-prompt.txt'), 'utf8')).resolves.toContain('You are the newly added archivist.')
    expect(JSON.stringify(useCodingStore.getState().panels[pi.dir].messages)).toContain(childText)
  })

  test('T-I-3b.4.05 returns Pi unknown-role tool errors without Cate pre-validation and settles', async () => {
    const error = 'Unknown agent: "missing-role". Available agents: none.'
    const { pi, lifecycle } = await harness([{ type: 'tool', name: 'subagent', args: { agent: 'missing-role', task: 'Read the archive.' }, resultIncludes: error, then: 'unknown role error observed' }], { subagent: true })
    await turn(pi, lifecycle, 'unknown role error observed')
    expect(pi.events.find((event) => event.type === 'tool_execution_start' && event.toolName === 'subagent')).toMatchObject({ args: { agent: 'missing-role', task: 'Read the archive.' } })
    const ended = pi.events.find((event) => event.type === 'tool_execution_end' && event.toolName === 'subagent')
    // Stock Pi reports this extension error on the result, not the event envelope.
    const result = ended?.result as { isError: boolean; content: Array<{ type: string; text: string }>; details: { results: Array<{ stderr: string; exitCode: number; agentSource: string }> } }
    expect(result.isError).toBe(true)
    expect(result.content).toStrictEqual([{ type: 'text', text: `Agent failed: ${error}` }])
    expect(result.details.results).toHaveLength(1)
    expect(result.details.results[0]).toMatchObject({ stderr: error, exitCode: 1, agentSource: 'unknown' })
    expect(JSON.stringify(useCodingStore.getState().panels[pi.dir].messages)).toContain('Unknown agent:')
  })
})

// Phase 12 D2: each Cate extension appends its own section when, and only when,
// one of its tools is active. Real Pi composes the prompt; the faux provider
// records what the model would receive.
const CATE_EXTENSIONS = ['cooperate-kanban', 'cooperate-map', 'cooperate-workspace', 'cooperate-team', 'cooperate-agent-wait', 'cooperate-ask-user', 'cooperate-lock', 'cooperate-browser', 'cooperate-terminal']
  .map(name => path.resolve('src/agent/extensions', name, 'index.ts'))
const SECTIONS = ['## Terminals', '## Maps', '## Workspace files', '## Boards', '## Asking the user', '## Browser', '## Team and panels']

async function composed(systemPrompt: string, env: Record<string, string> = {}) {
  const rootDir = makeTestTemp('sections-')
  dirs.push(rootDir)
  const promptPath = path.join(rootDir, 'host-prompt.md')
  await writeFile(promptPath, systemPrompt)
  const pi = await startPi([{ type: 'message', text: 'sections composed' }], {
    rootDir, env, args: ['--system-prompt', promptPath, ...CATE_EXTENSIONS.flatMap(file => ['-e', file])],
  })
  const lifecycle = new AgentLifecycleController(pi.client, { publish(event) { handleCodingEvent(pi.dir, event as { type: string }) } })
  active.push({ pi, lifecycle })
  await pi.client.getState()
  pi.consume((event) => { handleCodingEvent(pi.dir, event as { type: string }); lifecycle.dispatch(event as { type: string }) })
  await turn(pi, lifecycle, 'sections composed')
  const prompt = await readFile(path.join(pi.dir, 'faux-final-system-prompt.txt'), 'utf8')
  const tools = JSON.parse(await readFile(path.join(pi.dir, 'faux-active-tools.json'), 'utf8')) as string[]
  return { prompt, tools }
}
const words = (text: string) => text.split(/\s+/).filter(Boolean).length

suite('Phase 12 extension prompt sections through real Pi RPC', { timeout: 30_000 }, () => {
  test('T-I-12.D2.01 an ordinary chat gets every section; a restricted researcher gets only its own', async () => {
    const system = applyBrandTokens(await readFile(path.join(profile, 'SYSTEM.md'), 'utf8'))
    const chat = await composed(composePrompt(system, await readProfileRoles(profile)))
    expect(chat.prompt.startsWith(system)).toBe(true)
    for (const heading of SECTIONS) expect(chat.prompt, heading).toContain(`\n${heading}\n`)
    expect(chat.prompt).toContain('### Research teams')
    expect(chat.prompt).not.toContain('### Your outcome')

    const { parseSpawnRole, assembleRolePrompt } = await import('./profileMirror')
    const researcher = parseSpawnRole(await readFile(path.join(profile, 'agents', 'researcher.md'), 'utf8'))
    const worker = await composed(assembleRolePrompt(researcher), { COOPERATE_ALLOWED_TOOLS: JSON.stringify(['read', 'grep', 'find', 'ls', 'workspace_*', 'browser_*', 'board_*', 'map_read', 'map_search', 'map_changes', 'lock_*', 'ask_user']) })
    expect(worker.tools).toStrictEqual(expect.arrayContaining(['browser_open', 'board_read', 'todo_board', 'map_read', 'ask_user', 'report_outcome']))
    expect(worker.tools).not.toContain('terminal_read')
    expect(worker.tools).not.toContain('spawn_agent')
    for (const heading of ['## Maps', '## Workspace files', '## Boards', '## Asking the user', '## Browser', '## Team and panels']) expect(worker.prompt, heading).toContain(`\n${heading}\n`)
    expect(worker.prompt).not.toContain('## Terminals')
    expect(worker.prompt).not.toContain('### Research teams')
    expect(worker.prompt).toContain('### Your outcome')
    expect(worker.prompt).toContain('`todo_board` returns the to-do board you share with the agent that spawned you.')
    expect(worker.prompt).not.toContain(system.split('\n')[0])
    console.info(`[phase-12] composed prompt words: chat=${words(chat.prompt)} (SYSTEM.md=${words(system)}) researcher=${words(worker.prompt)}`)
  })
})
