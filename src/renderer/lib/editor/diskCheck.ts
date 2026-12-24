// =============================================================================
// diskCheck — a second way an open editor learns its file changed on disk.
//
// The first is the folder watch (useFileSync's watchFsRoot), which rests on the
// OS's file events. On macOS those come from fseventsd, and while it is busy (seen
// at 100% CPU on the server Mac while the two-Mac round's failure was reproduced,
// 2026-12-12) a change reaches the watch many seconds late. So the
// editor also looks at its own file every couple of seconds: one stat, nothing
// read unless the stamp (size and modified time) moved. A change it finds goes to
// the same handler a watch event does, so every rule for an outside change (the
// own-save echo, unsaved edits, a delete, a file made again) applies unchanged.
// It goes through the same file calls as everything else, so it works the same
// for a local, a joined and an SSH workspace (Always-On Server Fixes REQ-012,
// GAP-046). A failed stat is an error line in the main log, so a file known gone,
// or one this computer may not read, is only probed (no error) until that
// changes, and nothing is asked while the workspace's server can't be reached;
// the first look once it can catches up.
// =============================================================================

import { sameDiskStamp, type DiskStamp } from './modelCache'

/** How often an open editor looks at its file. */
export const DISK_CHECK_MS = 2_000

export type DiskChange = 'create' | 'update' | 'delete'

export type DiskProbe = 'ok' | 'missing' | 'denied'

export interface DiskCheckDeps {
  /** The file's stamp now; undefined when it has none (gone, or the stat failed). */
  stat: () => Promise<DiskStamp | undefined>
  /** Whether the file is there, gone, or not readable from here; it throws when the
   *  server can't be asked. */
  probe: () => Promise<DiskProbe>
  /** The stamp of the text the buffer last synced with, if it is known. */
  knownStamp: () => DiskStamp | undefined
  /** False while the file's server can't be reached: the look is skipped. */
  reachable?: () => boolean
  onChange: (change: DiskChange) => void
}

/** Look at the file every `intervalMs`; returns the stop. One look at a time. */
export function startDiskCheck(deps: DiskCheckDeps, intervalMs = DISK_CHECK_MS): () => void {
  // What the last look found: a stamp, 'missing' or 'denied', or nothing yet.
  let seen: DiskStamp | 'missing' | 'denied' | undefined
  let looking = false
  let stopped = false

  const look = async (): Promise<void> => {
    if (deps.reachable && !deps.reachable()) return
    // Gone or refused at the last look: only asked whether that changed (a stat of it
    // would fail and log again).
    if (seen === 'missing' || seen === 'denied') {
      const now = await deps.probe().catch(() => seen)
      if (stopped || now === seen) return
      if (now === 'denied') { seen = 'denied'; return }
    }
    if (stopped) return
    const stamp = await deps.stat()
    if (stopped) return
    if (stamp) {
      const before = seen
      seen = stamp
      if (before === 'missing') { deps.onChange('create'); return }
      // Unchanged since the last look, or the text the buffer holds is this stamp's
      // (a watch event already brought it, or the editor's own save): nothing to read.
      if (typeof before === 'object' && sameDiskStamp(before, stamp)) return
      const known = deps.knownStamp()
      if (typeof before !== 'object' && !known) return
      if (sameDiskStamp(known, stamp)) return
      deps.onChange('update')
      return
    }
    const now = await deps.probe().catch(() => undefined)
    if (stopped || seen === 'missing') return
    // Not this computer's to read (a path outside every folder it may read): looked at
    // again only once a probe says otherwise. Nothing is reported.
    if (now === 'denied') { seen = 'denied'; return }
    if (now !== 'missing') return
    const existed = typeof seen === 'object' || deps.knownStamp() !== undefined
    seen = 'missing'
    if (existed) deps.onChange('delete')
  }

  const timer = setInterval(() => {
    if (looking || stopped) return
    looking = true
    void look().catch(() => { /* a failed look: the next one tries again */ }).finally(() => { looking = false })
  }, intervalMs)

  return () => {
    stopped = true
    clearInterval(timer)
  }
}
