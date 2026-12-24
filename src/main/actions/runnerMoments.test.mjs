// How the runner groups its reads into moments, and what it does when the write worker stops (phase 22
// §7.4). Every source here is a made-up engine that writes down what it's asked.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAction } from './runner'
import { Buffer } from 'node:buffer'
import { SourceChange } from '../sources/snapshots'
import { SourceWriteStopped } from '../sources/safeWrite'
import { SourceError, sourceText } from '../sources/fileSafety'

let dir, file, other, workspace, written
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'runner-moments-')))
  file = join(dir, 'people.csv'); other = join(dir, 'calls.csv')
  for (const path of [file, other]) writeFileSync(path, 'old')
  written = []
  workspace = { workspaceRoot: dir, itemId: 'item', itemFolder: join(dir, 'item'), by: { kind: 'user', through: 'crm' }, sourceWritten: entry => written.push(entry),
    bindings: { people: { entryId: 'entry-people', path: file, access: 'read-write' }, calls: { entryId: 'entry-calls', path: other, access: 'read-write' } } }
})
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })

const extension = (plan, uses = ['people']) => ({ schema: { id: 'crm', actions: { go: { access: 'write', uses } } }, code: { go: () => ({ plan }) } })
const go = (plan, sources, opts = {}) => runAction(extension(plan, Object.keys(sources)), 'go', {}, sources, opts)
const step = [{ op: 'set', id: 'x' }]
/** An engine whose snapshot is "changed" once it's committed; `log` is what it was asked, in order. */
function engine(log, { moment, commit, restore, target, check } = {}) {
  let landed = false
  return {
    spec: () => ({ target }),
    read: () => [],
    snapshot() { log.push('snapshot'); return landed ? { x: 'new' } : { x: 'old' } },
    check() { log.push('check'); return check?.(landed) ?? [] },
    ...(moment !== null && { moment: moment ?? (on => { log.push(on ? 'moment' : 'end') }) }),
    async prepare(_, { verify }) {
      log.push('prepare'); await verify({ x: 'new' }, ['x'])
      return { discard() { log.push('discard') }, async commit(beforeSwap) {
        log.push('commit')
        await commit?.(beforeSwap)
        beforeSwap?.(target, { bytes: Buffer.from('old'), fp: 'f' }, 'a')
        landed = true
        return { changed: ['x'], restore: async () => { log.push('restore'); await restore?.(); landed = false } }
      } }
    },
  }
}

it('the reads between the action and the swap are one moment, and those after the swap another, each ended once', async () => {
  const log = []
  await expect(go({ people: step }, { people: engine(log) })).resolves.toMatchObject({ ok: true, changed: ['people:x'] })
  expect(log).toEqual(['snapshot', 'moment', 'snapshot', 'snapshot', 'check', 'prepare', 'end', 'commit', 'moment', 'snapshot', 'check', 'end'])
})
it('a refused plan, a dry run and a landed check that fails all end their moment', async () => {
  let log = []
  await expect(go('no plan', { people: engine(log) })).rejects.toMatchObject({ code: 'invalid-plan' })
  expect(log).toEqual(['snapshot', 'moment', 'snapshot', 'end'])
  log = []
  await go({ people: step }, { people: engine(log) }, { dryRun: true })
  expect(log).toEqual(['snapshot', 'moment', 'snapshot', 'snapshot', 'check', 'prepare', 'end', 'discard'])
  log = []
  await expect(go({ people: step }, { people: engine(log, { check: landed => landed ? [{ id: 'x', problem: 'new' }] : [] }) })).rejects.toMatchObject({ code: 'contract' })
  expect(log.slice(-4)).toEqual(['snapshot', 'check', 'end', 'restore'])
})
it('an engine without moments is read as usual, and one that is gone when its moment ends changes nothing', async () => {
  const log = []
  await expect(go({ people: step }, { people: engine(log, { moment: null }) })).resolves.toMatchObject({ ok: true })
  await expect(go({ people: step }, { people: engine(log, { moment: 'not one' }) })).resolves.toMatchObject({ ok: true })
  await expect(go({ people: step }, { people: engine(log, { moment: on => { if (!on) throw new Error('gone') } }) })).resolves.toMatchObject({ ok: true, changed: ['people:x'] })
})

const journal = () => {
  vi.spyOn(SourceChange.prototype, 'probe').mockResolvedValue(undefined)
  vi.spyOn(SourceChange.prototype, 'beforeSwap').mockReturnValue(() => {})
  vi.spyOn(SourceChange.prototype, 'finish').mockResolvedValue('ch_0')
  vi.spyOn(SourceChange.prototype, 'prune').mockReturnValue(undefined)
  vi.spyOn(SourceChange.prototype, 'discard').mockReturnValue(undefined)
  vi.spyOn(SourceChange.prototype, 'recorded').mockReturnValue(true)
  return vi.spyOn(SourceChange.prototype, 'settle').mockReturnValue([])
}
const stopped = () => new SourceWriteStopped('write-failed', 'the worker stopped')

it('the watcher hears of each swap by its file, as it lands and as it is put back', async () => {
  journal()
  await go({ people: step }, { people: engine([], { target: file }) }, { workspace })
  expect(written).toEqual(['entry-people'])
  written.length = 0
  const calls = engine([], { target: other, commit: () => { throw new SourceError('contract', 'refused') } })
  await expect(go({ people: step, calls: step }, { people: engine([], { target: file }), calls }, { workspace })).rejects.toMatchObject({ code: 'contract', details: { putBack: ['people'], notPutBack: [] } })
  expect(written).toEqual(['entry-people', 'entry-people'])
})
it('a worker that stops part way through a swap: what the journal recorded is put back from it', async () => {
  const settle = journal()
  const people = engine([], { target: file, commit: beforeSwap => { beforeSwap(file, { bytes: Buffer.from('old'), fp: 'f' }, 'a'); throw stopped() } })
  await expect(go({ people: step }, { people }, { workspace })).rejects.toMatchObject({ code: 'write-failed', details: { putBack: ['people'], notPutBack: [] } })
  expect(settle).toHaveBeenCalledExactlyOnceWith(new Set(['people']))
})
it('a worker that stops before the journal recorded anything left nothing to put back', async () => {
  const settle = journal()
  const error = await go({ people: step }, { people: engine([], { target: file, commit: () => { throw stopped() } }) }, { workspace }).catch(e => e)
  expect(error).toMatchObject({ code: 'write-failed' })
  expect(error.details).toBeUndefined()
  // Nothing of it landed: whatever its file holds is compared with the journal all the same.
  expect(settle).toHaveBeenCalledExactlyOnceWith(new Set())
})
it.each([
  ['the worker stopped since: the journal puts it back', stopped, true, true, [], ['people'], []],
  ['another failure: the journal puts it back too', () => new SourceError('write-failed', 'no room'), true, true, [], ['people'], []],
  ['and the journal can\'t either: it is named as not put back', () => new SourceError('changed-since', 'edited since'), true, true, ['people'], [], ['people']],
  ['and the journal holds nothing of it: it is named as not put back', () => new SourceError('changed-since', 'edited since'), true, false, [], [], ['people']],
  ['the worker stopped and there is no journal: it is named as not put back', stopped, false, true, [], [], ['people']],
])('putting a swap back fails, %s', async (_, failure, inWorkspace, recorded, left, putBack, notPutBack) => {
  const settle = journal()
  settle.mockReturnValue(left)
  SourceChange.prototype.recorded.mockReturnValue(recorded)
  const people = engine([], { target: file, restore: () => { throw failure() } })
  const other_ = engine([], { target: other, commit: () => { throw new SourceError('contract', 'refused') } })
  await expect(go({ people: step, calls: step }, { people, calls: other_ }, inWorkspace ? { workspace } : {})).rejects.toMatchObject({ code: 'contract', details: { putBack, notPutBack } })
  if (inWorkspace) expect(settle).toHaveBeenCalledExactlyOnceWith(new Set(['people']))
  else expect(settle).not.toHaveBeenCalled()
})
it('a file its engine says it never wrote, and that the journal can\'t put back, is named too', async () => {
  journal().mockReturnValue(['people'])
  const people = engine([], { target: file, commit: () => { throw new SourceError('write-failed', 'no') } })
  const error = await go({ people: step }, { people }, { workspace }).catch(e => e)
  expect(error).toMatchObject({ code: 'write-failed', details: { putBack: [], notPutBack: ['people'] } })
  expect(error.message).toBe('no ' + sourceText({ key: 'sources:actions.couldNotRestore', params: { sources: 'people' } }))
})
it('a change whose journal can\'t be opened again stays whole, every source named, none put back', async () => {
  const settle = journal()
  vi.spyOn(SourceChange.prototype, 'reopen').mockReturnValue(false)
  SourceChange.prototype.finish.mockRejectedValue(new SourceError('write-failed', 'no'))
  const restores = []
  const people = engine([], { target: file, restore: () => { restores.push('people') } })
  await expect(go({ people: step }, { people }, { workspace })).rejects.toMatchObject({ code: 'write-failed', details: { putBack: [], notPutBack: ['people'] } })
  expect(restores).toEqual([])
  expect(settle).not.toHaveBeenCalled()
})
