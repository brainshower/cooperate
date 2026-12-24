// Test Plan: map-panel §4.1
import { expect, test } from 'vitest'
import { stringify } from 'yaml'
import { parseCard, parseNode, serializeNode } from './nodeFile'
// REQ-010: map fixtures now declare the required links collection.
const common = { order: 'V#abc', title: 'Title', created_at: '2026-09-15T00:00:00Z', updated_at: '2026-09-15T00:00:00Z', archived_at: null }
const card = { ...common, id: 'crd_abcdef', status: 'todo', assignee: null, blocks: [], waits_for: [], linked_interrupts: [], blocked_on: null, work_started_at: null, entered_column_at: common.created_at, last_activity_at: common.created_at }
const file = (value: object) => `---\n${stringify(value)}---\nBody\n\n## Comments\n\n`
test('T-U-5B.1.04 status records retain their fields', () => { expect(parseCard(file(card))).toMatchObject(card) })
test('T-U-5B.1.05 parent records use the shared validator', () => { expect(parseNode(file({ ...common, id: 'nod_abcdef', parent: 'nod_123456', links: [] }))).toMatchObject({ parent: 'nod_123456' }) })
test('T-U-5B.1.06 both containment keys are rejected', () => { expect(() => parseNode(file({ ...card, parent: null }))).toThrow('Exactly one') })
test('T-U-5B.1.07 neither containment key is rejected', () => { expect(() => parseNode(file({ ...common, id: 'nod_abcdef' }))).toThrow('Exactly one') })
test('T-U-5B.1.08 null parent means top-level', () => { expect(parseNode(file({ ...common, id: 'nod_abcdef', parent: null, links: [] })).parent).toBeNull() })
test('T-U-5B.1.54 accepts 50,000 characters without loss', () => { const value = { ...parseCard(file(card)), description: 'x'.repeat(50000) }; expect(parseCard(serializeNode(value)).description).toBe(value.description) })
test('T-U-5B.1.80 strips obsolete priority and tags on every parse path', () => { const value = parseCard(file({ ...card, priority: 'high', tags: ['old'] })); expect(value).not.toHaveProperty('priority'); expect(value).not.toHaveProperty('tags'); expect(serializeNode(value)).not.toContain('priority:') })
