import { basename } from 'node:path'
import { SourceError, target } from './fileSafety'

// Use the resolved filename across workspaces. The inode changes at each swap.
// Hard-linked sources cannot be written through either name.
type Waiter = () => void
const holds = new Map<string, Set<Waiter>>()

function acquire(path: string, deadline: number, waiting?: (path: string) => void): Promise<void> {
  const queue = holds.get(path)
  if (!queue) {
    holds.set(path, new Set())
    return Promise.resolve()
  }
  waiting?.(path)
  const busy = () => new SourceError('busy', { key: 'sources:hold.busy', params: { file: basename(path) } })
  const remaining = deadline - performance.now()
  if (remaining <= 0) return Promise.reject(busy())
  return new Promise((resolve, reject) => {
    const grant = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      queue.delete(grant)
      reject(busy())
    }, Math.ceil(remaining))
    queue.add(grant)
  })
}

function release(path: string): void {
  const queue = holds.get(path)!
  const next = queue.values().next()
  if (next.done) {
    holds.delete(path)
  } else {
    queue.delete(next.value)
    next.value()
  }
}

export async function withSourceHolds<T>(
  paths: readonly string[],
  run: () => Promise<T>,
  { waitMs = 30_000, waiting }: { waitMs?: number; waiting?: (path: string) => void } = {},
): Promise<T> {
  const ordered = [...new Set(paths.map(target))].sort()
  const acquired: string[] = []
  const deadline = performance.now() + waitMs
  try {
    for (const path of ordered) {
      await acquire(path, deadline, waiting)
      acquired.push(path)
    }
    // The caller prepares fresh copies on each attempt and rolls back before
    // propagating a changed-since from the fingerprint check.
    for (let retries = 0; ; retries++) {
      try {
        return await run()
      } catch (error) {
        if (!(error instanceof SourceError) || error.code !== 'changed-since' || retries === 3) throw error
      }
    }
  } finally {
    for (const path of acquired.reverse()) release(path)
  }
}
