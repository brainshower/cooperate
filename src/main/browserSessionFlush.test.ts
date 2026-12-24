import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type FakeJar = { flushStorageData: ReturnType<typeof vi.fn<() => void>>; cookies: { flushStore: ReturnType<typeof vi.fn<() => Promise<void>>> } }
const jars = vi.hoisted(() => new Map<string, FakeJar>())
const warn = vi.hoisted(() => vi.fn())
vi.mock('electron', () => {
  const session = {
    fromPartition: (partition: string) => {
      if (!jars.has(partition)) jars.set(partition, newJar())
      return jars.get(partition)!
    },
  }
  return { session, default: { session } }
})
vi.mock('./logger', () => ({ default: { info: () => {}, warn, error: () => {} } }))

const newJar = vi.hoisted(() => () => ({ flushStorageData: vi.fn<() => void>(), cookies: { flushStore: vi.fn<() => Promise<void>>(async () => {}) } }))
const { flushBrowserSessions } = await import('./browserSessionFlush')
/** The jar a test arranges before the flush runs. */
const seed = (partition: string): FakeJar => { const created = newJar(); jars.set(partition, created); return created }
const jar = (partition: string) => {
  const found = jars.get(partition)
  if (!found) throw new Error(`no jar ${partition}`)
  return found
}

describe('writing the browser jars before quit', () => {
  beforeEach(() => { jars.clear(); warn.mockClear() })
  afterEach(() => { vi.useRealTimers() })

  it('flushes the cookies and web storage of the human and the research jar', async () => {
    await flushBrowserSessions(800)
    for (const partition of ['persist:browser-shared', 'persist:browser-research']) {
      expect(jar(partition).cookies.flushStore).toHaveBeenCalledOnce()
      expect(jar(partition).flushStorageData).toHaveBeenCalledOnce()
    }
    expect(warn).not.toHaveBeenCalled()
  })

  it('still flushes the other jar, and resolves, when one jar fails', async () => {
    seed('persist:browser-shared').cookies.flushStore.mockRejectedValue(new Error('disk full'))
    await expect(flushBrowserSessions(800)).resolves.toBeUndefined()
    expect(jar('persist:browser-research').cookies.flushStore).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0][1])).toBe('persist:browser-shared')
  })

  it('gives up after the timeout when a jar never finishes, so the quit is not held', async () => {
    vi.useFakeTimers()
    seed('persist:browser-research').cookies.flushStore.mockReturnValue(new Promise(() => {}))
    let settled = false
    const done = flushBrowserSessions(800).then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(799)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(settled).toBe(true)
    expect(String(warn.mock.calls[0][0])).toContain('timed out')
  })
})
