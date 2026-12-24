// Test Plan: optimization-capture §4.7
import fs from 'node:fs'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { run } from './workspaceCli'
import { ENV_NAMES } from '../shared/processEnvNames'
import { makeTestTemp } from '../test/testTempFolder'

let scratch: string
let journal: string

beforeEach(async () => {
  scratch = await realpath(makeTestTemp('dev-journal-'))
  journal = path.join(scratch, 'Synthetic Journal')
  await mkdir(path.join(journal, 'runs'), { recursive: true })
  await writeFile(path.join(journal, 'README.md'), 'Schema version: 1\n')
})
afterEach(() => rm(scratch, { recursive: true, force: true }))

function cli(answers: Record<string, unknown> = {}, connected = true, cwd?: string) {
  const stdout: string[] = []
  const stderr: string[] = []
  const requests: Array<{ method: string; args: unknown }> = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const { method, args } = JSON.parse(String(init?.body))
    requests.push({ method, args })
    return Response.json({ result: answers[method] ?? { allowed: true } })
  })
  const env = connected ? { [ENV_NAMES.API]: 'http://127.0.0.1:1/test', [ENV_NAMES.TOKEN]: 'synthetic' } : {}
  return { run: (...args: string[]) => run(['dev', ...args], { fetch, env, cwd,
    stdout: value => stdout.push(value), stderr: value => stderr.push(value)
  }), stdout, stderr, requests, fetch }
}

test('T-U-24.2.32 passes the journal options, resolves the default after approval, and names the launcher on help', async () => {
  const client = cli({ 'journal.location': { folder: journal, journals: [] } })
  await expect(client.run()).resolves.toBe(0)
  expect(client.stdout.join('')).toContain('journal')
  client.stdout.length = 0
  await expect(client.run('journal', 'summary', '--format', 'jsonl')).resolves.toBe(0)
  expect(client.requests.map(request => request.method)).toStrictEqual(['journal.run', 'journal.location'])
  expect(JSON.parse(client.stdout.join('')).journals).toHaveLength(1)
})

test('T-U-24.2.32 in a joined workspace the default is the server\'s folder the endpoint names, not a known journal of this computer', async () => {
  const laptop = path.join(scratch, 'Laptop Journal')
  await mkdir(path.join(laptop, 'runs'), { recursive: true })
  await writeFile(path.join(laptop, 'README.md'), 'Schema version: 1\n')
  // The server app answers: its folder, with the journals it knows of.
  const client = cli({ 'journal.location': { folder: journal, journals: [{ computer: 'Synthetic Server', folder: journal }, { computer: 'Synthetic Laptop', folder: laptop }] } })
  await expect(client.run('journal', 'summary', '--format', 'jsonl')).resolves.toBe(0)
  expect(client.requests.map(request => request.method)).toStrictEqual(['journal.run', 'journal.location'])
  expect(JSON.parse(client.stdout.join('')).journals.map((entry: { path: string }) => entry.path)).toStrictEqual([journal])
})

test.each(['declined', 'skipped', 'withdrawn'])('T-U-24.2.34 a %s run opens no named folder and asks for no default', async choice => {
  await rm(journal, { recursive: true })
  const client = cli({ 'journal.run': { allowed: false, approval: choice } })
  await expect(client.run('journal', 'summary', journal, '--last', '2d', '--workspace', 'Made-up')).resolves.toBe(2)
  expect(client.requests).toStrictEqual([{ method: 'journal.run', args: {
    command: 'summary', folders: [journal], filters: expect.objectContaining({ last: '2d', workspace: ['Made-up'] }),
    commandLine: ['summary', journal, '--last', '2d', '--workspace', 'Made-up']
  } }])
  expect(client.stdout).toStrictEqual([])
  expect(client.stderr).toStrictEqual(["The user didn't allow reading the optimization journal. Nothing was read."])
})

test('T-U-24.2.32 T-U-24.2.34 named journals skip location, and invalid options and help ask nothing', async () => {
  const client = cli()
  await expect(client.run('journal', 'summary', journal)).resolves.toBe(0)
  expect(client.requests.map(request => request.method)).toStrictEqual(['journal.run'])
  client.fetch.mockClear()
  for (const args of [['help'], ['-h'], ['--help']]) await expect(client.run('journal', ...args)).resolves.toBe(0)
  await expect(client.run('journal', 'show', '--by', 'week')).resolves.toBe(2)
  expect(client.fetch).not.toHaveBeenCalled()
})

test('T-U-24.2.16 T-U-24.2.32 a usage error names help as `cooperate dev journal help`, before anything is asked', async () => {
  const client = cli()
  await expect(client.run('journal', 'around', '5x', journal, '--flags')).resolves.toBe(2)
  expect(client.stderr).toStrictEqual(['journal: Bad count "5x": around <event> [N|Nm]. Run `cooperate dev journal help` for the command line.'])
  expect(client.fetch).not.toHaveBeenCalled()
})

test('T-U-24.2.32 T-U-24.2.34 a disconnected caller reads a named journal and is given the launcher hint without one', async () => {
  const client = cli({}, false)
  await expect(client.run('journal', 'summary', journal)).resolves.toBe(0)
  await expect(client.run('journal', 'summary')).resolves.toBe(2)
  expect(client.stderr.at(-1)).toContain('tools/journal')
  expect(client.fetch).not.toHaveBeenCalled()
})


test('T-U-24.2.34 the CLI waits for the approval reply before opening a journal file', async () => {
  const opened = vi.spyOn(fs, 'readFileSync')
  const client = cli()
  let decide!: (result: Response) => void
  const wait = new Promise<Response>(resolve => { decide = resolve })
  client.fetch.mockReturnValueOnce(wait)
  const reading = client.run('journal', 'summary', journal)
  await vi.waitFor(() => expect(client.fetch).toHaveBeenCalledOnce())
  const hasOpenedJournal = () => opened.mock.calls.some(([file]) => typeof file === 'string' && file.startsWith(journal))
  expect(hasOpenedJournal()).toBe(false)
  decide(Response.json({ result: { allowed: true } }))
  await expect(reading).resolves.toBe(0)
  expect(hasOpenedJournal()).toBe(true)
})


test('T-U-24.2.34 an --out or --since-mark run is asked like any other, naming where it writes as an absolute path', async () => {
  const client = cli({}, true, scratch)
  await expect(client.run('journal', 'show', journal, '--out', 'review', '--since-mark', 'marks/journal.mark')).resolves.toBe(0)
  const out = path.join(scratch, 'review'), mark = path.join(scratch, 'marks', 'journal.mark')
  expect(client.requests).toStrictEqual([{ method: 'journal.run', args: {
    command: 'show', folders: [journal], filters: expect.objectContaining({ out, sinceMark: mark }),
    commandLine: ['show', journal, '--out', out, '--since-mark', mark]
  } }])
  // Allowed: the tool writes exactly where the request said, not under the CLI process's own folder.
  expect(fs.existsSync(path.join(out, 'journal.md'))).toBe(true)
  expect(client.stderr.join('')).not.toContain("didn't allow")
})

test('T-U-24.2.34 a refused --out run writes nothing and prints only the refusal', async () => {
  const client = cli({ 'journal.run': { allowed: false, approval: 'declined' } }, true, scratch)
  await expect(client.run('journal', 'show', journal, '--out', 'review')).resolves.toBe(2)
  expect(client.requests).toHaveLength(1)
  expect(client.stdout).toStrictEqual([])
  expect(client.stderr).toStrictEqual(["The user didn't allow reading the optimization journal. Nothing was read."])
  expect(fs.existsSync(path.join(scratch, 'review'))).toBe(false)
})

// INV-12: `dev journal` is a developer's command. No agent tool, prompt or seeded skill offers it,
// and the cooperate-cli skill does not list it.
function agentSurfaceMentions(files: Array<{ file: string; text: string }>): string[] {
  return files.filter(({ text }) => /\bdev\s+journal\b|harness-journal|devJournal/.test(text)).map(({ file }) => file)
}
function agentSurfaceFiles(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = []
  const walk = (folder: string): void => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(file); continue }
      if (/\.test\.|\.spec\.|fixture/.test(entry.name) || !/\.(ts|tsx|mjs|js|md|json|txt)$/.test(entry.name)) continue
      out.push({ file: path.relative(process.cwd(), file), text: fs.readFileSync(file, 'utf8') })
    }
  }
  walk(path.join(process.cwd(), 'src', 'agent'))
  walk(path.join(process.cwd(), 'resources', 'skills'))
  return out
}

test('T-U-24.2.32 INV-12: dev journal is in no agent tool, prompt or seeded skill, nor in the cooperate-cli skill', () => {
  const files = agentSurfaceFiles()
  expect(files.some(({ file }) => file.startsWith(path.join('src', 'agent', 'main')))).toBe(true)
  expect(files.some(({ file }) => file === path.join('resources', 'skills', 'cooperate-cli', 'SKILL.md'))).toBe(true)
  expect(agentSurfaceMentions(files)).toStrictEqual([])
  // Prove-fail: stand-ins for a tool description, a prompt line and the cooperate-cli skill naming it.
  expect(agentSurfaceMentions([
    { file: 'tool', text: 'Run `cooperate dev journal summary` to read the journal.' },
    { file: 'prompt', text: 'You may call cooperate dev  journal.' },
    { file: 'resources/skills/cooperate-cli/SKILL.md', text: '| dev journal | read journals |' },
    { file: 'harmless', text: 'The optimization journal records what happened.' },
  ])).toStrictEqual(['tool', 'prompt', 'resources/skills/cooperate-cli/SKILL.md'])
})
