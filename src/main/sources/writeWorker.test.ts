// The write worker (writeWorker.ts, writeJobs.ts, sourceWriteWorker.ts): a write action's xlsx,
// CSV and Markdown-folder sources are written off the main thread, while the file holds, the
// change's journal and the checks of what was planned stay on it. The quick cases run in
// `npm test`; workers that stop or stall, overlapping writes and a 100,000-row workbook are in
// writeWorkerStalls.test.ts, in the engine lane (scripts/engineTests.mjs). With the cases whose
// worker exits mid-write, the everyday run ended on a Vitest "Channel closed" error (cause not
// found); without them it passes.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, test } from 'vitest'
import { writeLease } from './writeWorker'
import { copiesBeside, csvContract, ctx, PEOPLE, schema, writeWorkerHarness } from '../../test/writeWorkerHarness'

const { act, paths } = writeWorkerHarness()
let root: string, people: string
beforeEach(() => ({ root, people } = paths()))

test('three writes asked for back to back land in that order, each on top of the one before', async () => {
  const done = await Promise.all(['a', 'b', 'c'].map(letter => act('append', { letter })))
  expect(readFileSync(people, 'utf8')).toBe('Id,Name\r\none,Firstabc\r\ntwo,Second\r\n')
  // Each is its own change, and each undoes only itself, the last first.
  expect(new Set(done.map(reply => reply.change)).size).toBe(3)
  await act('undo', { change: done[2].change })
  expect(readFileSync(people, 'utf8')).toContain('one,Firstab\r\n')
  expect(copiesBeside(root)).toStrictEqual([])
})

test('a file changed after the action read it is refused before its swap, as on the main thread', async () => {
  const lease = writeLease()!
  try {
    const engine = lease.open({ path: people, source: schema.sources.people as never, contract: csvContract }, { rows: false }) as never as {
      read(): Promise<unknown[]>; prepare(steps: unknown, opts: unknown): Promise<unknown> }
    await engine.read()
    writeFileSync(people, PEOPLE.replace('Second', 'Changed outside'))
    await expect(engine.prepare([{ op: 'set', id: 'one', fields: { name: 'Mine' } }], { verify() {}, plan: {}, today: ctx.today })).rejects.toMatchObject({ code: 'changed-since' })
  } finally { lease.release() }
  expect(readFileSync(people, 'utf8')).toContain('Changed outside')
  expect(copiesBeside(root)).toStrictEqual([])
})

test('a failed check on the main thread reaches the runner as that same error, and nothing is written', async () => {
  // The plan names one record but the copy changes another: the runner's verify refuses it.
  writeFileSync(join(root, 'actions.mjs'), `export default { async rename() { return { plan: { people: [{ op: 'set', id: 'one', fields: { id: 'two' } }] } } } }`)
  await expect(act('rename', { id: 'one', name: 'x' })).rejects.toMatchObject({ code: expect.stringMatching(/check-failed|contract|duplicate/) })
  expect(readFileSync(people, 'utf8')).toBe(PEOPLE)
  expect(copiesBeside(root)).toStrictEqual([])
})
