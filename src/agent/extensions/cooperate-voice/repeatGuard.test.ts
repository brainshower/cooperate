import { expect, test } from 'vitest'
import { argsHash, canonicalArgs, decideGuard, parseGuardRecord, type GuardRecord } from './repeatGuard'

const add = { map: 'plan', ops: [{ op: 'add', parent: 'n1', title: 'Bugs' }] }

test('T-U-092 an identical guarded call is blocked, the record is then cleared so the next identical call runs', () => {
  const first = decideGuard(null, 'map_apply', add, true)
  expect(first).toStrictEqual({ skip: false, record: { toolName: 'map_apply', argsHash: argsHash(add) } })
  const second = decideGuard(first.record, 'map_apply', add, true)
  expect(second).toStrictEqual({ skip: true, record: null })
  const third = decideGuard(second.record, 'map_apply', add, true)
  expect(third.skip).toBe(false)
  expect(third.record).toStrictEqual(first.record)
})

test('T-U-092 argument key order is ignored at every depth; array order is not', () => {
  const reordered = { ops: [{ title: 'Bugs', op: 'add', parent: 'n1' }], map: 'plan' }
  expect(canonicalArgs(reordered)).toBe(canonicalArgs(add))
  expect(decideGuard({ toolName: 'map_apply', argsHash: argsHash(add) }, 'map_apply', reordered, true).skip).toBe(true)
  expect(canonicalArgs({ a: undefined, b: 1 })).toBe(canonicalArgs({ b: 1 }))
  expect(argsHash({ ops: [1, 2] })).not.toBe(argsHash({ ops: [2, 1] }))
  expect(argsHash(add)).toMatch(/^[0-9a-f]{64}$/)
})

test('T-U-092 a different guarded call replaces the record; an unguarded call leaves it', () => {
  const record: GuardRecord = { toolName: 'map_apply', argsHash: argsHash(add) }
  const other = decideGuard(record, 'map_apply', { ...add, map: 'other' }, true)
  expect(other.skip).toBe(false)
  expect(other.record).toStrictEqual({ toolName: 'map_apply', argsHash: argsHash({ ...add, map: 'other' }) })
  const sameArgsOtherTool = decideGuard(record, 'board_add', add, true)
  expect(sameArgsOtherTool).toStrictEqual({ skip: false, record: { toolName: 'board_add', argsHash: argsHash(add) } })
  // bash twice, or a read between two writes, never touches the record.
  expect(decideGuard(record, 'bash', { command: 'ls' }, false)).toStrictEqual({ skip: false, record })
  expect(decideGuard(record, 'map_read', add, false).record).toBe(record)
  expect(decideGuard(decideGuard(record, 'map_read', {}, false).record, 'map_apply', add, true).skip).toBe(true)
})

test('T-U-092 a stored record is read back; a malformed one is no record', () => {
  const record: GuardRecord = { toolName: 'write', argsHash: 'abc' }
  expect(parseGuardRecord(JSON.stringify(record))).toStrictEqual(record)
  for (const raw of [undefined, '', 'not json', 'null', '{"toolName":1}', '{"toolName":"write"}']) expect(parseGuardRecord(raw)).toBeNull()
})
