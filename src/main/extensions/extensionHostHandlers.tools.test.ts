// Test Plan: external-tools §3.1, external-tools §4.4.2, external-tools §4.4.8, external-tools §4.5.2, external-tools §4.5.3, external-tools §4.6.2, external-tools §4.6.3
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createAgentTools, dispatchExternalTools } from '../externalTools/agentTools'
import { createToolHost } from '../externalTools/toolHost'
import { createToolStore } from '../externalTools/toolStore'
import { createToolSecrets } from '../externalTools/toolSecrets'
import { createToolEventJournal } from '../externalTools/toolEvents'
import { createToolAllowances } from '../externalTools/allowances'
import { createInterruptStore } from '../interrupts/interruptStore'
import { startFakeHttpMcp } from '../externalTools/testServers/http'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getName: () => 'test' },
  safeStorage: { isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value.split('').reverse().join('')),
    decryptString: (value: Buffer) => value.toString().split('').reverse().join('') },
}))
const workspace = vi.hoisted(() => ({ rootPath: '' }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => workspace }))
vi.mock('../workspaceConfigStore', () => ({ getWorkspaceConfig: () => ({ externalTools: { off: [] } }) }))
vi.mock('../shellEnv', () => ({ getShellEnv: () => ({}) }))

const actor = { id: 'trusted-actor', displayName: 'Fixture agent', kind: 'agent', color: '#ccc' } as const
const caller = { actor, workspaceId: 'workspace', panelId: 'panel' }
const toolId = 'sample'
const action = 'read_sample'
let folder: string, host: ReturnType<typeof createToolHost>, turns: ReturnType<typeof createToolAllowances>
let web: Awaited<ReturnType<typeof startFakeHttpMcp>>, store: ReturnType<typeof createInterruptStore>
let tools: ReturnType<typeof createAgentTools>, offList: string[]
let discovered: { name: string; description?: string; inputSchema: { type: 'object' }; annotations: { readOnlyHint: true } }

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'cooperate-agent-tools-'))
  workspace.rootPath = path.join(folder, 'workspace')
  host = createToolHost(createToolStore(folder), createToolSecrets(folder))
  store = createInterruptStore({ userData: folder })
  turns = createToolAllowances()
  turns.begin(actor.id)
  offList = []
  tools = createAgentTools(host, () => store, turns, workspace => workspace === caller.workspaceId ? offList : [])
  discovered = { name: action, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }
  web = await startFakeHttpMcp({ tools: [discovered] })
  const tool = await host.save({ id: toolId, name: 'Sample', kind: 'web', url: web.url, enabled: true, signIn: 'none', actions: {} })
  await host.test(tool, undefined, true)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await host.dispose()
  store.dispose()
  await web.close()
  await rm(folder, { recursive: true, force: true })
})

test('T-I-21a.4.04 calls an On action and refuses each Off switch without calling the transport', async () => {
  const spy = vi.spyOn(host, 'call')
  await expect(tools.call(caller, toolId, action, { value: 1 })).resolves.toMatchObject({
    result: { content: [{ text: '{"value":1}' }] }, details: { externalTool: { service: 'Sample', outcome: 'ok' } },
  })
  await host.setAction(toolId, action, 'off')
  await expect(tools.call(caller, toolId, action, {})).resolves.toMatchObject({ error: expect.stringMatching(/^REFUSED_OFF:/) })
  await host.setAction(toolId, action, 'on')
  offList = [toolId]
  expect(tools.list(caller.workspaceId)).toStrictEqual([])
  await expect(tools.call(caller, toolId, action, {})).resolves.toMatchObject({ error: expect.stringMatching(/^REFUSED_OFF:/) })
  offList = []
  await host.setEnabled(toolId, false)
  await expect(tools.call(caller, toolId, action, {})).resolves.toMatchObject({ error: expect.stringMatching(/^REFUSED_OFF:/) })
  expect(spy).toHaveBeenCalledTimes(1)
})

test('T-I-21a.4.05 the agent path checks the action again after approval and before transport', async () => {
  await host.setAction(toolId, action, 'ask')
  const spy = vi.spyOn(host, 'call')
  const pending = dispatchExternalTools(tools, caller, 'cate.tools.call', { tool: toolId, action, args: {} })
  await vi.waitFor(() => expect(store.listPending()).toHaveLength(1))
  await host.setAction(toolId, action, 'off')
  store.resolve(store.listPending()[0].id, 'accept', { answer: { toolApproval: { choice: 'allow-once' } } })
  await expect(pending).resolves.toMatchObject({ error: expect.stringMatching(/^REFUSED_OFF:/) })
  expect(dispatchExternalTools(tools, caller, 'cate.tools.callMany', { tool: toolId, action, args: {} }))
    .toMatchObject({ error: expect.stringMatching(/^INVALID_ARGS:/) })
  expect(spy).not.toHaveBeenCalled()
})

test('T-I-21a.4.06 takes the caller from scope even when the wire request supplies another actor, workspace or turn', async () => {
  await host.setAction(toolId, action, 'ask')
  const pending = dispatchExternalTools(tools, caller, 'cate.tools.call', {
    tool: toolId, action, args: {}, actorId: 'someone-else', workspaceId: 'different', turnId: 'forged',
  })
  await vi.waitFor(() => expect(store.listPending()).toHaveLength(1))
  const [approval] = store.listPending()
  expect(approval).toMatchObject({ actor, workspaceId: 'workspace', askerPanelId: 'panel' })
  store.resolve(approval.id, 'decline')
  await expect(pending).resolves.toMatchObject({ error: expect.stringMatching(/^DECLINED:/) })
})

test('T-I-21a.1.10 keeps credentials out of list, describe and pending approvals', async () => {
  const secret = 'never-publish-this-fixture-key'
  await host.setSecret(toolId, 'unused', secret)
  discovered.description = secret
  await host.test(host.get(toolId)!, undefined, true)
  await host.setAction(toolId, action, 'ask')
  expect(JSON.stringify(dispatchExternalTools(tools, caller, 'cate.tools.list', {}))).not.toContain(secret)
  const describe = dispatchExternalTools(tools, caller, 'cate.tools.describe', { tool: toolId })
  expect(describe).toMatchObject({ actions: [{ description: '[redacted]' }] })
  expect(JSON.stringify(describe)).not.toContain(secret)
  const refused = await tools.call(caller, toolId, action, { echo: secret })
  expect(refused).toMatchObject({ error: expect.stringMatching(/^CREDENTIAL_IN_ARGS:/) })
  expect(JSON.stringify(refused)).not.toContain(secret)
  expect(store.listPending()).toStrictEqual([])
})

test('T-I-21a.4.17 sends exactly the accepted edits and identifies the changed fields', async () => {
  await host.setAction(toolId, action, 'ask')
  const pending = tools.call(caller, toolId, action, { recipient: ['one@example.invalid', 'two@example.invalid'], description: 'Original details', attachment: 'example.pdf' })
  await vi.waitFor(() => expect(store.listPending()).toHaveLength(1))
  const [approval] = store.listPending()
  expect(approval.payload).toMatchObject({ toolApproval: { items: [{ summary: 'To one@example.invalid, two@example.invalid · Original details · 1 attachment' }] } })
  store.resolve(approval.id, 'accept', {
    answer: { toolApproval: { choice: 'allow-once', args: { description: 'Edited' } } },
  })
  await expect(pending).resolves.toMatchObject({
    result: { content: [{ text: '{"description":"Edited"}' }] },
    details: { externalTool: { approved: true, edited: ['recipient', 'description', 'attachment'] } },
  })
})

test('T-I-21b.1.01 terminal batches preserve input order and apply workspace and action switches', async () => {
  const terminal = { ...caller, callerKind: 'terminal' as const }
  const run = () => dispatchExternalTools(tools, terminal, 'cate.tools.callMany', { tool: toolId, action, items: [{ n: 1 }, { n: 2 }] })
  await expect(run()).resolves.toMatchObject({ results: [
    { result: { content: [{ text: '{"n":1}' }] }, details: { externalTool: { via: 'script' } } },
    { result: { content: [{ text: '{"n":2}' }] } },
  ] })
  offList = [toolId]
  expect(dispatchExternalTools(tools, terminal, 'cate.tools.list', {})).toStrictEqual({ tools: [] })
  await expect(run()).resolves.toMatchObject({ results: [
    { error: expect.stringMatching(/^REFUSED_OFF:/) }, { error: expect.stringMatching(/^REFUSED_OFF:/) },
  ] })
  offList = []
  await host.setAction(toolId, action, 'off')
  await expect(run()).resolves.toMatchObject({ results: [
    { error: expect.stringMatching(/^REFUSED_OFF:/) }, { error: expect.stringMatching(/^REFUSED_OFF:/) },
  ] })
  expect(web.calls).toHaveLength(2)
})


test('T-I-21b.1.02 making terminal tool calls leaves pre-existing agent configuration alone', async () => {
  const agentConfigs = ['.claude/settings.json', '.codex/config.toml', '.cursor/mcp.json']
  const contents = ['{"existing":true}', 'approved = true', '{"mcpServers":{}}']
  const home = path.join(folder, 'home')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  const protectedFolders = [workspace.rootPath, home]
  for (const root of protectedFolders) {
    for (const [index, relative] of agentConfigs.entries()) {
      const location = path.join(root, relative)
      await mkdir(path.dirname(location), { recursive: true })
      await writeFile(location, contents[index])
    }
  }
  const snapshot = async () => Promise.all(protectedFolders.map(async root => ({
    paths: (await readdir(root, { recursive: true })).sort(),
    files: await Promise.all(agentConfigs.map(relative => readFile(path.join(root, relative), 'utf8'))),
  })))
  const initial = await snapshot()
  const terminal = { ...caller, callerKind: 'terminal' as const }
  await expect(dispatchExternalTools(tools, terminal, 'cate.tools.call', {
    tool: toolId, action, args: { fixture: true },
  })).resolves.toMatchObject({ result: { content: [{ text: '{"fixture":true}' }] } })

  await expect(snapshot()).resolves.toStrictEqual(initial)
})

test('T-U-21b.2.09 records every call phase with its source and keeps only recent finished calls', async () => {
  const journal = createToolEventJournal()
  const record = vi.fn(journal.record)
  const api = createAgentTools(host, () => store, turns, () => [], record)
  const began = Date.now()
  await expect(api.call({ ...caller, callerKind: 'terminal' }, toolId, action, { fixture: 'private args' }))
    .resolves.toHaveProperty('result')
  await host.setAction(toolId, action, 'ask')
  const pending = dispatchExternalTools(api, caller, 'cate.tools.call', { tool: toolId, action, args: {}, script: true })
  await vi.waitFor(() => expect(store.listPending()).toHaveLength(1))
  store.resolve(store.listPending()[0].id, 'accept', { answer: { toolApproval: { choice: 'allow-once' } } })
  await expect(pending).resolves.toHaveProperty('result')

  await host.setAction(toolId, action, 'on')
  const failingService = await startFakeHttpMcp({
    async onCall(server, _params, requestId) {
      await server.elicitInput({ message: 'Choose the project.', requestedSchema: { type: 'object', properties: {} } },
        { relatedRequestId: requestId })
      return { isError: true, content: [] }
    },
  })
  try {
    const failing = await host.save({ ...host.get(toolId)!, url: failingService.url })
    await host.test(failing, undefined, true)
    const failed = api.call(caller, toolId, action, {})
    await vi.waitFor(() => expect(store.listPending()).toHaveLength(1))
    store.resolve(store.listPending()[0].id, 'accept', { answer: { choices: [], notes: [] } })
    await expect(failed).resolves.toHaveProperty('details.externalTool.outcome', 'failed')
  } finally { await failingService.close() }

  const events = record.mock.calls.map(([event]) => event)
  expect(events.map(({ phase, via, callerKind }) => [phase, via, callerKind])).toStrictEqual([
    ['start', 'script', 'terminal'], ['end', 'script', 'terminal'],
    ['waiting-approval', 'script', 'agent'], ['start', 'script', 'agent'], ['end', 'script', 'agent'],
    ['start', 'tool', 'agent'], ['waiting-question', 'tool', 'agent'], ['start', 'tool', 'agent'], ['failed', 'tool', 'agent'],
  ])
  for (const event of events) {
    expect(event).toMatchObject({ actorId: actor.id, panelId: caller.panelId, workspaceId: caller.workspaceId, toolId })
    expect(event.at).toBeGreaterThanOrEqual(began)
    expect(event).not.toHaveProperty('args')
  }

  const pendingEvent = { ...events[2], id: 'still-waiting' }
  journal.record(pendingEvent)
  for (let index = 0; index < 257; ++index) {
    journal.record({ ...events[1], id: 'finished-' + index, at: began + index })
  }
  const recent = journal.events(caller.workspaceId)
  expect(recent).toHaveLength(257)
  expect(recent).toContainEqual(pendingEvent)
  expect(recent.some(event => event.id === 'finished-0')).toBe(false)
  expect(recent.at(-1)?.id).toBe('finished-256')
})

test('T-I-21b.1.03 a terminal approval ignores the command’s supplied chat call ID', async () => {
  await host.setAction(toolId, action, 'ask')
  const pending = dispatchExternalTools(tools, { ...caller, callerKind: 'terminal' }, 'cate.tools.call', {
    tool: toolId, action, args: {}, callId: 'forged-chat-call',
  })
  await vi.waitFor(() => expect(store.listPending()).toHaveLength(1))
  const [review] = store.listPending()
  expect(review).toMatchObject({ askerPanelId: caller.panelId, payload: { toolApproval: { callerKind: 'terminal' } } })
  expect(review.payload).not.toHaveProperty('toolApproval.callId', 'forged-chat-call')
  store.resolve(review.id, 'decline')
  await expect(pending).resolves.toHaveProperty('details.externalTool.outcome', 'declined')
})

test('T-U-21b.2.06 supplies send and delete verb kinds from action names and destructive hints', async () => {
  const record = vi.fn()
  const journaled = createAgentTools(host, () => store, turns, () => [], record)

  // Without server hints, the action's name supplies the verb kind.
  for (const [name, verbKind] of [['send_notice', 'send'], ['delete_notice', 'delete']] as const) {
    Object.assign(discovered, { name, annotations: undefined })
    await host.test(host.get(toolId)!, undefined, true)
    await host.setAction(toolId, name, 'on')
    await expect(journaled.call(caller, toolId, name, {})).resolves.toHaveProperty('result')
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ action: name, phase: 'start', verbKind, via: 'tool' }))
  }

  Object.assign(discovered, { name: action, annotations: { destructiveHint: true } })
  await host.test(host.get(toolId)!, undefined, true)
  await host.setAction(toolId, action, 'on')
  await expect(journaled.call(caller, toolId, action, {})).resolves.toHaveProperty('result')
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ action, phase: 'start', verbKind: 'delete', via: 'tool' }))
})
