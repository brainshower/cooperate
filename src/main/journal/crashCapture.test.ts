// Test Plan: optimization-capture §4.3.7
import { EventEmitter } from 'node:events'
import type { App, WebContents } from 'electron'
import { afterEach, expect, it, vi, test } from 'vitest'
import { associateJournalContents, registerCrashCapture } from './crashCapture'

const fixture = vi.hoisted(() => ({
  write: vi.fn(),
  panels: [
    { workspaceId: 'fixture-ws', panelId: 'browser', ownerWindowId: 1, hostedActorIds: ['agent-a'] },
    { workspaceId: 'fixture-ws', panelId: 'artifact', ownerWindowId: 1, hostedActorIds: ['agent-b'] },
    { workspaceId: 'elsewhere', panelId: 'editor', ownerWindowId: 2, hostedActorIds: ['other-agent'] },
  ],
}))

vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: (contents: { window?: number }) => contents.window ? { id: contents.window } : null } }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => fixture.panels }))
vi.mock('./captureRuntime', () => ({ optimizationCaptureActive: () => true, recordJournalEvent: fixture.write }))

afterEach(() => { vi.restoreAllMocks(); fixture.write.mockReset() })

test('T-I-24.1.13 attributes guest crashes and preserves the app recovery listener', () => {
  const app = new EventEmitter()
  registerCrashCapture(app as unknown as App)
  const recovery = vi.fn()
  app.on('render-process-gone', recovery)
  const view = {} as WebContents
  associateJournalContents(view, () => ({ ws: 'fixture-ws', panel: 'browser', windowId: 1 }))
  app.emit('render-process-gone', {}, view, { reason: 'crashed', exitCode: 5 })
  expect(recovery).toHaveBeenCalledOnce()
  expect(fixture.write).toHaveBeenCalledWith({
    kind: 'app.crash', ws: 'fixture-ws', panel: 'browser',
    data: { process: 'renderer', reason: 'crashed', exitCode: 5, activePanels: ['browser', 'artifact'], activeAgents: ['agent-a', 'agent-b'] }
  })
  fixture.write.mockImplementationOnce(() => { throw new Error('capture sink') })
  expect(() => app.emit('render-process-gone', {}, view, { reason: 'oom', exitCode: 9 })).not.toThrow()
  expect(recovery).toHaveBeenCalledTimes(2)
  app.emit('render-process-gone', {}, view, { reason: 'clean-exit', exitCode: 0 })
  expect(fixture.write).toHaveBeenCalledTimes(2)
})

test('T-I-24.1.13 writes one hang per unresponsive interval and a child process crash', () => {
  const app = new EventEmitter()
  const window = new EventEmitter()
  registerCrashCapture(app as unknown as App)
  app.emit('browser-window-created', {}, window)
  const time = vi.spyOn(performance, 'now').mockReturnValue(200)
  window.emit('unresponsive')
  time.mockReturnValue(250)
  window.emit('unresponsive')
  time.mockReturnValue(460)
  window.emit('responsive')
  window.emit('responsive')
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'oom', exitCode: 7 })
  expect(fixture.write.mock.calls).toStrictEqual([
    [{ kind: 'app.hang', data: { ms: 260 } }],
    [expect.objectContaining({ kind: 'app.crash', data: expect.objectContaining({
      process: 'GPU', reason: 'oom', exitCode: 7, activeAgents: ['agent-a', 'agent-b', 'other-agent']
    }) })]
  ])
})

test('T-I-24.1.13 names the panel, workspace and window for each kind of page that can crash', () => {
  const app = new EventEmitter()
  registerCrashCapture(app as unknown as App)
  // A window's own page, a browser view, a served page, an artifact and an extension view.
  const window = { window: 2 } as unknown as WebContents
  const browserView = {} as WebContents
  const servedPage = {} as WebContents
  const artifact = { hostWebContents: { window: 1 } } as unknown as WebContents
  const extension = { hostWebContents: { window: 1 } } as unknown as WebContents
  associateJournalContents(browserView, () => ({ ws: 'fixture-ws', panel: 'browser', windowId: 1 }))
  associateJournalContents(servedPage, () => ({ ws: 'fixture-ws', panel: 'served-page' }))
  associateJournalContents(artifact, () => ({ ws: 'fixture-ws', panel: 'artifact', windowId: 1 }))
  associateJournalContents(extension, () => ({ ws: 'elsewhere', panel: 'extension' }))
  const crashes = [[window, 'crashed', 11], [browserView, 'oom', 12], [servedPage, 'killed', 13], [artifact, 'abnormal-exit', 14], [extension, 'launch-failed', 15]] as const
  for (const [contents, reason, exitCode] of crashes) app.emit('render-process-gone', {}, contents, { reason, exitCode })
  expect(fixture.write.mock.calls.map(([event]) => event)).toStrictEqual([
    { kind: 'app.crash', data: { process: 'renderer', reason: 'crashed', exitCode: 11, activePanels: ['editor'], activeAgents: ['other-agent'] } },
    { kind: 'app.crash', ws: 'fixture-ws', panel: 'browser', data: { process: 'renderer', reason: 'oom', exitCode: 12, activePanels: ['browser', 'artifact'], activeAgents: ['agent-a', 'agent-b'] } },
    // A served page has no window of its own: its workspace's panels are the active ones.
    { kind: 'app.crash', ws: 'fixture-ws', panel: 'served-page', data: { process: 'renderer', reason: 'killed', exitCode: 13, activePanels: ['browser', 'artifact'], activeAgents: ['agent-a', 'agent-b'] } },
    { kind: 'app.crash', ws: 'fixture-ws', panel: 'artifact', data: { process: 'renderer', reason: 'abnormal-exit', exitCode: 14, activePanels: ['browser', 'artifact'], activeAgents: ['agent-a', 'agent-b'] } },
    // An extension view's window comes from the page hosting it.
    { kind: 'app.crash', ws: 'elsewhere', panel: 'extension', data: { process: 'renderer', reason: 'launch-failed', exitCode: 15, activePanels: ['browser', 'artifact'], activeAgents: ['agent-a', 'agent-b'] } },
  ])
  fixture.write.mockClear()
  app.emit('child-process-gone', {}, { type: 'Utility', reason: 'crashed', exitCode: 3 })
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'clean-exit', exitCode: 0 })
  expect(fixture.write.mock.calls).toStrictEqual([[expect.objectContaining({ kind: 'app.crash', data: expect.objectContaining({ process: 'Utility', reason: 'crashed', exitCode: 3 }) })]])
})

test('T-I-24.1.13 writes a crash and an agent process exit to the file at once, the exit with its last and still-open calls, a closed connection at warn', async () => {
  const { JournalWriter } = await import('./journalWriter')
  const { journalRunFiles, journalRunLines } = await import('./runRecovery')
  const { DEFAULT_OPTIMIZATION_CAPTURE } = await import('../../shared/optimizationCapture')
  const { AgentJournal } = await import('../../agent/main/agentJournal')
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'journal-crash-')))
  const journal = path.join(dir, 'journal')
  await fs.mkdir(journal)
  const writer = new JournalWriter({ userData: dir, build: {
    build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic',
    pi: 'synthetic', computer: 'fixture', role: 'computer',
  }, onFailure: () => {} })
  // The writer's timed flush never comes, so only a write made at once reaches the disk.
  const realInterval = globalThis.setInterval
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((run: () => void) => realInterval(run, 2 ** 30)) as typeof setInterval)
  try {
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    vi.mocked(globalThis.setInterval).mockRestore()
    const onDisk = async () => {
      const events = []
      for await (const { file } of journalRunFiles(journal)) for await (const event of journalRunLines(file)) if (event) events.push(event)
      return events
    }
    const agent = new AgentJournal({ ws: 'fixture-ws', actor: 'fixture-actor', panel: () => 'fixture-panel', write: event => writer.record(event), recording: () => true })
    agent.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
    agent.observe({ type: 'agent_start' })
    agent.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'done-call', args: { path: 'a.md' } })
    agent.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'done-call', result: { content: [] } })
    agent.observe({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'open-call', args: { command: 'sleep 9' } })
    agent.exited(null, 'connectionClosed')
    writer.record({ kind: 'app.crash', data: { process: 'GPU', reason: 'oom', exitCode: 7, activePanels: [], activeAgents: [] } })
    // No flush: both are written at once.
    await vi.waitFor(async () => {
      const kinds = (await onDisk()).map(event => event.kind)
      expect(kinds).toStrictEqual(expect.arrayContaining(['agent.process.exit', 'app.crash']))
    }, { timeout: 10_000, interval: 20 })
    const exit = (await onDisk()).find(event => event.kind === 'agent.process.exit')!
    expect(exit).toMatchObject({ level: 'warn', data: { exitCode: null, reason: 'connection-closed', errorLevel: 'process_exit', lastToolCall: 'open-call', openToolCalls: ['open-call'] } })
  } finally {
    await writer.stop('quit')
    await fs.rm(dir, { recursive: true, force: true })
  }
})
