import { useEffect, useState } from 'react'
import { formatLocator, isLocatorUnderRoot, layoutFilePath, parseLocator } from '../../shared/runtimeLocator'
import type { ItemModifiedTimeTarget } from '../../shared/types'
import { watchFsRoot } from '../lib/fs/fsWatchManager'
import { awaitWorkspaceSync } from '../lib/workspace/workspaceSync'

export interface ItemTimeRow {
  row: string
  target: ItemModifiedTimeTarget
}

const EMPTY_TIMES: ReadonlyMap<string, number> = new Map()

/** Fetch in batches when the set of displayed rows changes, and refresh only
 * the rows owning a changed path. Hidden scratch storage needs its own watch. */
export function useItemModifiedTimes(
  root: string, workspaceId: string, rows: ItemTimeRow[], enabled: boolean, reload: number,
): ReadonlyMap<string, number> {
  const requests = JSON.stringify(enabled ? rows : [])
  const scope = JSON.stringify([root, workspaceId])
  const [result, setResult] = useState<{ scope: string; times: ReadonlyMap<string, number> }>()

  useEffect(() => {
    if (!enabled) { setResult(undefined); return }
    const api = window.electronAPI
    const entries: ItemTimeRow[] = JSON.parse(requests)
    if (!api?.fsItemModifiedTimes || !root || entries.length === 0) return
    const byRow = new Map(entries.map(entry => [entry.row, entry.target]))
    const pending = new Set(byRow.keys())
    let active = true
    let reading = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const refresh = async () => {
      if (reading || !active) return
      reading = true
      try {
        await awaitWorkspaceSync()
        while (active && pending.size) {
          const batch = [...pending].slice(0, 32)
          for (const row of batch) pending.delete(row)
          const times = await api.fsItemModifiedTimes(root, batch.map(row => byRow.get(row)!), workspaceId)
          if (!active) return
          const fresh = batch.flatMap((row, i) => pending.has(row) ? [] : [{ row, time: times[i] }])
          setResult(previous => {
            if (!active) return previous
            const next = new Map(previous?.scope === scope ? previous.times : undefined)
            for (const { row, time } of fresh) {
              if (typeof time === 'number' && Number.isFinite(time)) next.set(row, time)
              else next.delete(row)
            }
            return { scope, times: next }
          })
        }
      } catch {
        // A runtime can disappear while a batch is in flight. The next watch,
        // catalog change or manual refresh can retry the requested rows.
        if (active) setResult({ scope, times: EMPTY_TIMES })
      } finally {
        reading = false
      }
    }

    const changed = ({ path }: { path: string }) => {
      for (const row of byRow.keys()) {
        if (isLocatorUnderRoot(path, row) || isLocatorUnderRoot(row, path)) pending.add(row)
      }
      if (pending.size === 0) return
      clearTimeout(timer)
      timer = setTimeout(() => { void refresh() }, 150)
    }

    const watchRoots = new Set([root])
    const locator = parseLocator(root)
    for (const { row } of entries) {
      const parts = layoutFilePath(row, root).replace(/\\/g, '/').split('/')
      const hidden = parts.findLastIndex(part => part.startsWith('.') && part.length > 1)
      if (hidden >= 0) {
        const path = locator.path.replace(/[\\/]+$/, '') + '/' + parts.slice(0, hidden + 1).join('/')
        watchRoots.add(formatLocator({ ...locator, path }))
      }
    }
    const stops = [...watchRoots].map(path => watchFsRoot(path, changed, workspaceId))
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
      for (const stop of stops) stop()
    }
  }, [enabled, root, workspaceId, requests, scope, reload])

  return enabled && result?.scope === scope ? result.times : EMPTY_TIMES
}
