import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import { createInterruptStore, type CreateInterruptInput, type InterruptStore } from './interruptStore'
import { RETENTION_MS } from './instrumentation'

const actor = { id: 'actor', displayName: 'Agent', kind: 'agent' as const, color: '#123', sessionKey: 'secret', createdAt: 9 }
const input: CreateInterruptInput = { actor, workspaceId: 'workspace', source: 'cate-ask', payload: { questions: [{ text: 'Which?' }] } }
let dir: string
let store: InterruptStore
let time: number
let logger: { warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> }
const filename = () => path.join(dir, 'agent', 'interrupts.json')
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interrupt-')); time = RETENTION_MS * 2; logger = { warn: vi.fn(), error: vi.fn() }; store = createInterruptStore({ userData: dir, now: () => time, logger }) })
afterEach(() => { store.dispose(); vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }) })
describe('interrupt durability', () => {
  it('AUX-4.1.04 persists in a plain Node child without an Electron runtime or test mocks', () => {
    const bundle = path.join(dir, 'plain-node.cjs')
    buildSync({
      stdin: { contents: `
        const { createInterruptStore } = require(${JSON.stringify(path.resolve(__dirname, 'interruptStore.ts'))});
        const store = createInterruptStore({ userData: process.argv[2] });
        const record = store.create(${JSON.stringify(input)});
        store.clear(record.id, 'human:plain-node');
        console.log(JSON.stringify(store.list().map(record => ({ state: record.state, cancelledBy: record.cancelledBy }))));
        store.dispose();
      `, resolveDir: process.cwd() },
      bundle: true, platform: 'node', format: 'cjs', outfile: bundle,
      external: ['electron', 'electron-log/main', 'chokidar'],
    })
    const child = spawnSync(process.execPath, [bundle, path.join(dir, 'child')], {
      encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, NODE_PATH: path.join(process.cwd(), 'node_modules') },
    })
    expect(child.status, child.stderr).toBe(0)
    expect(JSON.parse(child.stdout)).toStrictEqual([{ state: 'cancelled', cancelledBy: 'human' }])
  })
  it('T-U-4.1.01 writes pending atomically before returning and publishing', () => {
    const rename = vi.spyOn(fs, 'renameSync')
    const observed: string[] = []
    store.subscribe(record => { observed.push(JSON.parse(fs.readFileSync(filename(), 'utf8'))[0].id); expect(record.state).toBe('pending') })
    const record = store.create(input)
    expect(JSON.parse(fs.readFileSync(filename(), 'utf8'))[0]).toStrictEqual(record)
    expect(observed).toStrictEqual([record.id]); expect(rename).toHaveBeenCalled(); rename.mockRestore()
  })
  it('T-U-4.1.02 legal transitions and immutable illegal transitions', () => {
    for (const [resolution, state] of [['accept', 'answered'], ['decline', 'declined'], ['cancel', 'cancelled'], ['timeout', 'expired']] as const) {
      const record = store.create(input); time++
      const result = store.resolve(record.id, resolution)
      expect(result).toMatchObject({ resolution, state, resolvedAt: time })
      expect(result.cancelledBy).toBe(resolution === 'cancel' ? 'human' : undefined)
      const content = fs.readFileSync(filename(), 'utf8')
      expect(() => store.resolve(record.id, resolution)).toThrow(); expect(() => store.resolve('unknown', resolution)).toThrow()
      expect(fs.readFileSync(filename(), 'utf8')).toBe(content)
    }
  })
  it('T-U-4.1.03 cancels restart orphans before load returns', () => {
    store.create(input); store.create(input); store.dispose()
    store = createInterruptStore({ userData: dir, now: () => time, logger })
    expect(store.load()).toHaveLength(2)
    expect(store.load().every(r => r.state === 'cancelled' && r.cancelledBy === 'restart' && r.resolvedAt === time)).toBe(true)
    expect(store.listPending()).toStrictEqual([])
    expect(JSON.parse(fs.readFileSync(filename(), 'utf8'))).toStrictEqual(store.list())
  })
  it('restores a saved approval without an actor alongside attributed records', () => {
    const approval = store.create({
      ...input, reason: 'join-request', narrative: 'Share the board', payload: { boardId: 'board', boardName: 'Board' },
    })
    const attributed = store.create({ ...input, reason: 'join-request', narrative: 'Share another board', payload: { boardId: 'other', boardName: 'Other board' } })
    const { actor: _missingActor, ...legacy } = approval
    store.dispose()
    fs.writeFileSync(filename(), JSON.stringify([legacy, attributed]))

    store = createInterruptStore({ userData: dir, now: () => time, logger })
    const restored = store.listPending()

    expect(restored).toStrictEqual([
      { ...legacy, actor: { id: `unknown-interrupt-actor:${approval.id}`, displayName: 'Unknown actor', kind: 'agent', color: '#808080' } },
      attributed,
    ])
    expect(fs.existsSync(filename() + '.bak')).toBe(false)
  })
  it('T-U-4.1.04 prunes old resolved records but never pending', () => {
    const old = store.create(input); store.resolve(old.id, 'accept'); const pending = store.create(input)
    time += 2 * 86400000
    const recent = store.create(input); store.resolve(recent.id, 'decline'); time += 29 * 86400000
    store.dispose(); store = createInterruptStore({ userData: dir, now: () => time, logger })
    expect(store.load().map(r => r.id).sort()).toStrictEqual([pending.id, recent.id].sort())
  })
  it('T-U-4.1.05 projects exactly four actor fields', () => {
    const record = store.create(input)
    expect(Object.keys(record.actor).sort()).toStrictEqual(['color', 'displayName', 'id', 'kind'])
    expect(fs.readFileSync(filename(), 'utf8')).not.toContain('secret')
  })
  it('T-U-4.1.06 quarantines corrupt file and writes fresh state', () => {
    fs.mkdirSync(path.dirname(filename()), { recursive: true }); fs.writeFileSync(filename(), '{bad')
    expect(store.load()).toStrictEqual([]); expect(fs.readFileSync(filename() + '.bak', 'utf8')).toBe('{bad'); expect(logger.error).toHaveBeenCalled()
    expect(store.create(input).state).toBe('pending')
    expect(JSON.parse(fs.readFileSync(filename(), 'utf8'))).toHaveLength(1)
  })
  it('T-U-4.1.08 validates Acquire visibility and reason', () => {
    expect(() => store.create({ ...input, reason: 'acquire' })).toThrow('Acquire needs a visible browser panel.')
    expect(() => store.create({ ...input, reason: 'acquire', surfaceId: 'hidden' })).toThrow('Acquire needs a visible browser panel.')
    expect(() => store.create({ ...input, reason: 'wrong' as never })).toThrow('Unknown interrupt reason')
    expect(store.create(input).reason).toBe('disambiguate-input')
    store.dispose(); store = createInterruptStore({ userData: dir, now: () => time, logger, validateAcquire: i => i.surfaceId === 'visible' ? { surfaceId: 'visible', site: 'example.com' } : undefined })
    expect(store.create({ ...input, reason: 'acquire', surfaceId: 'visible' }).payload).toStrictEqual({ site: 'example.com', panelId: 'visible' })
  })
  it('T-U-4.1.41 opt-in timeouts and one escalation', () => {
    vi.useFakeTimers(); const forever = store.create(input); time += 86400000; vi.advanceTimersByTime(86400000); expect(store.get(forever.id)?.state).toBe('pending')
    const abandon = store.create({ ...input, timeoutMs: 1000, onTimeout: 'abandon' })
    const escalate = store.create({ ...input, timeoutMs: 1000, onTimeout: 'escalate' })
    time += 1000; vi.advanceTimersByTime(1000)
    expect(store.get(abandon.id)).toMatchObject({ state: 'expired', resolution: 'timeout', onTimeout: 'abandon' })
    expect(store.get(escalate.id)?.state).toBe('expired')
    const escalation = store.listPending().find(r => r.id !== forever.id)
    expect(escalation).toMatchObject({ tier: 'active', actor: forever.actor, affordances: { cancel: true }, payload: { message: 'Agent gave up waiting on: Which?' } })
    time += 86400000; vi.advanceTimersByTime(86400000); expect(store.list()).toHaveLength(4)
  })
  it('AUX-4.1.01 failed atomic writes publish nothing and leave memory unchanged', () => {
    store.load(); const listener = vi.fn(); store.subscribe(listener)
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk full') })
    expect(() => store.create(input)).toThrow('disk full'); expect(store.list()).toStrictEqual([]); expect(listener).not.toHaveBeenCalled(); rename.mockRestore()
    const record = store.create(input); listener.mockClear()
    const fail = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk full') })
    expect(() => store.resolve(record.id, 'accept')).toThrow('disk full'); expect(store.get(record.id)?.state).toBe('pending'); expect(listener).not.toHaveBeenCalled(); fail.mockRestore()
  })
})
test('T-U-064 persists seenAt while keeping requests pending and answerable', () => {
  const record = store.create(input)
  store.markSeen(record.id)
  expect(JSON.parse(fs.readFileSync(filename(), 'utf8'))[0]).toMatchObject({ seenAt: time, state: 'pending' })
  expect(store.listPending().map(r => r.id)).toContain(record.id)
  expect(store.resolve(record.id, 'accept', { answer: { text: 'Yes' } })).toMatchObject({ state: 'answered', answer: { text: 'Yes' } })
})
test('T-U-022 T-U-064 a failed seen write keeps both durable and live authority unseen', () => {
  const record = store.create(input)
  const before = fs.readFileSync(filename(), 'utf8')
  const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk full') })
  expect(() => store.markSeen(record.id)).toThrow('disk full')
  rename.mockRestore()
  expect(store.get(record.id)?.seenAt).toBeUndefined()
  expect(fs.readFileSync(filename(), 'utf8')).toBe(before)
})

test('T-U-073 reply is a distinct durable resolution with the picked answers and message', () => {
  const record = store.create({ ...input, source: 'ask_user' })
  const result = store.resolve(record.id, 'reply', { answer: { text: 'Use the other approach', choices: [['A']] } })
  expect(result.state).toBe('replied')
  expect(result.resolution).toBe('reply')
  expect(store.get(record.id)?.answer).toStrictEqual({ text: 'Use the other approach', choices: [['A']] })
  expect(store.listAllPending()).toHaveLength(0)
})

test('selects before cloning with 400 resolved records and isolates returned nested values', () => {
  fs.mkdirSync(path.dirname(filename()), { recursive: true })
  fs.writeFileSync(filename(), JSON.stringify(Array.from({ length: 400 }, (_, i) => ({
    ...input, id: `history-${i}`, createdAt: time - 1000, resolvedAt: time, state: 'answered',
    payload: { questions: [{ text: 'history'.repeat(150) }] },
  }))))
  store.load()
  const clone = vi.spyOn(globalThis, 'structuredClone')
  try {
    expect(store.listAllPending()).toStrictEqual([])
    expect(store.listPending()).toStrictEqual([])
    expect(store.get('history-3')?.id).toBe('history-3')
    expect(clone.mock.calls.some(([value]) => Array.isArray(value) && value.length >= 400)).toBe(false)
    const pending = store.create(input)
    clone.mockClear()
    const rows = store.listAllPending()
    rows[0].actor.displayName = 'mutated'
    expect(store.get(pending.id)?.actor.displayName).toBe('Agent')
    expect(clone.mock.calls.some(([value]) => Array.isArray(value) && value.length >= 400)).toBe(false)
  } finally { clone.mockRestore() }
})
