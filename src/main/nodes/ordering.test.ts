import { expect, it } from 'vitest'
import { actorOrderToken, keyBetween, ORDER_PATTERN, positionKeys } from './ordering'
it('T-U-5B.1.09 / T-U-5B.1.10 preserves strict order through 1,000 seeded actor inserts', () => {
  const keys: string[] = []; let seed = 81
  for (let i = 0; i < 1000; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0
    const at = seed % (keys.length + 1); const previous = [...keys]
    const key = keyBetween(keys[at - 1], keys[at], `actor:${i % 7}`)
    expect(key).toMatch(ORDER_PATTERN)
    if (at) expect(key > keys[at - 1]).toBe(true)
    if (at < keys.length) expect(key < keys[at]).toBe(true)
    keys.splice(at, 0, key); expect(keys.filter(k => k !== key)).toStrictEqual(previous)
  }
})
it('T-U-5B.1.11 actor tokens are stable and concurrent inserts differ', () => {
  const a = keyBetween('A', 'B', 'alice'); const b = keyBetween('A', 'B', 'bob')
  expect(a).not.toBe(b); expect(a).toBe(keyBetween('A', 'B', 'alice'))
  expect(a.endsWith(actorOrderToken('alice'))).toBe(true)
  expect([b, a].sort()).toStrictEqual([a, b].sort())
})
it('T-U-5B.1.12 T-U-5B.1.13 inserts in suffix space and accepts suffixed neighbours', () => {
  const a = 'a1V#3f2'; const b = 'a1V#b71'; const key = keyBetween(a, b, 'alice')
  expect(key > a && key < b).toBe(true)
  expect(keyBetween(a, 'a2#abc', 'bob') > a).toBe(true)
})
it('T-U-5B.1.14 preserves existing unsuffixed positions', () => {
  expect(['a1V0', 'a1V#3f2', 'a1V'].sort()).toStrictEqual(['a1V', 'a1V#3f2', 'a1V0'])
  const key = keyBetween('a1V', 'a1V#3f2', 'alice'); expect(key > 'a1V' && key < 'a1V#3f2').toBe(true)
  for (const lower of ['a', 'a#00']) {
    const adjacent = keyBetween(lower, 'a0', 'alice')
    expect(adjacent > lower && adjacent < 'a0').toBe(true)
  }
})
it('T-U-5B.1.15 rejects malformed keys and finite exhausted suffix intervals', () => {
  for (const key of ['a#X2', 'a#x', 'a#123456789', '#ab', 'a_1']) expect(() => keyBetween(key)).toThrow()
  expect(() => keyBetween('a#00', 'a#000')).toThrow()
})

it('T-U-5B.1.89 deep same-base squeezes refuse before truncating actor tokens into duplicates', () => {
  const actors = ['alice', 'bob', 'carol', 'dave', 'eve', 'frank']
  let lower = 'a1V#3f2'
  const upper = 'a1V#b71'
  let refused = false
  let minted = 0
  for (let depth = 0; depth < 30; depth++) {
    const keys: string[] = []
    for (const actor of actors) {
      let key: string
      try { key = keyBetween(lower, upper, actor) } catch (error) {
        expect(error).toMatchObject({ code: 'bad-args', message: 'Ordering interval exhausted' })
        refused = true
        continue
      }
      expect(refused).toBe(false)
      expect(key).toMatch(ORDER_PATTERN)
      expect(key > lower && key < upper).toBe(true)
      expect(keys).not.toContain(key)
      keys.push(key)
    }
    if (refused) { expect(keys).toHaveLength(0); break }
    minted++
    lower = keys.sort().at(-1)!
  }
  expect(minted).toBeGreaterThan(0)
  expect(refused).toBe(true)
  // Five midpoint characters leave exactly three token characters; six must refuse.
  for (const actor of actors) {
    expect(keyBetween('a#zzzz0', 'a0', actor)).toMatch(ORDER_PATTERN)
    for (const upper of ['a#zzzzzzzz', 'a0']) {
      expect(() => keyBetween('a#zzzzz0', upper, actor)).toThrow('Ordering interval exhausted')
    }
  }
})

it('all ordered subsets and numeric slots of five siblings produce the requested group order', () => {
  const siblings = ['A', 'B', 'C', 'D', 'E'].map((id, index) => ({ id, order: ['B', 'D', 'F', 'H', 'J'][index] }))
  const before = structuredClone(siblings)
  let checked = 0
  function check(selected: string[]) {
    const remaining = siblings.filter(node => !selected.includes(node.id)).map(node => node.id)
    for (let position = 1; position <= remaining.length + 1; position++) {
      // Plain array insertion is the reference model; no production ordering helper derives expectations.
      const expected = [...remaining]; expected.splice(position - 1, 0, ...selected)
      const keys = positionKeys(siblings, selected, position, 'edge-test')
      expect(keys).toHaveLength(selected.length); expect(new Set(keys).size).toBe(keys.length)
      for (const key of keys) expect(key).toMatch(ORDER_PATTERN)
      const assigned = new Map(selected.map((id, index) => [id, keys[index]]))
      const actual = siblings.map(node => ({ ...node, order: assigned.get(node.id) ?? node.order })).sort((a, b) => a.order < b.order ? -1 : 1).map(node => node.id)
      expect(actual).toStrictEqual(expected)
      expect(siblings).toStrictEqual(before)
      checked++
    }
    if (selected.length < siblings.length) for (const node of siblings) if (!selected.includes(node.id)) check([...selected, node.id])
  }
  for (const node of siblings) check([node.id])
  expect(checked).toBe(645)
})

it.each(['top', 'bottom', 1] as const)('a destination containing only hidden items accepts a group at %j without touching hidden keys', position => {
  const siblings = [{ id: 'H1', order: 'B', hidden: true }, { id: 'H2', order: 'D', hidden: true }]
  const before = structuredClone(siblings)
  const keys = positionKeys(siblings, ['Y', 'X'], position)
  expect(keys).toHaveLength(2); expect(keys[0] < keys[1]).toBe(true)
  expect(siblings).toStrictEqual(before)
  expect(() => positionKeys(siblings, ['Y', 'X'], 2)).toThrow()
})

it('a large group refuses an interval that exhausts after allocating some keys without mutating neighbours', () => {
  const siblings = [{ id: 'L', order: 'a#zzzz0' }, { id: 'R', order: 'a0' }]
  const before = structuredClone(siblings)
  expect(() => positionKeys(siblings, ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'], 2)).toThrow('Ordering interval exhausted')
  expect(siblings).toStrictEqual(before)
})
