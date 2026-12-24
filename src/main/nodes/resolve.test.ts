// Test Plan: map-panel §4.1.4
import { expect, test } from 'vitest'
import { resolveReference } from './resolve'
const records = [{ id: 'nod_111111', title: 'Repeated', path: 'Alpha/Repeated' }, { id: 'nod_222222', title: 'Repeated', path: 'Beta/Repeated' }, { id: 'nod_333333', title: 'Repeated', path: 'Gamma/Repeated' }]
test('T-U-5B.1.16 id-shaped arguments never fall through to titles', () => { expect(() => resolveReference('nod_abcdef', [{ id: 'nod_123456', title: 'nod_abcdef', path: 'x' }])).toThrow(expect.objectContaining({ code: 'no-such-node' })) })
test('T-U-5B.1.17 resolves exact case-insensitive unique titles', () => { expect(resolveReference('repeated', records.slice(0, 1))).toBe(records[0]) })
test('T-U-5B.1.18 zero matches have a coded error', () => { expect(() => resolveReference('Missing', records)).toThrow(expect.objectContaining({ code: 'no-such-node' })) })
test('T-U-5B.1.19 ambiguity includes every id and path without changing records', () => {
  const before = JSON.stringify(records)
  try { resolveReference('Repeated', records); throw Error('Expected ambiguity') } catch (error) { expect(error).toMatchObject({ code: 'ambiguous-node' }); for (const record of records) { expect((error as Error).message).toContain(record.id); expect((error as Error).message).toContain(record.path) } }
  expect(JSON.stringify(records)).toBe(before)
})
test('T-U-5B.1.20 excludes archived title twins', () => { expect(resolveReference('Repeated', [records[0], { ...records[1], archived_at: 'yesterday' }])).toBe(records[0]) })
