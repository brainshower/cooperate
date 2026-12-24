import { englishT } from '../../shared/i18n'
import { watch, type FSWatcher } from 'chokidar'
import { BoardError } from './errors'
import type { AppKey } from '../../shared/i18n'

// The label names the store in log lines; the closing refusal can reach the screen.
const KINDS: Record<'board' | 'map', { label: string; closing: AppKey }> = {
  board: { label: englishT('main:workItemType.board'), closing: 'boards:errors.board.closing' },
  map: { label: englishT('main:workItemType.map'), closing: 'boards:errors.map.closing' },
}

/** Shared watcher, publication and draining-close mechanics; persistence is tool policy. */
export function createStoreLifecycle(kind: 'board' | 'map', logger: Pick<Console, 'error'>) {
  const { label, closing: closingKey } = KINDS[kind]
  const listeners = new Set<() => void>(); const pending = new Set<Promise<unknown>>()
  let closing = false; let closed = false; let closePromise: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined; let watcher: FSWatcher | undefined
  function managed<Args extends unknown[], Result>(run: (...args: Args) => Promise<Result>) {
    return (...args: Args): Promise<Result> => {
      if (closing) return Promise.reject(new BoardError('bad-args', { key: closingKey }))
      const work = run(...args); pending.add(work)
      void work.then(() => pending.delete(work), () => pending.delete(work))
      return work
    }
  }
  return {
    managed, isClosed: () => closed,
    emit() { if (!closed) for (const listener of listeners) { try { listener() } catch (error) { logger.error(`${label} subscriber failed`, error) } } },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async startWatcher(folder: string, depth: number, accepts: (file: string) => boolean, reload: () => Promise<unknown>) {
      watcher = watch(folder, { ignoreInitial: true, depth, followSymlinks: false, ignored: file => file.includes('.history') || file.includes('.corrupt-') || file.endsWith('.tmp') })
      watcher.on('all', (_event, file) => {
        if (closing || !accepts(file)) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => { void reload().catch(error => logger.error(`${label} watcher reload failed`, error)) }, 150)
      })
      watcher.on('error', error => logger.error(`${label} watcher failed`, error))
      await new Promise<void>(resolve => watcher!.once('ready', resolve))
    },
    close() {
      if (!closePromise) {
        closing = true
        if (timer) clearTimeout(timer)
        closePromise = (async () => { await Promise.allSettled([...pending]); closed = true; await watcher?.close(); listeners.clear() })()
      }
      return closePromise
    },
  }
}
