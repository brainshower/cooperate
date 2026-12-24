// Test Plan: map-panel §4.2.24
import { expect, test } from 'vitest'
import { mapOps } from './mapOps'
import { operationFixture, human } from './operationFixtures'
test('T-U-5B.2.106 markdown always includes node ids', async () => { const f = await operationFixture(); try { const result = await mapOps.export(human, f.store, { map: f.map }); for (const id of [f.a, f.b, f.child]) expect(result.markdown).toContain(`(${id})`); expect(result.markdown).toContain('Research › Alpha › Child'); await mapOps.archive(human, f.store, { id: f.a }); expect((await mapOps.export(human, f.store, { map: f.map, archived: true })).markdown).toContain(f.child) } finally { await f.close() } })
