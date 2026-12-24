// Unit tests for createWatchPool — the single @parcel/watcher-backed pool that
// all workspace-tree watching flows through. parcel's `subscribe` is injected
// (deps.subscribe) so every branch — event mapping, prefix fan-out, covering
// reuse, refcounted teardown, exclusion refresh, and error containment — is
// exercised deterministically on every CI OS without a real OS watcher.

import { describe, it, expect, vi, test } from 'vitest'
import path from 'path'
import fs from 'node:fs'
import { createWatchPool, buildIgnorePatterns, pathHasPrefix, type WatchPoolDeps } from './fileWatcher'
import { makeTestTemp } from '../../test/testTempFolder'

const ROOT = path.resolve('/work/repo')
const SRC = path.join(ROOT, 'src')
const flush = () => new Promise((r) => setImmediate(r))

interface FakeSub {
  root: string
  cb: (err: Error | null, events: Array<{ path: string; type: 'create' | 'update' | 'delete' }>) => void
  opts: { ignore?: string[] } | undefined
  unsubscribe: ReturnType<typeof vi.fn>
}

/** A fake parcel.subscribe: records each subscription and exposes a handle to
 *  drive events / errors at it. `deferred` keeps the subscribe promise pending
 *  until released, to test teardown that races subscription resolution. */
function fakeParcel(opts: { deferred?: boolean } = {}) {
  const subs: FakeSub[] = []
  const releases: Array<() => void> = []
  const subscribe = vi.fn((root: string, cb: FakeSub['cb'], o: FakeSub['opts']) => {
    const unsubscribe = vi.fn(async () => {})
    subs.push({ root, cb, opts: o, unsubscribe })
    if (!opts.deferred) return Promise.resolve({ unsubscribe })
    return new Promise<{ unsubscribe: typeof unsubscribe }>((resolve) => {
      releases.push(() => resolve({ unsubscribe }))
    })
  }) as unknown as NonNullable<WatchPoolDeps['subscribe']>
  return {
    subscribe,
    subs,
    fire: (i: number, events: Parameters<FakeSub['cb']>[1]) => subs[i].cb(null, events),
    fireError: (i: number, err: Error) => subs[i].cb(err, []),
    release: (i: number) => releases[i]?.(),
  }
}

describe('createWatchPool — event delivery', () => {
  it('maps native canonical paths back to a symlinked subscription root', async () => {
    const temp = makeTestTemp('watch-alias-')
    const real = path.join(temp, 'real')
    const alias = path.join(temp, 'alias')
    fs.mkdirSync(real); fs.symlinkSync(real, alias, 'dir')
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const events: string[] = []
    try {
      pool.subscribe(alias, file => events.push(file))
      fake.fire(0, [{ path: path.join(fs.realpathSync.native(real), 'changed.md'), type: 'create' }])
      expect(events).toStrictEqual([path.join(alias, 'changed.md')])
    } finally { await pool.closeAll(); fs.rmSync(temp, { recursive: true, force: true }) }
  })
  it('delivers parcel create/update/delete verbatim with the absolute path', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const events: Array<[string, string]> = []
    pool.subscribe(ROOT, (p, t) => events.push([t, p]))

    const a = path.join(ROOT, 'a.ts')
    const b = path.join(ROOT, 'b.ts')
    fake.fire(0, [
      { path: a, type: 'create' },
      { path: a, type: 'update' },
      { path: b, type: 'delete' },
    ])
    await flush()

    expect(events).toStrictEqual([
      ['create', a],
      ['update', a],
      ['delete', b],
    ])
  })

  it('drops an event whose path IS the watch root (no real consumer)', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const onChange = vi.fn()
    pool.subscribe(ROOT, onChange)

    fake.fire(0, [{ path: ROOT, type: 'create' }])
    await flush()

    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('createWatchPool — covering-root sharing + prefix fan-out', () => {
  it('shares ONE parcel subscription for nested subscribers and filters by prefix', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const rootEvents: string[] = []
    const nestedEvents: string[] = []

    pool.subscribe(ROOT, (p) => rootEvents.push(p))
    pool.subscribe(SRC, (p) => nestedEvents.push(p))

    // Only one OS watcher opened (the nested subscribe reused the root tree).
    expect(fake.subscribe).toHaveBeenCalledTimes(1)

    const inSrc = path.join(SRC, 'a.ts')
    const atRootChild = path.join(ROOT, 'README.md')
    fake.fire(0, [
      { path: inSrc, type: 'update' },
      { path: atRootChild, type: 'update' },
    ])
    await flush()

    expect(rootEvents).toStrictEqual([inSrc, atRootChild])
    expect(nestedEvents).toStrictEqual([inSrc]) // README is outside SRC → filtered
  })

  it('opens a separate watcher when a later subscribe is NOT covered', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const other = path.resolve('/work/other')
    pool.subscribe(ROOT, () => {})
    pool.subscribe(other, () => {})
    expect(fake.subscribe).toHaveBeenCalledTimes(2)
  })

  it('does NOT reuse a covering tree whose ignore globs prune the prefix (hidden dir)', async () => {
    // A subscriber under `.cooperate/` must not attach to the workspace-root tree:
    // that tree's native `**/.*/**` ignore prunes everything below `.cooperate`, so
    // the subscriber would silently never receive an event (the extension
    // storage regression). It gets its own tree rooted at the prefix instead.
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const cateDir = path.join(ROOT, '.cooperate', 'extensions', 'cate.test')
    const events: string[] = []

    pool.subscribe(ROOT, () => {})
    pool.subscribe(cateDir, (p) => events.push(p))

    expect(fake.subscribe).toHaveBeenCalledTimes(2)
    expect(fake.subs[1].root).toBe(cateDir)

    const storageFile = path.join(cateDir, 'storage.json')
    fake.fire(1, [{ path: storageFile, type: 'update' }])
    await flush()
    expect(events).toStrictEqual([storageFile])
  })

  it('does NOT reuse a covering tree whose ignore globs prune the prefix (exclusion)', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => ['node_modules'], undefined, { subscribe: fake.subscribe })
    const excludedDir = path.join(ROOT, 'node_modules', 'pkg')
    pool.subscribe(ROOT, () => {})
    pool.subscribe(excludedDir, () => {})
    expect(fake.subscribe).toHaveBeenCalledTimes(2)
    expect(fake.subs[1].root).toBe(excludedDir)
  })
})

describe('createWatchPool — refcounted teardown', () => {
  it('keeps the subscription alive until the LAST subscriber leaves', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const stopRoot = pool.subscribe(ROOT, () => {})
    const stopNested = pool.subscribe(SRC, () => {})
    await flush() // let subscribe resolve so the handle is held

    stopNested()
    expect(fake.subs[0].unsubscribe).not.toHaveBeenCalled()

    stopRoot()
    expect(fake.subs[0].unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('stops delivering to a subscriber the instant it unsubscribes', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const onChange = vi.fn()
    const stop = pool.subscribe(ROOT, onChange)
    stop()
    fake.fire(0, [{ path: path.join(ROOT, 'late.ts'), type: 'update' }])
    await flush()
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('createWatchPool — error containment', () => {
  it('reports a callback error, drops the tree, and lets the next subscribe recreate it', async () => {
    const fake = fakeParcel()
    const onError = vi.fn()
    const pool = createWatchPool(() => [], onError, { subscribe: fake.subscribe })
    const active = vi.fn()
    const unsubscribed = vi.fn()
    pool.subscribe(ROOT, () => {}, active)
    const unsubscribe = pool.subscribe(ROOT, () => {}, unsubscribed)
    unsubscribe()
    await flush()

    const boom = Object.assign(new Error('too many open files'), { code: 'EMFILE' })
    expect(() => fake.fireError(0, boom)).not.toThrow()
    expect(onError).toHaveBeenCalledWith(ROOT, boom)
    expect(active).toHaveBeenCalledWith(boom)
    expect(unsubscribed).not.toHaveBeenCalled()
    expect(fake.subs[0].unsubscribe).toHaveBeenCalledTimes(1)

    // A fresh subscribe opens a brand-new watcher (the broken one was dropped).
    pool.subscribe(ROOT, () => {})
    expect(fake.subscribe).toHaveBeenCalledTimes(2)
  })

  it('T-U-040 T-U-041 resubscribes after FSEvents drops events instead of silently losing the subscribers', async () => {
    const fake = fakeParcel()
    const onError = vi.fn()
    const pool = createWatchPool(() => [], onError, { subscribe: fake.subscribe })
    const seen: string[] = []
    pool.subscribe(ROOT, (file) => { seen.push(file) })
    await flush()

    fake.fireError(0, new Error('Events were dropped by the FSEvents client. File system must be re-scanned.'))
    await flush()
    expect(onError).not.toHaveBeenCalled()
    expect(fake.subscribe).toHaveBeenCalledTimes(2)
    expect(fake.subs[0].unsubscribe).toHaveBeenCalledTimes(1)

    fake.fire(1, [{ path: `${ROOT}/after-drop.txt`, type: 'create' }])
    expect(seen).toStrictEqual([`${ROOT}/after-drop.txt`])
  })

  it('contains a rejected subscribe (e.g. EMFILE at creation) as an onError, not a throw', async () => {
    const onError = vi.fn()
    const err = Object.assign(new Error('EMFILE'), { code: 'EMFILE' })
    const subscribe = vi.fn(() => Promise.reject(err)) as unknown as NonNullable<WatchPoolDeps['subscribe']>
    const pool = createWatchPool(() => [], onError, { subscribe })
    pool.subscribe(ROOT, () => {})
    await flush()
    expect(onError).toHaveBeenCalledWith(ROOT, err)
  })
})

describe('createWatchPool — teardown racing subscription resolution', () => {
  it('unsubscribes the parcel handle even when close beats the subscribe promise', async () => {
    const fake = fakeParcel({ deferred: true })
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const stop = pool.subscribe(ROOT, () => {})

    stop() // tear down BEFORE the subscribe promise resolves
    fake.release(0) // now the handle resolves
    await flush()

    // The late-resolved handle must be unsubscribed, not leaked.
    expect(fake.subs[0].unsubscribe).toHaveBeenCalledTimes(1)
  })
})

describe('createWatchPool — closeAll', () => {
  it('unsubscribes every tree and drops any late events', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const onRoot = vi.fn()
    pool.subscribe(ROOT, onRoot)
    pool.subscribe(path.resolve('/work/other'), () => {})
    await flush()

    await pool.closeAll()

    expect(fake.subs[0].unsubscribe).toHaveBeenCalledTimes(1)
    expect(fake.subs[1].unsubscribe).toHaveBeenCalledTimes(1)

    // A straggler event from a backend that fires after closeAll is ignored.
    fake.fire(0, [{ path: path.join(ROOT, 'late.ts'), type: 'update' }])
    await flush()
    expect(onRoot).not.toHaveBeenCalled()
  })
})

describe('createWatchPool — refresh (exclusion change)', () => {
  it('re-subscribes each tree with the CURRENT exclusions and unsubscribes the old', async () => {
    const fake = fakeParcel()
    let exclusions: string[] = []
    const pool = createWatchPool(() => exclusions, undefined, { subscribe: fake.subscribe })
    pool.subscribe(ROOT, () => {})
    await flush()
    expect(fake.subs[0].opts?.ignore).not.toContain('**/node_modules')

    exclusions = ['node_modules']
    await pool.refresh()
    await flush()

    expect(fake.subscribe).toHaveBeenCalledTimes(2)
    expect(fake.subs[1].opts?.ignore).toContain('**/node_modules')
    expect(fake.subs[0].unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('ignores events from the superseded (old) subscription after a refresh', async () => {
    const fake = fakeParcel()
    const pool = createWatchPool(() => [], undefined, { subscribe: fake.subscribe })
    const onChange = vi.fn()
    pool.subscribe(ROOT, onChange)
    await flush()

    await pool.refresh()
    await flush()

    // The OLD callback (subs[0]) is now stale; its events must be dropped.
    fake.fire(0, [{ path: path.join(ROOT, 'stale.ts'), type: 'update' }])
    // The NEW callback (subs[1]) is live.
    fake.fire(1, [{ path: path.join(ROOT, 'fresh.ts'), type: 'update' }])
    await flush()

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(path.join(ROOT, 'fresh.ts'), 'update')
  })
})

describe(buildIgnorePatterns, () => {
  it('always prunes hidden-directory CONTENTS while leaving the basis for hidden files', () => {
    expect(buildIgnorePatterns([])).toStrictEqual(['**/.*/**'])
  })

  it('emits both the name and its subtree glob for each exclusion', () => {
    expect(buildIgnorePatterns(['node_modules', '.git'])).toStrictEqual([
      '**/.*/**',
      '**/node_modules',
      '**/node_modules/**',
      '**/.git',
      '**/.git/**',
    ])
  })
})

describe(pathHasPrefix, () => {
  it('matches a path equal to or beneath the prefix, not a sibling sharing a name stem', () => {
    expect(pathHasPrefix('/a/b', '/a/b')).toBe(true)
    expect(pathHasPrefix('/a/b/c', '/a/b')).toBe(true)
    expect(pathHasPrefix('/a/bcd', '/a/b')).toBe(false)
    expect(pathHasPrefix('/a', '/a/b')).toBe(false)
  })
})

test('T-U-041 agent history watches hidden directories but still prunes git and configured globs', async () => {
  const subscribe = vi.fn(async () => ({ unsubscribe: vi.fn(async () => {}) }))
  const pool = createWatchPool(() => ['generated-*'], undefined, { subscribe, includeHidden: true })
  const off = pool.subscribe('/work', () => {})
  expect(subscribe).toHaveBeenCalledWith('/work', expect.any(Function), { ignore: ['**/.git/**', '**/generated-*', '**/generated-*/**'] })
  off(); await pool.closeAll()
})

test('phase17 T-U-025 each watched root gets its own ignore patterns',async()=>{
 const fake=fakeParcel(), first=path.resolve('/workspace-a'),second=path.resolve('/workspace-b')
 const byRoot=new Map([[first,['private']],[second,['build']]])
 const pool=createWatchPool(root=>byRoot.get(root)??[],undefined,{subscribe:fake.subscribe})
 try{
  pool.subscribe(first,()=>{});pool.subscribe(second,()=>{});await flush()
  expect(fake.subs.find(sub=>sub.root===first)?.opts?.ignore).toContain('**/private/**')
  expect(fake.subs.find(sub=>sub.root===first)?.opts?.ignore).not.toContain('**/build/**')
  expect(fake.subs.find(sub=>sub.root===second)?.opts?.ignore).toContain('**/build/**')
  expect(fake.subs.find(sub=>sub.root===second)?.opts?.ignore).not.toContain('**/private/**')
 }finally{await pool.closeAll()}
})
