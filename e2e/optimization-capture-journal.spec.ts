// Optimization capture journal — tool provenance, extension failures and crash recovery — Phase 24a and 24b (REQ-042, REQ-043, REQ-048, REQ-049, REQ-051, REQ-060, REQ-063, REQ-009, REQ-016, REQ-017, REQ-019, REQ-022, REQ-025, REQ-027, REQ-030, REQ-032), Phase 25 (REQ-017)
// Test Plan: optimization-capture §4.10.0
// Disposable journals and hidden apps. Crash tests act only on contents and processes owned by their fixture.
import { E2E_TIMEOUT_90000_MS, E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { access, mkdir, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test as base, type Page } from '@playwright/test'
import type { RenderProcessGoneDetails } from 'electron'
import { expandWorkspaceTree } from './fixtures/board'
import { answerNativeMenus, pickNextMenuItem } from './fixtures/nativeMenu'
import { closeApp, launchApp, seedTerminal } from './fixtures/electron-app'
import { cateJson, extensionPanels, frame, installFixture, launchExtensionFixture, newPanel, openRemoteWorkspace, panelLoaded, type ExtensionFixture } from './fixtures/extensions'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import type { JournalEvent } from '../src/main/journal/envelope'

const test = base.extend<{ capture: { app: ExtensionFixture; journal: string } }>({
  async capture({}, provide) {
    const app = await launchExtensionFixture({ env: { CATE_E2E_COMPUTER_NAME: 'Synthetic computer' } })
    try {
      const journal = path.join(app.home, 'Synthetic journal')
      await mkdir(journal)
      await app.page.evaluate(async folder => {
        const settings = await window.electronAPI.settingsGet('optimizationCapture')
        await window.electronAPI.settingsSet('optimizationCapture', { ...settings, enabled: true, folder })
      }, journal)
      await expect.poll(() => app.page.evaluate(async () => (await window.electronAPI.captureGet())?.status)).toBe('recording')
      await provide({ app, journal })
    } finally { await app.close() }
  },
})

async function runPaths(journal: string): Promise<string[]> {
  const root = path.join(journal, 'runs')
  const dates = await readdir(root)
  return (await Promise.all(dates.map(async date => {
    const folder = path.join(root, date)
    return (await readdir(folder)).filter(name => name.endsWith('.jsonl')).map(name => path.join(folder, name))
  }))).flat()
}

function runEvents(contents: string): JournalEvent[] {
  return contents.split('\n').slice(0, -1).map(line => JSON.parse(line) as JournalEvent)
}

async function events(journal: string): Promise<JournalEvent[]> {
  return (await Promise.all((await runPaths(journal)).map(async file => runEvents(await readFile(file, 'utf8'))))).flat()
}

const extensionView = (page: Page, panel: string) => frame(page, panel).locator('webview')

test('T-E-24.1.05 agent shell outcomes and CLI records share the tool call ID', async ({ capture }) => {
  test.setTimeout(90_000)
  const { app, journal } = capture

  await test.step('Run a scripted agent turn with a marked Bash call and a missing-file error', async () => {
    await installFauxResponder(app, `context => {
      const results = context.messages.filter(message => message.role === 'toolResult')
      if (results.length === 0) return fauxAssistantMessage([fauxToolCall('bash', { command: 'cooperate panel list; exit 7' }, { id: 'synthetic-shell' })])
      if (results.length === 1) return fauxAssistantMessage([fauxToolCall('read', { path: 'missing-synthetic-file.md' }, { id: 'synthetic-read' })])
      return fauxAssistantMessage('Synthetic capture turn complete.')
    }`)
    const chat = await startPiPanel(app, { x: 240, y: 180 }, 'Run the synthetic journal commands')
    await expect(chat.surface.getByText('Synthetic capture turn complete.', { exact: true })).toBeVisible({ timeout: 30_000 })
  })

  await test.step('Verify the durable records and their linkage', async () => {
    await expect.poll(async () => (await events(journal)).map(event => event.kind)).toContain('agent.tool.error')
    const written = await events(journal)
    expect(written).toContainEqual(expect.objectContaining({
      kind: 'agent.tool.call', ref: expect.objectContaining({ toolCall: 'synthetic-shell' }),
      data: expect.objectContaining({ tool: 'bash', code: 'exit-7', shell: expect.objectContaining({ exitCode: 7, outcome: 'failure' }) }),
    }))
    expect(written).toContainEqual(expect.objectContaining({
      kind: 'cli.call', ref: expect.objectContaining({ toolCall: 'synthetic-shell' }),
    }))
    expect(written).toContainEqual(expect.objectContaining({
      kind: 'agent.tool.error', ref: expect.objectContaining({ toolCall: 'synthetic-read' }),
      data: expect.objectContaining({ tool: 'read', code: 'tool-error' }),
    }))
    expect(written.find(event => event.kind === 'agent.session.start')?.data?.guidanceHash).toMatch(/^[a-f0-9]{64}$/)
  })
})

test('T-E-24.1.06 a broken extension records a first-load failure for its panel', async ({ capture }) => {
  test.setTimeout(120_000)
  const { app, journal } = capture
  await installFixture(app, 'broken-fixture')
  const previous = await extensionPanels(app.page)
  await cateJson(app, app.terminal, 'data', 'new', 'broken-fixture', 'Synthetic broken extension')
  const panel = await newPanel(app.page, previous)
  await expect(frame(app.page, panel).locator('[data-extension-state="broken"]')).toBeVisible({ timeout: 40_000 })
  await expect.poll(() => events(journal)).toContainEqual(expect.objectContaining({
    kind: 'panel.load.fail', panel, tags: expect.arrayContaining(['first-load']),
    data: expect.objectContaining({ type: 'extension', firstLoad: true }),
  }))
})

test('T-E-24.1.07 an extension renderer crash is written with its workspace and panel', async ({ capture }) => {
  test.setTimeout(90_000)
  const { app, journal } = capture
  await installFixture(app, 'notes-fixture')
  const previous = await extensionPanels(app.page)
  await cateJson(app, app.terminal, 'data', 'new', 'notes-fixture', 'Synthetic crash extension')
  const panel = await newPanel(app.page, previous)
  const view = extensionView(app.page, panel)
  const ws = await app.page.evaluate(root => window.__cateE2E!.workspaceList().find(item => item.rootPath === root)!.id, app.workspace)
  await panelLoaded(app.app, app.page, panel)
  await expect.poll(() => events(journal)).toContainEqual(expect.objectContaining({ kind: 'panel.load.ok', panel, ws }))

  const crash = await test.step('Crash the loaded extension renderer and observe its exit', async () => {
    const guestId = await view.evaluate(guest => (guest as HTMLElement & { getWebContentsId: () => number }).getWebContentsId())
    return app.app.evaluate(({ webContents }, id) => new Promise<RenderProcessGoneDetails>(resolve => {
      const contents = webContents.fromId(id)!
      contents.once('render-process-gone', (_event, details) => resolve(details))
      contents.forcefullyCrashRenderer()
    }), guestId)
  })

  await test.step('The journal promptly records the exit and identifies the extension panel', async () => {
    expect(crash.reason).not.toBe('clean-exit')
    await expect.poll(() => events(journal), { timeout: 1500 }).toContainEqual(expect.objectContaining({
      kind: 'app.crash', panel, ws,
      data: expect.objectContaining({ process: 'renderer', reason: crash.reason, exitCode: crash.exitCode }),
    }))
  })
})

test('T-E-24.1.08 a killed app run is reported on next launch without rewriting it', async ({ capture }) => {
  test.setTimeout(90_000)
  const { app, journal } = capture
  const [abandoned] = await runPaths(journal)

  await test.step('Kill the disposable app and expire the abandoned run marker', async () => {
    // Settings are written atomically, after the in-memory capture state changes.
    await expect.poll(async () => JSON.parse(await readFile(path.join(app.userData, 'settings.json'), 'utf8')).optimizationCapture)
      .toMatchObject({ enabled: true, folder: journal })
    const child = app.app.process()
    const exited = once(child, 'exit')
    expect(child.kill('SIGKILL')).toBe(true)
    await exited
    const old = new Date(Date.now() - 180_000)
    await utimes(path.join(journal, 'index', 'live', path.basename(abandoned, '.jsonl')), old, old)
  })

  await test.step('Restart the same profile and check both run files', async () => {
    const previous = await readFile(abandoned, 'utf8')
    const last = runEvents(previous).at(-1)!
    expect(last.kind).not.toBe('run.end')
    const restarted = await launchApp({ homeDir: app.home, userDataDir: app.userData, env: { CATE_E2E_COMPUTER_NAME: 'Synthetic computer' } })
    try {
      await expect.poll(async () => (await runPaths(journal)).filter(file => file !== abandoned)).toHaveLength(1)
      const newEvents = async () => runEvents(await readFile((await runPaths(journal)).find(file => file !== abandoned)!, 'utf8'))
      await expect.poll(async () => (await newEvents()).slice(0, 2)).toEqual([
        expect.objectContaining({ kind: 'run.start' }),
        expect.objectContaining({ kind: 'run.crashed', data: expect.objectContaining({ prevRun: last.run, lastSeq: last.seq }) }),
      ])
      expect(await readFile(abandoned, 'utf8')).toBe(previous)
    } finally { await closeApp(restarted.electronApp) }
  })
})

test('T-E-24.1.09 deleting a chat preserves its transcript and events in the journal', { annotation: [
  { type: 'requirement', description: 'REQ-025: When a chat is deleted, the journal shall preserve its original transcript and event bytes.' },
  { type: 'requirement-source', description: 'REQ-017: provenance-foundations' },
  { type: 'requirement', description: 'REQ-017: The Delete dialog shall require confirmation before removal.' },
] }, async ({ capture }) => {
  test.setTimeout(E2E_TIMEOUT_90000_MS)
  const { app, journal } = capture
  await installFauxResponder(app, `() => fauxAssistantMessage('Synthetic transcript for archive.')`)
  const chat = await startPiPanel(app, { x: 240, y: 180 }, 'Synthetic chat to delete')
  await expect(chat.surface.getByTestId('message-role-assistant')).toHaveText('Synthetic transcript for archive.', { timeout: E2E_TIMEOUT_30000_MS })
  const sessionFile = async () => {
    const saved = JSON.parse(await readFile(path.join(app.workspace, '.cooperate', 'chats.json'), 'utf8')) as {
      chats: Array<{ id: string; sessionFile?: string }>
    }
    return saved.chats.find(entry => entry.id === chat.chatId)?.sessionFile
  }
  await expect.poll(sessionFile).toBeTruthy()
  // The chat list names files inside the workspace relative to its folder.
  const original = path.resolve(app.workspace, (await sessionFile())!)
  const sidecar = '.events.jsonl'
  // Seed a synthetic persisted event alongside the real Pi transcript.
  const sidecarContents = JSON.stringify({ type: 'synthetic-archive-evidence' }) + '\n'
  await writeFile(original + sidecar, sidecarContents)
  const transcriptContents = await readFile(original, 'utf8')

  await test.step('Delete the chat through its sidebar row', async () => {
    await expandWorkspaceTree(app.page)
    await answerNativeMenus(app.app)
    await pickNextMenuItem(app.app, 'delete')
    const row = app.page.getByTestId(`chat-row-${chat.chatId}`)
    await row.click({ button: 'right' })
    await expect(app.page.getByTestId('confirm-cancel')).toBeFocused()
    await app.page.getByTestId('confirm-action').click()
    await expect(row).toHaveCount(0)
    await expect.poll(() => access(original).then(() => true, () => false)).toBe(false)
    await expect.poll(() => access(original + sidecar).then(() => true, () => false)).toBe(false)
  })

  await test.step('Read both original byte sequences from the archive named in the journal', async () => {
    const archived = async () => (await events(journal)).find(event => event.kind === 'agent.transcript.archived' && event.data?.reason === 'session-deleted')
    await expect.poll(archived).toMatchObject({
      data: {
        original: expect.stringContaining(path.basename(original)), copied: true,
        archive: expect.stringMatching(/^archive\/\d{4}-\d{2}-\d{2}\//),
        bytes: Buffer.byteLength(transcriptContents) + Buffer.byteLength(sidecarContents),
      },
    })
    const copied = path.join(journal, String((await archived())!.data!.archive))
    expect(await readFile(copied, 'utf8')).toBe(transcriptContents)
    expect(await readFile(copied + sidecar, 'utf8')).toBe(sidecarContents)
  })
})

test('T-E-24.1.10 a remote quick chat records its shell call and keeps its session on the server without a local copy', {
  annotation: [
    { type: 'requirement', description: 'REQ-030: When an agent uses Bash on a server, the journal shall record the shell outcome and a remote session reference.' },
    { type: 'requirement', description: 'REQ-016: When the user closes a remote quick chat, the app shall retain its transcript on the server without making a local archive copy.' },
    { type: 'requirement-source', description: 'REQ-016: provenance-foundations' },
  ],
}, async ({ capture }) => {
  test.setTimeout(150_000)
  const { app, journal } = capture
  // The remote root stands apart from the client's home, which the journal redacts.
  const workspace = path.join(await realpath(app.userData), 'Synthetic remote workspace')
  await mkdir(workspace)
  const { id: ws } = await openRemoteWorkspace(app, workspace)
  await installFauxResponder({ ...app, workspace }, `context => context.messages.some(message => message.role === 'toolResult')
    ? fauxAssistantMessage('Synthetic remote shell complete.')
    : fauxAssistantMessage([fauxToolCall('bash', { command: 'printf synthetic-remote-shell' }, { id: 'synthetic-remote-shell' })])`)
  const node = await seedTerminal(app.page, { x: 200, y: 120 })
  const pane = app.page.getByRole('region', { name: 'Quick chat', exact: true })

  await test.step('Run a Bash tool in a quick chat on the remote workspace', async () => {
    const source = app.page.locator(`[data-node-id="${node}"]`)
    await source.getByTestId('quick-chat-open').click()
    await expect.poll(() => events(journal), { timeout: 30_000 }).toContainEqual(expect.objectContaining({ kind: 'agent.session.start', ws }))
    const composer = pane.locator('textarea').first()
    await composer.fill('Run the synthetic remote shell')
    await pane.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(pane.getByText('Synthetic remote shell complete.', { exact: true })).toBeVisible({ timeout: 45_000 })
    await expect.poll(() => events(journal)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'agent.session.start', ws,
        data: expect.objectContaining({ transcript: expect.stringMatching(/^cooperate-runtime:\/\/srv_/), remote: true, role: 'attached' }),
      }),
      expect.objectContaining({
        kind: 'agent.tool.call', ws, ref: expect.objectContaining({ toolCall: 'synthetic-remote-shell' }),
        data: expect.objectContaining({ tool: 'bash', shell: expect.objectContaining({ outcome: 'success', exitCode: 0 }) }),
      }),
    ]))
  })

  await test.step('Close and check the retained remote chat and local index', async () => {
    await pane.getByRole('button', { name: 'Close quick chat' }).click()
    await expect(pane).toHaveCount(0)
    const starting = (await events(journal)).find(event => event.kind === 'agent.session.start' && event.ws === ws)!
    const transcriptPath = decodeURIComponent(new URL(String(starting.data?.transcript)).pathname)
    expect(transcriptPath.startsWith(workspace + path.sep)).toBe(true)
    expect(await readFile(transcriptPath, 'utf8')).toContain('Synthetic remote shell complete.')
    await expect.poll(async () => {
      const result = await readFile(path.join(journal, 'index', 'sessions.jsonl'), 'utf8')
      return result.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as unknown)
    }, { timeout: 65_000 }).toContainEqual(expect.objectContaining({ session: starting.ref?.session, remote: true }))
    // The periodic index rebuild can precede the close. Wait for its journal flush.
    await expect.poll(() => events(journal)).toContainEqual(expect.objectContaining({
      kind: 'chat.archive', ws, data: expect.objectContaining({ reason: 'quick-chat-closed' }),
    }))
    expect((await events(journal)).filter(event => event.kind === 'agent.transcript.archived' && event.ref?.session === starting.ref?.session)).toEqual([])
  })

})


test('T-E-24.2.01 the installed reader and extractor read a real captured turn after CoOperate quits', async ({ capture }) => {
  test.setTimeout(120_000)
  const { app, journal } = capture

  await test.step('Record a Bash call, its CLI child, and a missing-file error', async () => {
    await installFauxResponder(app, `context => {
      const results = context.messages.filter(message => message.role === 'toolResult')
      if (results.length === 0) return fauxAssistantMessage([fauxToolCall('bash', { command: 'cooperate panel list; exit 7' }, { id: 'fixture-shell' })])
      if (results.length === 1) return fauxAssistantMessage([fauxToolCall('read', { path: 'absent-synthetic-file.txt' }, { id: 'fixture-error' })])
      return fauxAssistantMessage('Journal reader fixture finished.')
    }`)
    const chat = await startPiPanel(app, { x: 240, y: 180 }, 'Record a synthetic failure')
    await expect(chat.surface.getByText('Journal reader fixture finished.', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await events(journal)).some(event => event.kind === 'agent.tool.error')).toBe(true)
  })

  const executable = await app.app.evaluate(() => process.execPath)
  const command = path.join(journal, 'tools', 'journal')
  const written = await events(journal)
  const realErrors = written.filter(event => event.kind === 'agent.tool.error')
  const realCalls = written.filter(event => event.kind === 'agent.tool.call')

  await test.step('Read the durable journal away from its folder with the app stopped', async () => {
    await app.relaunch(() => {
      const program = readFileSync(path.join(journal, 'tools', 'journal.mjs'))
      expect(program.equals(readFileSync(path.resolve('scripts/harness-journal.mjs')))).toBe(true)
      expect(statSync(command).mode & 0o777).toBe(0o755)
      expect(readFileSync(command, 'utf8')).toContain(`embedded='${executable}'`)
      expect(readFileSync(command + '.cmd', 'utf8')).toContain('ELECTRON_RUN_AS_NODE=1')
      const summary = JSON.parse(execFileSync(command, ['summary', '--format', 'jsonl'], { cwd: app.home, encoding: 'utf8' }))
      expect(summary.runs.reduce((n: number, entry: { toolCalls: number }) => n + entry.toolCalls, 0)).toBe(realCalls.length)
      expect(summary.runs.reduce((n: number, entry: { toolErrors: number }) => n + entry.toolErrors, 0)).toBe(realErrors.length)
      // A development agent working in the journal folder runs the same launcher by its relative
      // name: the same summary, its suggested commands named as the launcher was typed.
      const inFolder = execFileSync('./tools/journal', ['summary', '--format', 'jsonl'], { cwd: journal, encoding: 'utf8' })
      expect(inFolder).toContain('"./tools/journal around ')
      expect(JSON.parse(inFolder.replaceAll('"./tools/journal ', `"'${command}' `))).toEqual(summary)
      const findings = execFileSync(command, ['findings', '--format', 'jsonl'], { cwd: app.home, encoding: 'utf8' })
      expect(findings).toContain(realErrors.find(event => event.ref?.toolCall === 'fixture-error')!.fp)
      const episodes = path.join(app.home, 'episodes')
      execFileSync(process.execPath, [path.resolve('scripts/harness-episodes.mjs'), journal, '--out', episodes], { cwd: app.home })
      const error = realErrors.find(event => event.ref?.toolCall === 'fixture-shell')!
      const episode = readdirSync(episodes).map(file => readFileSync(path.join(episodes, file), 'utf8'))
        .find(text => text.includes(error.id) && text.includes('cooperate panel list; exit 7'))
      expect(episode, 'the failed Bash episode includes the original command').toBeDefined()
      expect(episode).toContain(written.find(event => event.kind === 'cli.call' && event.ref?.toolCall === 'fixture-shell')!.id)
    })
  })
})
