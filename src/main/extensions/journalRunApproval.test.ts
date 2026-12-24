// Test Plan: optimization-capture §4.7.9
import { rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createInterruptStore } from '../interrupts/interruptStore'
import { createToolAllowances } from '../externalTools/allowances'
import { waitForToolApproval } from '../externalTools/approvals'
import { approveJournalRun, journalCommandLine } from './journalRunApproval'
import type { ActorAttribution } from '../../shared/types'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
let store: ReturnType<typeof createInterruptStore>
let now: number
let turns: ReturnType<typeof createToolAllowances>
const actor: ActorAttribution = { id: 'synthetic-agent', displayName: 'Synthetic Agent', kind: 'agent', color: '#778844' }
const args = { command: 'summary', folders: ['Synthetic Journal'], filters: { last: '2d' } }

beforeEach(() => {
  root = makeTestTemp('journal-approval-')
  store = createInterruptStore({ userData: root })
  now = 0
  turns = createToolAllowances(() => now)
  turns.begin(actor.id)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const request = (signal?: AbortSignal) => approveJournalRun(store, turns, {
  actor, workspaceId: 'fixture', panelId: 'panel', callId: 'shell-call', signal
}, args)
const pending = () => store.listAllPending()
function allow(id: string, choice: 'allow-once' | 'allow-turn') {
  store.resolve(id, 'accept', { answer: { toolApproval: { choice } } })
}

test('T-I-24.2.05 each run has its own readonly request and only a turn allowance survives another run', async () => {
  const first = request()
  const second = request()
  const [a, b] = pending()
  expect(pending()).toHaveLength(2)
  expect(a).toMatchObject({ source: 'external-tool', reason: 'authorize', payload: { toolApproval: {
    variant: 'journal', callerKind: 'agent', callId: 'shell-call', toolId: 'cooperate-journal',
    action: 'read-journal', group: 'reads', items: [{ args }]
  } } })
  allow(a.id, 'allow-once')
  await expect(first).resolves.toBe('allow-once')
  allow(b.id, 'allow-turn')
  await expect(second).resolves.toBe('allow-turn')
  await expect(request()).resolves.toBe('turn-allowed')
  expect(pending()).toStrictEqual([])
  turns.end(actor.id)
  turns.begin(actor.id)
  const next = request()
  store.resolve(pending()[0].id, 'decline')
  await expect(next).resolves.toBe('declined')
})

test('T-I-24.2.05 skipping, a closed consumer, and an ended turn withdraw the pending reads', async () => {
  const skipped = request()
  store.resolve(pending()[0].id, 'cancel')
  await expect(skipped).resolves.toBe('skipped')
  const controller = new AbortController()
  const closed = request(controller.signal)
  controller.abort()
  await expect(closed).resolves.toBe('withdrawn')
  const ended = request()
  turns.end(actor.id)
  await expect(ended).resolves.toBe('withdrawn')
  expect(pending()).toStrictEqual([])
  turns.begin(actor.id)
  const cancelledByActor = request()
  store.resolve(pending()[0].id, 'cancel', { cancelledBy: 'asker-exit' })
  await expect(cancelledByActor).resolves.toBe('withdrawn')
})

test('T-I-24.2.06 a human never gets a card, while a terminal agent’s allowance expires after 60 seconds idle', async () => {
  const scope = { workspaceId: 'fixture', panelId: 'terminal', callerKind: 'terminal' as const }
  await expect(approveJournalRun(store, turns, { ...scope, actor: { ...actor, kind: 'human' } }, args)).resolves.toBe('not-asked')
  await expect(approveJournalRun(store, turns, scope, args)).resolves.toBe('not-asked')
  turns.end(actor.id)
  const start = approveJournalRun(store, turns, { ...scope, actor }, args)
  expect(pending()[0].payload).toMatchObject({ toolApproval: { callerKind: 'terminal' } })
  allow(pending()[0].id, 'allow-turn')
  await expect(start).resolves.toBe('allow-turn')
  now = 59_000
  await expect(approveJournalRun(store, turns, { ...scope, actor }, args)).resolves.toBe('turn-allowed')
  now = 120_000
  const later = approveJournalRun(store, turns, { ...scope, actor }, args)
  store.resolve(pending()[0].id, 'decline')
  await expect(later).resolves.toBe('declined')
})

test('T-I-24.2.07 each outcome maps to one call and only human decisions map to approval events', async () => {
  const { cliJournalEvents } = await import('../journal/cliJournal')
  const { interruptJournalEvent } = await import('../journal/interventions')
  const { journalRunAllowed } = await import('../../shared/journalRun')
  const context = { ws: 'fixture', panel: 'panel', actor: actor.id, method: 'journal.run', requestStart: 0, terminal: false }
  const outcomes = ['not-asked', 'allow-once', 'allow-turn', 'turn-allowed', 'declined', 'skipped', 'withdrawn'] as const
  for (const approval of outcomes) {
    const allowed = journalRunAllowed(approval)
    const journalRun = { ...args, approval }
    const code = allowed ? 'ok' : 'approval-refused'
    const events = cliJournalEvents({ ...context, journalRun }, 200, { result: { allowed, code } }, 4)
    expect(events.map(event => event.kind)).toStrictEqual(allowed ? ['cli.call'] : ['cli.call', 'cli.error'])
    expect(events[0]).toMatchObject({ panel: 'panel', actor: actor.id, data: { method: 'journal.run', code, journalRun } })
  }
  for (const resolution of ['accept', 'decline', 'cancel'] as const) {
    const started = request()
    const [record] = pending()
    const decided = store.resolve(record.id, resolution, {
      answeredBy: 'screen:synthetic', ...(resolution === 'accept' && { answer: { toolApproval: { choice: 'allow-once' } } }),
    })
    await started
    expect(interruptJournalEvent(decided)).toMatchObject({
      kind: 'user.approval', data: { tool: 'cooperate dev journal', decision: resolution === 'accept' ? 'allowed' : 'refused' }
    })
    expect(interruptJournalEvent({ ...decided, answeredBy: undefined })).toBeUndefined()
  }
})

test('T-I-24.2.05 the card\'s summary is the command line as run, filters, output folder and mark file included', async () => {
  const run = { command: 'show', folders: ['/synthetic home/Synthetic Journal'], filters: {
    last: '2d', range: '--last', workspace: ['Made-up'], out: '/synthetic home/review', sinceMark: '/synthetic home/journal.mark', format: 'md', tz: 'local'
  } }
  const words = ['show', '/synthetic home/Synthetic Journal', '--last', '2d', '--workspace', 'Made-up', '--out', '/synthetic home/review', '--since-mark', '/synthetic home/journal.mark']
  const started = approveJournalRun(store, turns, { actor, workspaceId: 'fixture', panelId: 'panel' }, run, words)
  const [record] = pending()
  expect(record.payload).toMatchObject({ toolApproval: { items: [{ args: run,
    summary: 'cooperate dev journal show "/synthetic home/Synthetic Journal" --last 2d --workspace Made-up --out "/synthetic home/review" --since-mark "/synthetic home/journal.mark"' }] } })
  store.resolve(record.id, 'decline')
  await expect(started).resolves.toBe('declined')
})

test('T-I-24.2.05 without the CLI\'s words, or with words that leave out a path the request names, the summary is rebuilt from the request', () => {
  const run = { command: 'around', folders: ['Synthetic Journal'], filters: {
    aroundId: 'evt_01SYNTHETIC', around: '5', range: '--today', flags: true, out: '/synthetic/review', format: 'html', tz: 'local', maxSize: '200', sinceMark: '/synthetic/m'
  } }
  const rebuilt = 'cooperate dev journal around evt_01SYNTHETIC 5 "Synthetic Journal" --today --flags --out /synthetic/review --format html --max-size 200 --since-mark /synthetic/m'
  expect(journalCommandLine(run)).toBe(rebuilt)
  // A command line that hides the output folder is not shown.
  expect(journalCommandLine(run, ['around', 'evt_01SYNTHETIC', 'Synthetic Journal', '--since-mark', '/synthetic/m'])).toBe(rebuilt)
  expect(journalCommandLine(args)).toBe('cooperate dev journal summary "Synthetic Journal" --last 2d')
})


test('T-I-24.2.06 a worker is asked with its own actor, and a terminal agent or a person in its terminal is asked as the terminal', async () => {
  const worker: ActorAttribution = { id: 'synthetic-worker', displayName: 'Synthetic Worker', kind: 'agent', color: '#447788' }
  turns.begin(worker.id)
  const asked = approveJournalRun(store, turns, { actor: worker, workspaceId: 'fixture', panelId: 'worker-panel' }, args)
  expect(pending()).toHaveLength(1)
  expect(pending()[0]).toMatchObject({ actor: { id: worker.id, kind: 'agent' }, payload: { toolApproval: { callerKind: 'agent', variant: 'journal' } } })
  store.resolve(pending()[0].id, 'decline')
  await expect(asked).resolves.toBe('declined')
  // A terminal an agent was started in keeps its actor, after the agent exited too: whoever types
  // there is asked, on the terminal's surfaces.
  const typed = approveJournalRun(store, turns, { actor, workspaceId: 'fixture', panelId: 'terminal', callerKind: 'terminal' }, args)
  expect(pending()[0].payload).toMatchObject({ toolApproval: { callerKind: 'terminal', variant: 'journal' } })
  allow(pending()[0].id, 'allow-once')
  await expect(typed).resolves.toBe('allow-once')
})

test('T-I-24.2.07 a run is recorded in a temporary journal: redacted, valid against the schema, with its cli.error when refused', async () => {
  const { readFile, readdir, mkdir } = await import('node:fs/promises')
  const Ajv2020 = (await import('ajv/dist/2020')).default
  const { JournalWriter } = await import('../journal/journalWriter')
  const { buildSchema } = await import('../journal/kinds')
  const { cliJournalEvents } = await import('../journal/cliJournal')
  const { DEFAULT_OPTIMIZATION_CAPTURE } = await import('../../shared/optimizationCapture')
  const folder = path.join(root, 'journal')
  await mkdir(folder)
  const secret = 'made-up-secret-7f3a9c'
  const writer = new JournalWriter({
    userData: root, home: '/home/synthetic', secrets: () => [secret], onFailure: () => {},
    build: { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' },
  })
  try {
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    const filters = { workspace: [`Made-up ${secret}`], out: '/home/synthetic/review' }
    const context = { ws: 'fixture', panel: 'panel', actor: actor.id, method: 'journal.run', requestStart: 0, terminal: false }
    for (const approval of ['allow-once', 'declined'] as const) {
      const allowed = approval === 'allow-once'
      for (const event of cliJournalEvents({ ...context, journalRun: { command: 'show', folders: ['/home/synthetic/Journal'], filters, approval } }, 200,
        { result: { allowed, approval, code: allowed ? 'ok' : 'approval-refused' } }, 4)) writer.record(event)
    }
    await writer.flush()
    const day = path.join(folder, 'runs', (await readdir(path.join(folder, 'runs')))[0])
    const text = await readFile(path.join(day, (await readdir(day))[0]), 'utf8')
    expect(text).not.toContain(secret)
    expect(text).not.toContain('/home/synthetic/')
    const lines = text.trimEnd().split('\n').map(line => JSON.parse(line))
    const valid = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] }).compile(buildSchema())
    for (const line of lines) expect(valid(line), JSON.stringify(valid.errors)).toBe(true)
    const calls = lines.filter(line => line.kind === 'cli.call')
    expect(calls.map(line => [line.data.code, line.data.journalRun.approval])).toStrictEqual([['ok', 'allow-once'], ['approval-refused', 'declined']])
    expect(calls[0].data.journalRun.filters.out).toBe('~/review')
    expect(lines.filter(line => line.kind === 'cli.error').map(line => line.data.code)).toStrictEqual(['approval-refused'])
  } finally { await writer.stop('quit') }
})

test('T-I-24.2.05 two journal runs pending at once are two cards, while a connector approval of the same actor still batches', async () => {
  const runs = [request(), request()]
  const connector = () => waitForToolApproval(store, { actor, workspaceId: 'fixture', panelId: 'panel' }, {
    toolId: 'synthetic-connector', service: 'Synthetic Mail', action: 'send-message', group: 'sends', catchAll: false,
  }, { to: 'someone@example.invalid' }, { type: 'object' }, 'Send a made-up message')
  const sends = [connector(), connector()]
  const journalCards = pending().filter(record => 'toolApproval' in record.payload && record.payload.toolApproval.variant === 'journal')
  const connectorCards = pending().filter(record => 'toolApproval' in record.payload && record.payload.toolApproval.toolId === 'synthetic-connector')
  expect(journalCards).toHaveLength(2)
  expect(journalCards.every(card => 'toolApproval' in card.payload && card.payload.toolApproval.batchKey === undefined)).toBe(true)
  expect(connectorCards).toHaveLength(1)
  expect(store.get(connectorCards[0].id)?.payload).toMatchObject({ toolApproval: { items: [{ summary: 'Send a made-up message' }, { summary: 'Send a made-up message' }] } })
  for (const card of journalCards) store.resolve(card.id, 'decline')
  store.resolve(connectorCards[0].id, 'decline')
  await expect(Promise.all(runs)).resolves.toStrictEqual(['declined', 'declined'])
  await Promise.all(sends)
})

test('T-I-24.2.06 a terminal agent with hooks: allow-turn covers it until its hook turn ends, idle time aside', async () => {
  const scope = { workspaceId: 'fixture', panelId: 'terminal', callerKind: 'terminal' as const, actor }
  turns.end(actor.id)
  turns.terminalHook(actor.id, 'turn-start')
  const first = approveJournalRun(store, turns, scope, args)
  allow(pending()[0].id, 'allow-turn')
  await expect(first).resolves.toBe('allow-turn')
  now = 10 * 60_000
  await expect(approveJournalRun(store, turns, scope, args)).resolves.toBe('turn-allowed')
  turns.terminalHook(actor.id, 'turn-end')
  turns.terminalHook(actor.id, 'turn-start')
  const next = approveJournalRun(store, turns, scope, args)
  expect(pending()).toHaveLength(1)
  store.resolve(pending()[0].id, 'decline')
  await expect(next).resolves.toBe('declined')
})
