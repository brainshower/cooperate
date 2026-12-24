// Test Plan: external-tools §4.8.2
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ToolDraftSave, ToolRecord } from '../../shared/externalTools/types'
import { createToolImporter, importPaths, parseImportFile } from './imports'
import type { externalToolHost } from './toolHost'

const json = (name: string, entry: object) => JSON.stringify({ mcpServers: { [name]: entry } })
let directory: string
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tool-import-')) })
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }) })

test('T-U-21b.4.01 finds the supported home paths and separates credentials from imported records', () => {
  expect(importPaths('/user', 'darwin')['claude-desktop']).toBe('/user/Library/Application Support/Claude/claude_desktop_config.json')
  expect(importPaths('/user', 'linux')).toStrictEqual({
    'claude-desktop': '/user/.config/Claude/claude_desktop_config.json',
    'claude-code': '/user/.claude.json', cursor: '/user/.cursor/mcp.json', codex: '/user/.codex/config.toml',
  })
  expect(importPaths('C:\\User', 'win32', 'D:\\Roaming')).toStrictEqual({
    'claude-desktop': 'D:\\Roaming\\Claude\\claude_desktop_config.json',
    'claude-code': 'C:\\User\\.claude.json',
    cursor: 'C:\\User\\.cursor\\mcp.json',
    codex: 'C:\\User\\.codex\\config.toml',
  })
  expect(parseImportFile(json('Issues', { url: 'https://example.invalid/mcp', headers: { Authorization: 'fixture-header' } }), 'claude-desktop')).toStrictEqual([
    { record: expect.objectContaining({ kind: 'web', headers: { Authorization: { secret: true } } }),
      credentials: { 'header:Authorization': 'fixture-header' } },
  ])
  expect(parseImportFile(json('Runner', { command: 'node', args: ['--api-key=fixture-argument'], env: { KEY: 'fixture-env' } }), 'claude-code')).toStrictEqual([
    { record: expect.objectContaining({ command: 'node', args: ['--api-key='], credentialArgs: [0], env: { KEY: { secret: true } } }),
      credentials: { 'arg:0': 'fixture-argument', 'env:KEY': 'fixture-env' } },
  ])
  expect(parseImportFile(json('Remote', { url: 'https://example.invalid/mcp?api_key=fixture-query', oauthToken: 'discarded' }), 'cursor')).toStrictEqual([
    { record: expect.objectContaining({ url: 'https://example.invalid/mcp', credentialQuery: ['api_key'] }),
      credentials: { 'query:api_key': 'fixture-query' } },
  ])
  expect(parseImportFile('[mcp_servers.docs]\nurl = "https://example.invalid/mcp"\nbearer_token_env_var = "DOCS_TOKEN"', 'codex')).toStrictEqual([
    { record: expect.objectContaining({ signIn: 'key', headers: { Authorization: { secret: true } } }), credentials: {} },
  ])
})

test('T-U-21b.4.02 skips an installed address, skips a repeated command, and imports from readable files', async () => {
  const files = importPaths(directory, 'linux')
  await fs.mkdir(path.dirname(files.cursor), { recursive: true })
  await fs.mkdir(path.dirname(files.codex), { recursive: true })
  const source = json('Runner', { command: 'node', args: ['runner'], env: { TOKEN: 'fixture-imported' } })
  await fs.writeFile(files['claude-code'], source)
  await fs.writeFile(files.cursor, '{')
  await fs.writeFile(files.codex, '[mcp_servers.runner]\ncommand = "node"\nargs = ["runner"]\n[mcp_servers.program]\ncommand = "node"\nargs = ["installed"]\n[mcp_servers.already]\nurl = "https://example.invalid/mcp"')
  const installed: ToolRecord = { id: 'old', name: 'Old', kind: 'web', url: 'https://example.invalid/mcp', enabled: true, signIn: 'none', actions: {} }
  const addDrafts = vi.fn(async (drafts: ToolDraftSave[]) => drafts.map(draft => draft.record))
  const installedProgram: ToolRecord = {
    id: 'existing-program', name: 'Installed Program', kind: 'program', command: 'node', args: ['installed'],
    enabled: true, signIn: 'none', actions: {},
  }
  const host = { list: () => [installed, installedProgram], addDrafts, inspectHealth: async () => ({ status: 'not-working' }) } as unknown as typeof externalToolHost
  const importer = createToolImporter(host, files)
  const scan = await importer.scan()
  expect(scan.groups).toContainEqual({ source: 'cursor', errorFile: 'mcp.json', tools: [] })
  expect(scan.groups.find(group => group.source === 'codex')?.tools.map(tool => tool.status)).toStrictEqual([
    'no-sign-in', 'duplicate', 'duplicate',
  ])
  expect(JSON.stringify(scan)).not.toContain('fixture-imported')
  await expect(importer.import(scan.id, ['codex:2'])).rejects.toThrow()
  await expect(importer.import(scan.id, ['claude-code:0', 'codex:0'])).resolves.toStrictEqual([
    { id: 'runner', name: 'Runner', health: { status: 'not-working' } },
  ])
  expect(addDrafts).toHaveBeenCalledWith([{
    record: expect.objectContaining({ id: 'runner' }), credentials: { 'env:TOKEN': 'fixture-imported' },
  }])
  await expect(fs.readFile(files['claude-code'], 'utf8')).resolves.toBe(source)
})
