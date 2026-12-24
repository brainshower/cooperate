// Quitting mid-write (writesAtQuit.ts; Matt: "wait, then quit"): the quit waits for a write under
// way, with its landed check and its journal, and refuses a write asked for meanwhile; a process
// killed mid-write is put back at the next launch. Engine lane only (scripts/engineTests.mjs): each
// case stalls a real write worker, and one kills a whole process. The quick cases are in
// writesAtQuit.test.ts.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { removeLeftoverCopies } from './safeWrite'
import { interruptedSourceChanges, recoverInterruptedChange } from './snapshots'
import { useWriteWorker } from './writeWorker'
import { finishSourceWritesForQuit, resetSourceWritesForTests, sourceWritesUnderWay } from './writesAtQuit'
import { copiesBeside, refusedAtQuit, until, writesAtQuitHarness } from '../../test/writesAtQuitHarness'

const { act, paths, titles, worker, marker, workspace, options, stallAfterFirstSwap } = writesAtQuitHarness()
let root: string, notes: string, bundle: string
beforeEach(() => ({ root, notes, bundle } = paths()))

it('a quit during a write waits for it: afterwards the change is fully landed, checked and committed', async () => {
  useWriteWorker(worker(), { workerData: stallAfterFirstSwap(1500) })
  const writing = act('retitle', { a: 'First', b: 'Second' })
  await until(() => existsSync(marker()))
  // Half swapped, with its change pending in the journal, when the quit begins.
  expect(interruptedSourceChanges(root)).toHaveLength(1)
  const ended: string[] = []
  const quitting = finishSourceWritesForQuit().then(() => { ended.push('quit') })
  expect(sourceWritesUnderWay()).toBe(1)
  const reply = await writing.finally(() => { ended.push('write') })
  await quitting
  // The quit finished only after the write it waited for.
  expect(ended).toEqual(['write', 'quit'])
  expect(reply).toMatchObject({ ok: true, changed: ['notes:n1', 'notes:n2'], change: expect.any(String) })
  expect(titles()).toEqual(['First', 'Second', 'Note 3'])
  // Committed: nothing is left pending for the next launch to put back, and no copy is left.
  expect(interruptedSourceChanges(root)).toEqual([])
  expect(copiesBeside(notes)).toEqual([])
  // Still undoable (on a later run of the app).
  resetSourceWritesForTests()
  await act('undo', { change: reply.change })
  expect(titles()).toEqual(['Note 1', 'Note 2', 'Note 3'])
})

it('a write asked for while the quit waits for another never runs', async () => {
  useWriteWorker(worker(), { workerData: stallAfterFirstSwap(1000) })
  const writing = act('retitle', { a: 'First', b: 'Second' })
  await until(() => existsSync(marker()))
  const quitting = finishSourceWritesForQuit()
  await expect(act('retitle', { a: 'Late', b: 'Too late' })).rejects.toMatchObject(refusedAtQuit)
  await writing
  await quitting
  expect(titles()).toEqual(['First', 'Second', 'Note 3'])
})

it('a process killed mid-write leaves its change pending, and the next launch puts it back', async () => {
  const child = spawn(process.execPath, [join(bundle, 'killed.cjs'), JSON.stringify({ worker: worker(), workerData: stallAfterFirstSwap(3_600_000),
    options: options('retitle', { a: 'Lost', b: 'Lost too' }) })], { stdio: 'ignore' })
  const exited = new Promise(r => child.once('exit', r))
  try {
    await until(() => existsSync(marker()))
    expect(titles()).toEqual(['Lost', 'Note 2', 'Note 3'])
  } finally { child.kill('SIGKILL') }
  await exited
  // The next launch (workspaceSources.ts recoverInterruptedWrites): put back, copies cleared.
  const pending = interruptedSourceChanges(root)
  expect(pending).toHaveLength(1)
  const outcome = await recoverInterruptedChange(workspace(), pending[0].change)
  removeLeftoverCopies(notes)
  expect(outcome).toMatchObject({ leftChanged: [] })
  expect(titles()).toEqual(['Note 1', 'Note 2', 'Note 3'])
  expect(copiesBeside(notes)).toEqual([])
  expect(interruptedSourceChanges(root)).toEqual([])
}, 60_000)
