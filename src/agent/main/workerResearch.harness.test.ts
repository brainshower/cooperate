import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import { startPi, requireHarnessNode, type PiHarness } from '../../test/piHarness/harness'
import { parseSpawnRole, assembleRolePrompt } from './profileMirror'
import { makeTestTemp } from '../../test/testTempFolder'

const sessions: PiHarness[] = []
let root = ''
let server: http.Server | undefined
afterEach(async () => {
  await Promise.all(sessions.splice(0).map(session => session.stop()))
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()))
  if (root) await fs.rm(root, { recursive: true, force: true })
})

it.skipIf(Boolean(requireHarnessNode()))('a real native worker completes research with inherited questions, dynamic MCP, browsing, commands and artifacts', async () => {
  root = makeTestTemp('worker-research-')
  const fixtureExtension = path.join(root, 'research-fixture.ts')
  // Register after cooperate-team's startup handler to exercise late MCP-style registration.
  await fs.writeFile(fixtureExtension, `export default function(pi) {
    pi.on('session_start', () => pi.registerTool({ name: 'mcp_fixture_search', label: 'Search fixture', description: 'Search deterministic research sources', parameters: { type: 'object', properties: {} },
      async execute() { return { content: [{ type: 'text', text: 'Research source: https://research.example/article' }], details: {} } }
    }))
  }`)
  const calls: string[] = []
  server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk
    const { method } = JSON.parse(body); calls.push(method)
    const result = method === 'cate.browser.open' ? { panelId: 'research-browser', url: 'https://research.example/article' }
      : method === 'cate.panel.list' ? [{ panelId: 'research-terminal', type: 'terminal', title: 'Research' }]
      : method === 'cate.agent.return' ? 'Outcome recorded; finish your message and stop.'
      : { text: 'Verified fixture article about enterprise AI.' }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ result }))
  })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const extensions = ['cooperate-team', 'cooperate-ask-user', 'cooperate-browser', 'cooperate-terminal'].map(name => path.resolve('src/agent/extensions', name, 'index.ts'))
  const args = [...extensions, fixtureExtension].flatMap(file => ['-e', file])
  const env = { COOPERATE_API: `http://127.0.0.1:${port}`, COOPERATE_TOKEN: 'fixture-token' }
  const parent = await startPi([{ type: 'message', text: 'Delegate research' }], { args, env }); sessions.push(parent)
  await parent.client.prompt('Prepare to delegate'); await parent.waitFor('agent_settled')
  const inventory = parent.events.filter(event => event.type === 'extension_ui_request' && event.method === 'notify' && String(event.message).startsWith('cate-active-tools:')).at(-1)!
  const inherited: string[] = JSON.parse(String(inventory.message).slice('cate-active-tools:'.length)).tools
  expect(inherited).toStrictEqual(expect.arrayContaining(['ask_user', 'mcp_fixture_search', 'browser_open', 'terminal_list', 'bash', 'write']))

  const workerDir = path.join(root, 'worker'); await fs.mkdir(workerDir)
  await fs.writeFile(path.join(workerDir, 'fetch-transcript.cjs'), "require('fs').mkdirSync('channel-cache', { recursive: true }); require('fs').writeFileSync('channel-cache/video.md', 'Verified transcript fixture'); console.log('Transcript fetched')")
  const role = parseSpawnRole(await fs.readFile(path.resolve('src/agent/profile/agents/researcher.md'), 'utf8'))
  expect(role.spawnTools).toBeUndefined()
  const promptPath = path.join(root, 'worker-prompt.md'); await fs.writeFile(promptPath, assembleRolePrompt(role))
  const worker = await startPi([
    { type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Which research focus?' }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'mcp_fixture_search', args: {}, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'browser_open', args: { url: 'https://research.example/article' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'ask_user', args: { reason: 'acquire', panelId: 'research-browser', questions: [{ question: 'Log in to this source.' }] }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'browser_read', args: { panelId: 'research-browser' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'terminal_list', args: {}, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'bash', args: { command: 'node fetch-transcript.cjs' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'write', args: { path: 'research-log.md', content: '# Research\nSource: https://research.example/article\nTranscript: channel-cache/video.md\n' }, resultIncludes: '', then: '', continue: true },
    { type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Researched sources and saved artifacts.' }, resultIncludes: 'Outcome recorded', then: 'Research complete' },
  ], { rootDir: workerDir, args: [...args, '--system-prompt', promptPath], env: { ...env, COOPERATE_ALLOWED_TOOLS: JSON.stringify(inherited) } }); sessions.push(worker)
  const questions: string[] = []
  worker.consume(event => {
    if (event.type === 'extension_ui_request' && event.method === 'input') {
      const question = JSON.parse(String(event.title).slice('cate-ask-user:'.length)); questions.push(question.reason ?? 'setup')
      worker.client.writeRaw({ type: 'extension_ui_response', id: event.id, value: JSON.stringify({ resolution: 'accept', text: question.reason === 'acquire' ? 'Access ready' : 'Enterprise AI' }) })
    }
  })
  await worker.client.prompt('Research and save the source evidence'); await worker.waitFor('agent_settled')
  expect(questions).toStrictEqual(['setup', 'acquire'])
  expect(worker.events.filter(event => event.type === 'tool_execution_end' && event.isError)).toStrictEqual([])
  expect(JSON.stringify(worker.events)).toContain('Research complete')
  expect(calls).toStrictEqual(expect.arrayContaining(['cate.browser.open', 'cate.panel.list', 'cate.agent.return']))
  expect(await fs.readFile(path.join(workerDir, 'channel-cache/video.md'), 'utf8')).toBe('Verified transcript fixture')
  expect(await fs.readFile(path.join(workerDir, 'research-log.md'), 'utf8')).toContain('https://research.example/article')
}, 30_000)
