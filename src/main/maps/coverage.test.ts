// Test Plan: map-panel §4.2.5
import fs from 'fs/promises'
import path from 'path'
import { expect, test } from 'vitest'
import { mapOps } from './mapOps'
import { operationFixture, human } from './operationFixtures'
test('T-U-5B.2.24 archive history names only the requested node', async () => { const f = await operationFixture(); try { await mapOps.archive(human, f.store, { id: f.a }); expect((await mapOps.history(human, f.store, { map: f.map })).events.filter(row => row.action === 'node-archived')).toStrictEqual([expect.objectContaining({ node: f.a })]); expect((await mapOps.history(human, f.store, { map: f.map })).events.filter(row => row.action === 'node-archived').map(row => Object.keys(row).sort())).toStrictEqual([['action', 'actor', 'node', 'ts']]) } finally { await f.close() } })
test('T-U-5B.2.25 history stays append-only over reload', async () => { const f = await operationFixture(); try { const file = path.join(f.found.folder, '.history/2026-09-16.jsonl'); const before = await fs.readFile(file, 'utf8'); await f.found.reload(); await mapOps.edit(human, f.store, { id: f.a, title: 'New' }); const after = await fs.readFile(file, 'utf8'); expect(after.startsWith(before)).toBe(true); expect(after.slice(before.length).trim()).not.toBe(''); expect(after.slice(before.length).trim().split('\n')).toHaveLength(1); expect(JSON.parse(after.slice(before.length))).toMatchObject({ action: 'node-edited', fields: ['title'], node: f.a }) } finally { await f.close() } })
