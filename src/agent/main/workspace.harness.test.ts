import { copyFile, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { rgPath } from '@vscode/ripgrep'
import { startPi, requireHarnessNode, type PiHarness } from '../../test/piHarness/harness'
import { workspaceOutline, workspaceRead, workspaceSearch, type WorkspaceSearchConfig } from '../../runtime/workspaceSearch'
import { assembleRolePrompt, parseSpawnRole } from './profileMirror'
import { makeTestTemp } from '../../test/testTempFolder'

// Phase 12.1: a researcher worker, restricted by its role's spawnTools, finds a
// PDF with workspace_search and reads one of its sections with workspace_read.
// Real Pi runs the cooperate-workspace and cooperate-team extensions; the tools call a
// COOPERATE_API endpoint backed by the real workspace search runtime.
const suite = requireHarnessNode() ? describe.skip : describe
const profile = path.resolve('src/agent/profile')
const fixturePdf = path.resolve('src/runtime/extract/fixtures/workspace-two-pages.pdf')
const extensions = ['cooperate-team', 'cooperate-workspace'].map(name => path.resolve('src/agent/extensions', name, 'index.ts'))
const TOKEN = 'harness-token'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

async function host(root: string) {
  const config: WorkspaceSearchConfig = { rgPath, exclusions: [], validate: async file => {
    const safe = await realpath(file)
    if (safe !== root && !safe.startsWith(root + path.sep)) throw new Error('Path outside workspace')
    return safe
  } }
  const calls: Array<{ method: string; args: Record<string, unknown> }> = []
  const server: Server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', async () => {
      let result: unknown
      if (request.headers.authorization !== `Bearer ${TOKEN}`) result = { error: 'unauthorized' }
      else {
        const { method, args } = JSON.parse(body) as { method: string; args: Record<string, unknown> }
        calls.push({ method, args })
        try {
          if (method === 'cate.workspace.search') result = await workspaceSearch(root, args as never, config)
          else if (method === 'cate.workspace.read') result = await workspaceRead(root, String(args.path), args.section as string | undefined, config)
          else if (method === 'cate.workspace.outline') result = await workspaceOutline(root, String(args.path), config)
          else if (method === 'cate.workspace.chatSearch') result = { enabled: false }
          else result = { ok: false, code: 'unknown-method', message: method }
        } catch (error) { result = { error: error instanceof Error ? error.message : String(error), method } }
      }
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ result }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise(resolve => server.close(resolve)))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/invoke`, calls }
}

suite('Phase 12.1 workspace tools through real Pi RPC', { timeout: 60_000 }, () => {
  test('T-I-12.1.W1.01 a researcher worker searches the workspace for a PDF and reads one of its sections', async () => {
    const rootDir = await realpath(makeTestTemp('workspace-tools-'))
    cleanup.push(() => rm(rootDir, { recursive: true, force: true }))
    const workspace = path.join(rootDir, 'workspace')
    await mkdir(path.join(workspace, 'docs'), { recursive: true })
    await copyFile(fixturePdf, path.join(workspace, 'docs', 'report.pdf'))
    await writeFile(path.join(workspace, 'notes.txt'), 'unrelated notes\n')
    const { url, calls } = await host(workspace)

    const researcher = parseSpawnRole(await readFile(path.join(profile, 'agents', 'researcher.md'), 'utf8'))
    expect(researcher.spawnTools).toBeUndefined()
    const promptPath = path.join(rootDir, 'role-prompt.md')
    await writeFile(promptPath, assembleRolePrompt(researcher))

    const pi: PiHarness = await startPi([
      { type: 'tool', name: 'workspace_search', args: { query: 'negotiation', includes: ['*.pdf'] }, resultIncludes: 'report.pdf', then: 'search-done', continue: true },
      { type: 'tool', name: 'workspace_read', args: { path: 'docs/report.pdf', section: 'p2' }, resultIncludes: 'second page negotiation', then: 'section read' },
    ], { rootDir, args: ['--system-prompt', promptPath, ...extensions.flatMap(file => ['-e', file])], env: { COOPERATE_API: url, COOPERATE_TOKEN: TOKEN, COOPERATE_ALLOWED_TOOLS: JSON.stringify(['read', 'workspace_search', 'workspace_read', 'workspace_outline']) } })
    cleanup.push(() => pi.stop())
    await pi.client.getState()
    await pi.client.prompt('Find the PDF that mentions negotiation and read that page.')
    await pi.waitFor('agent_settled')

    const tools = JSON.parse(await readFile(path.join(pi.dir, 'faux-active-tools.json'), 'utf8')) as string[]
    expect(tools).toStrictEqual(expect.arrayContaining(['workspace_search', 'workspace_read', 'workspace_outline']))
    expect(tools).not.toContain('bash')
    await expect(readFile(path.join(pi.dir, 'faux-final-system-prompt.txt'), 'utf8')).resolves.toContain('\n## Workspace files\n')

    const ended = (name: string) => pi.events.find(event => event.type === 'tool_execution_end' && event.toolName === name) as { isError: boolean; result: { details: any } } | undefined
    const search = ended('workspace_search')
    expect(search?.isError).toBe(false)
    expect(search!.result.details.hits).toStrictEqual(expect.arrayContaining([expect.objectContaining({ path: path.join(workspace, 'docs', 'report.pdf'), section: 'p2', sectionLabel: 'p. 2' })]))
    expect(search!.result.details.hits.every((hit: { path: string }) => hit.path.endsWith('.pdf'))).toBe(true)
    const read = ended('workspace_read')
    expect(read?.isError).toBe(false)
    expect(read!.result.details).toMatchObject({ sourcePath: path.join(workspace, 'docs', 'report.pdf'), format: 'pdf', sections: [expect.objectContaining({ section: 'p2', label: 'p. 2' })] })
    expect(read!.result.details.text).toContain('second page negotiation')
    expect(read!.result.details.text).not.toContain('first page')
    expect(calls).toStrictEqual([
      // Before the turn, Pi asks whether past chats are searched here (its guide says so when they are).
      { method: 'cate.workspace.chatSearch', args: {} },
      { method: 'cate.workspace.search', args: { query: 'negotiation', includes: ['*.pdf'] } },
      { method: 'cate.workspace.read', args: { path: 'docs/report.pdf', section: 'p2' } },
    ])
    // The faux model saw the read result and said so.
    expect(pi.events.some(event => event.type === 'message_end' && JSON.stringify(event).includes('section read'))).toBe(true)
  })
})
