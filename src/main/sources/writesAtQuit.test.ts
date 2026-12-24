// Quitting while a connected source is being written (writesAtQuit.ts; Matt: "wait, then quit"):
// no write starts once the quit has begun, and a quit with nothing under way, or with a write that
// fails, doesn't hang. The cases that stall a write mid-swap, or kill a process mid-write, are in
// writesAtQuitMidWrite.test.ts, in the engine lane (scripts/engineTests.mjs).
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { interruptedSourceChanges } from './snapshots'
import { finishSourceWritesForQuit, sourceWritesUnderWay } from './writesAtQuit'
import { copiesBeside, refusedAtQuit, writesAtQuitHarness } from '../../test/writesAtQuitHarness'

const { act, paths, titles } = writesAtQuitHarness()
let root: string, notes: string
beforeEach(() => ({ root, notes } = paths()))

test('a quit with no write under way does not wait', async () => {
  await expect(finishSourceWritesForQuit()).resolves.toBeUndefined()
})

test('a write asked for once the quit has begun never runs: nothing changes, and nothing is left behind', async () => {
  await finishSourceWritesForQuit()
  await expect(act('retitle', { a: 'Late', b: 'Too late' })).rejects.toMatchObject(refusedAtQuit)
  expect(titles()).toStrictEqual(['Note 1', 'Note 2', 'Note 3'])
  expect(copiesBeside(notes)).toStrictEqual([])
  expect(interruptedSourceChanges(root)).toStrictEqual([])
  expect(existsSync(join(root, 'item'))).toBe(false)
  // An undo is a write too.
  await expect(act('undo', { change: 'chg_none' })).rejects.toMatchObject(refusedAtQuit)
})

test('a quit waits for a write that fails, too, and the failed write is put back', async () => {
  // The plan names a page the folder doesn't have: refused before anything is swapped.
  writeFileSync(join(root, 'actions.mjs'), `export default { async retitle() { return { plan: { notes: [{ op: 'set', id: 'n9', fields: { title: 'x' } }] } } } }`)
  const writing = act('retitle', { a: 'x', b: 'y' }).catch(error => error)
  await finishSourceWritesForQuit()
  expect(sourceWritesUnderWay()).toBe(0)
  await expect(writing).resolves.toMatchObject({ code: expect.any(String) })
  expect(titles()).toStrictEqual(['Note 1', 'Note 2', 'Note 3'])
  expect(interruptedSourceChanges(root)).toStrictEqual([])
})
