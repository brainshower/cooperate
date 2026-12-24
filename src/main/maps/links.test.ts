// Test Plan: map-panel §4.2.7
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { expect, vi, test } from 'vitest'
import * as atomic from '../writeJsonAtomic'
import { createMap } from './mapStore'
import { config, node, event, timestamp } from './testFixtures'

// Supplemental lower-layer proof; the real link operation still needs its planned .30 case.
test('T-U-5B.2.30 (storage transaction boundary) rolls back caught node and history I/O failures, serializes fresh writes and publishes once', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'map-transaction-'))
  const store = await createMap(folder, config(), { clock: () => Date.parse(timestamp) })
  try {
    await store.add(node(), event); await store.add(node('nod_000002'), event)
    const filenames = ['map.yaml', 'research-topic.node.md', 'research-topic-nod_000002.node.md', '.history/2026-09-16.jsonl']
    const before = await Promise.all(filenames.map(name => fs.readFile(path.join(folder, name), 'utf8')))
    const publish = vi.fn(); store.subscribe(publish)
    const mutate = (draft: Parameters<Parameters<typeof store.transaction>[0]>[0]) => {
      draft.nodes.get('nod_000001')!.description = 'First half'
      draft.nodes.get('nod_000002')!.description = 'Second half'
      draft.map.owner_role = 'researcher'
      draft.events.push({ actor: 'human:matt', action: 'node-linked', a: 'nod_000001', b: 'nod_000002' })
    }
    const realWrite = atomic.writeTextAtomic; let writes = 0
    const writeSpy = vi.spyOn(atomic, 'writeTextAtomic').mockImplementation(async (...args) => {
      if (++writes === 2) throw new Error('second node write failed')
      return realWrite(...args)
    })
    await expect(store.transaction(mutate)).rejects.toThrow('second node write failed'); writeSpy.mockRestore()
    await expect(Promise.all(filenames.map(name => fs.readFile(path.join(folder, name), 'utf8')))).resolves.toStrictEqual(before)
    expect(publish).not.toHaveBeenCalled(); expect((await store.readNode('nod_000001')).description).toBe('Details')
    const realAppend = fs.appendFile
    const appendSpy = vi.spyOn(fs, 'appendFile').mockImplementation(async (...args) => { await realAppend(...args); throw new Error('partial history append failed') })
    await expect(store.transaction(mutate)).rejects.toThrow('partial history append failed'); appendSpy.mockRestore()
    await expect(Promise.all(filenames.map(name => fs.readFile(path.join(folder, name), 'utf8')))).resolves.toStrictEqual(before)
    expect(publish).not.toHaveBeenCalled(); expect(store.read().map.owner_role).toBeUndefined()
    // Both the descriptor and two nodes committed before the failed append must roll back.
    await store.transaction(mutate)
    await new Promise(resolve => setTimeout(resolve, 350))
    expect(publish).toHaveBeenCalledExactlyOnceWith()
    // Mutations queue behind one another, and later callbacks see the committed first edit.
    let enter!: () => void; const entered = new Promise<void>(resolve => { enter = resolve })
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve })
    const first = store.transaction(async draft => { draft.nodes.get('nod_000001')!.description = 'First'; enter(); await gate })
    await entered
    let secondEntered = false
    const second = store.transaction(draft => { secondEntered = true; draft.nodes.get('nod_000001')!.description += ' then second' })
    await new Promise(resolve => setTimeout(resolve, 25)); const overlapped = secondEntered; release()
    await Promise.all([first, second]); expect(overlapped).toBe(false)
    expect((await store.readNode('nod_000001')).description).toBe('First then second')
    // Fresh disk reads, not the cached public projection, seed a transaction.
    const filename = (await store.readNode('nod_000001')).filename
    const text = await fs.readFile(path.join(folder, filename), 'utf8')
    await fs.writeFile(path.join(folder, filename), text.replace('First then second', 'Hand edited'))
    await store.transaction(draft => { draft.nodes.get('nod_000001')!.description += ' plus transaction' })
    expect((await store.readNode('nod_000001')).description).toBe('Hand edited plus transaction')
  } finally { vi.restoreAllMocks(); await store.close(); await fs.rm(folder, { recursive: true, force: true }) }
})

import { mapOps, executeMapOperation } from './mapOps'
import { operationFixture, human } from './operationFixtures'
test('T-U-5B.2.29 link operation writes two reciprocal files and one event', async () => { const f = await operationFixture(); try { const spy = vi.spyOn(atomic, 'writeTextAtomic'); await mapOps.link(human, f.store, { a: f.a, b: f.b }); expect(spy.mock.calls.filter(([file]) => file.endsWith('.node.md'))).toHaveLength(2); expect((await f.found.readNode(f.a)).links).toStrictEqual([{ other: f.b }]); expect((await f.found.readNode(f.b)).links).toStrictEqual([{ other: f.a }]); expect((await mapOps.history(human, f.store, { map: f.map })).events.filter(row => row.action === 'node-linked')).toStrictEqual([expect.objectContaining({ a: f.a, b: f.b })]) } finally { vi.restoreAllMocks(); await f.close() } })
test('T-U-5B.2.30 actual link operation rolls back either failed half', async () => { const f = await operationFixture(); try { const before = await f.bytes(); const history = await mapOps.history(human, f.store, { map: f.map }); const original = atomic.writeTextAtomic; for (const fail of [1, 2]) { let writes = 0; const spy = vi.spyOn(atomic, 'writeTextAtomic').mockImplementation(async (...args) => { if (++writes === fail) throw new Error('Injected link write failure'); return original(...args) }); await expect(executeMapOperation(human, f.store, 'link', { a: f.a, b: f.b })).resolves.toMatchObject({ ok: false, message: 'Injected link write failure' }); spy.mockRestore(); await expect(f.bytes()).resolves.toStrictEqual(before); await expect(mapOps.history(human, f.store, { map: f.map })).resolves.toStrictEqual(history); expect((await f.found.readNode(f.a)).links).toStrictEqual([]); expect((await f.found.readNode(f.b)).links).toStrictEqual([]) } } finally { vi.restoreAllMocks(); await f.close() } })
test('T-U-5B.2.31 note is shared identically across both sides', async () => { const f = await operationFixture(); try { await mapOps.link(human, f.store, { a: f.a, b: f.b, note: 'Same note' }); expect((await f.found.readNode(f.a)).links[0]?.note).toBe('Same note'); expect((await f.found.readNode(f.b)).links[0]?.note).toBe('Same note') } finally { await f.close() } })
test('T-U-5B.2.32 inconsistent hand-edited notes warn without repair', async () => { const f = await operationFixture(); try { await mapOps.link(human, f.store, { a: f.a, b: f.b, note: 'Shared' }); const file = path.join(f.found.folder, 'alpha.node.md'); await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('Shared', 'Different')); const before = await f.bytes(); const warn = vi.spyOn(f.store.logger, 'warn'); await f.found.reload(); expect(warn).toHaveBeenCalledWith(expect.stringContaining('mismatched edge')); await expect(f.bytes()).resolves.toStrictEqual(before); expect((await f.found.readNode(f.a)).links[0].note).toBe('Different'); expect((await f.found.readNode(f.b)).links[0].note).toBe('Shared') } finally { vi.restoreAllMocks(); await f.close() } })
test('T-U-5B.2.33 ancestor links explain containment refusal', async () => { const f = await operationFixture(); try { await expect(executeMapOperation(human, f.store, 'link', { a: f.child, b: f.a })).resolves.toMatchObject({ ok: false, code: 'link-containment', message: expect.stringContaining('ancestors or descendants') }) } finally { await f.close() } })
test('T-U-5B.2.34 self link is refused', async () => { const f = await operationFixture(); try { await expect(executeMapOperation(human, f.store, 'link', { a: f.a, b: f.a })).resolves.toMatchObject({ ok: false, code: 'link-self' }) } finally { await f.close() } })
test('T-U-5B.2.35 repeat link and absent unlink are byte-identical no-ops', async () => { const f = await operationFixture(); try { await mapOps.link(human, f.store, { a: f.a, b: f.b, note: 'Original' }); const before = await f.bytes(); const history = await mapOps.history(human, f.store, { map: f.map }); expect((await mapOps.link(human, f.store, { a: f.a, b: f.b, note: 'Ignored' })).ok).toBe(true); expect((await mapOps.unlink(human, f.store, { a: f.child, b: f.b })).ok).toBe(true); await expect(f.bytes()).resolves.toStrictEqual(before); await expect(mapOps.history(human, f.store, { map: f.map })).resolves.toStrictEqual(history); await mapOps.unlink(human, f.store, { a: f.a, b: f.b }); expect((await f.found.readNode(f.a)).links).toStrictEqual([]); expect((await f.found.readNode(f.b)).links).toStrictEqual([]) } finally { await f.close() } })
