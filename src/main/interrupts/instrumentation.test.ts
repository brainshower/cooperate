// Test Plan: phase-4-ask-channel §4.1
import { expect, test } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createInterruptStore } from './interruptStore'
import { computeFigures, createInstrumentation, RETENTION_MS, type InterruptLogEntry } from './instrumentation'
test('T-U-4.1.44 redacted transitions, four exact figures, retention and no analytics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interrupt-log-'))
  let time = RETENTION_MS * 2
  const store = createInterruptStore({ userData: dir, now: () => time })
  try {
    const record = store.create({ actor: { id: 'a', kind: 'agent', displayName: 'Agent', color: 'red' }, workspaceId: 'w', source: 'cate-ask', payload: { questions: [{ text: 'secret question' }] } })
    store.markNotified(record.id); time += 10; store.resolve(record.id, 'accept')
    const filename = path.join(dir, 'agent/interrupts.log.jsonl')
    const entries = fs.readFileSync(filename, 'utf8').trim().split('\n').map(line => JSON.parse(line) as InterruptLogEntry)
    expect(entries).toStrictEqual([
      { t: time - 10, id: record.id, source: 'cate-ask', reason: 'disambiguate-input', tier: 'active', workspaceId: 'w', actorId: 'a', event: 'created' },
      { t: time - 10, id: record.id, source: 'cate-ask', reason: 'disambiguate-input', tier: 'active', workspaceId: 'w', actorId: 'a', event: 'notified' },
      { t: time, id: record.id, source: 'cate-ask', reason: 'disambiguate-input', tier: 'active', workspaceId: 'w', actorId: 'a', event: 'resolved', resolution: 'accept', waitedMs: 10 },
    ])
    const synthetic: InterruptLogEntry[] = [...entries, { ...entries[0], id: 'b', reason: 'authorize', source: 'ask_user', tier: 'timeSensitive' }, { ...entries[2], id: 'b', resolution: 'cancel', waitedMs: 30 }]
    expect(computeFigures(synthetic)).toStrictEqual({ counts: { reason: { 'disambiguate-input': 1, authorize: 1 }, tier: { active: 1, timeSensitive: 1 }, source: { 'cate-ask': 1, ask_user: 1 } }, medianTimeToDecisionMs: 20, approvalRate: 0.5, cancelFraction: 0.5 })
    const pending = store.create({ actor: record.actor, workspaceId: 'w', source: 'cate-ask', payload: { message: 'pending' } })
    time += RETENTION_MS + 1; createInstrumentation(dir).prune(store.list(), time)
    const retained = fs.readFileSync(filename, 'utf8').trim().split('\n').map(line => JSON.parse(line) as InterruptLogEntry)
    expect(retained.map(entry => entry.id)).toStrictEqual([pending.id])
    for (const name of ['interruptStore.ts', 'instrumentation.ts', 'tier.ts']) expect(fs.readFileSync(path.join(__dirname, name), 'utf8')).not.toMatch(/import[^\n]*analytics/)
  } finally { store.dispose(); fs.rmSync(dir, { recursive: true, force: true }) }
})
