import path from 'path'
import { afterEach, beforeEach, describe, expect, test, vi, it } from 'vitest'
import { addAllowedRoot, removeAllowedRoot } from '../../main/ipc/pathValidation'

// The dedup / refcount / rebuild / error-containment logic lives in the shared
// watch pool (fileWatcher.ts) and is unit-tested there. Here we mock that
// boundary and verify only that buildDaemonRuntime DELEGATES to it correctly:
// the watch root is authoritative-validated, events flow through, and a live
// exclusion change rebuilds via the pool.

const ROOT = path.resolve('/repo')
const SRC = path.join(ROOT, 'src')

interface FakePool {
  getExclusions: (root?: string) => Iterable<string>
  subscribe: ReturnType<typeof vi.fn>
  refresh: ReturnType<typeof vi.fn>
  closeAll: ReturnType<typeof vi.fn>
  captured: Array<{ prefix: string; onChange: (p: string, t: string) => void; unsub: ReturnType<typeof vi.fn> }>
}

const mockState = vi.hoisted(() => ({ pools: [] as unknown[] }))

vi.mock('./fileWatcher', () => ({
  createWatchPool: (getExclusions: (root?: string) => Iterable<string>) => {
    const captured: FakePool['captured'] = []
    const pool: FakePool = {
      getExclusions,
      captured,
      subscribe: vi.fn((prefix: string, onChange: (p: string, t: string) => void) => {
        const unsub = vi.fn()
        captured.push({ prefix, onChange, unsub })
        return unsub
      }),
      refresh: vi.fn(async () => {}),
      closeAll: vi.fn(async () => {}),
    }
    mockState.pools.push(pool)
    return pool
  },
}))

const { buildDaemonRuntime } = await import('./index')

function lastPool(): FakePool {
  return mockState.pools[mockState.pools.length - 1] as FakePool
}

describe('daemon runtime watch delegation', () => {
  beforeEach(() => {
    mockState.pools.length = 0
    addAllowedRoot(ROOT, 'srv_test')
  })
  afterEach(() => {
    removeAllowedRoot(ROOT, 'srv_test')
  })

  it('file.watch subscribes the validated root and forwards events verbatim', () => {
    const runtime = buildDaemonRuntime({ id: 'srv_test', rgPath: '/rg' }).runtime
    const events: Array<[string, string]> = []
    const unsub = runtime.file.watch(SRC, (p, t) => events.push([p, t]), { scopeId: 'srv_test' })

    const pool = lastPool()
    expect(pool.subscribe).toHaveBeenCalledTimes(1)
    // The prefix handed to the pool is the authoritative-validated path.
    expect(pool.captured[0].prefix).toBe(SRC)

    const file = path.join(SRC, 'a.ts')
    pool.captured[0].onChange(file, 'create')
    expect(events).toStrictEqual([[file, 'create']])

    expect(typeof unsub).toBe('function')
  })

  it('phase17 T-U-024 setExclusions changes only its root and refreshes the live watcher', async () => {
    const runtime = buildDaemonRuntime({ id: 'srv_test', rgPath: '/rg' }).runtime
    const pool = lastPool()

    expect([...pool.getExclusions('/repo')]).toContain('node_modules')

    await runtime.setExclusions('/repo', ['project-private'])

    expect([...pool.getExclusions('/repo')]).toStrictEqual(['project-private'])
    expect([...pool.getExclusions('/other')]).not.toContain('project-private')
    expect(pool.refresh).toHaveBeenCalledTimes(1)
  })
})

test('T-U-041 history watch forwards a hidden-directory event through the daemon capability', () => {
  addAllowedRoot(ROOT, 'srv_history')
  try {
    const before = mockState.pools.length
    const runtime = buildDaemonRuntime({ id: 'srv_history', rgPath: '/rg' }).runtime
    const events: Array<[string, string]> = []
    const off = runtime.file.watch(ROOT, (p, kind) => events.push([p, kind]), { scopeId: 'srv_history', includeHidden: true })
    const historyPool = mockState.pools[before] as FakePool
    const normalPool = mockState.pools[before + 1] as FakePool
    expect(historyPool.subscribe).toHaveBeenCalledOnce()
    expect(normalPool.subscribe).not.toHaveBeenCalled()
    const changed = path.join(ROOT, '.github/workflows/test.yml')
    historyPool.captured[0].onChange(changed, 'create')
    expect(events).toStrictEqual([[changed, 'create']])
    off(); expect(historyPool.captured[0].unsub).toHaveBeenCalledOnce()
  } finally { removeAllowedRoot(ROOT, 'srv_history') }
})
