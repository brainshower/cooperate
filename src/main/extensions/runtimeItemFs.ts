// =============================================================================
// Extension items on a remote host (Extensions Requirements REQ-013.1): the
// item files of a remote workspace are saved and read on that host, like
// `cate.storage`, through the runtime's file host. The data layer sees the same
// ItemFs it uses for the local disk.
// =============================================================================

import path from 'path'
import type { ItemFs } from '../extensionData/itemFs'
import type { FileAccessContext, FileHost, VcsHost } from '../runtime/types'

/** `host` is asked for afresh on every call: a reconnect builds a new runtime
 *  under the same id, and a long-lived store must go through the current one. */
export function runtimeItemFs(host: () => FileHost, options: { debounceMs?: number } = {}): ItemFs {
  const p = path.posix
  const debounceMs = options.debounceMs ?? 150
  const kind = async (target: string): Promise<'file' | 'dir' | null> => {
    try { const stat = await host().stat(target); return stat.isDirectory ? 'dir' : stat.isFile ? 'file' : null } catch { return null }
  }
  const list = async (target: string): Promise<Array<{ name: string; isDirectory: boolean }>> => {
    try { return (await host().readDir(target)).map(node => ({ name: node.name, isDirectory: node.isDirectory })) } catch { return [] }
  }
  const ensureParent = async (target: string): Promise<void> => { await host().mkdir(p.dirname(target)).catch(() => undefined) }
  async function copyDir(from: string, to: string): Promise<void> {
    await host().mkdir(to)
    for (const entry of await list(from)) {
      const source = p.join(from, entry.name); const target = p.join(to, entry.name)
      if (entry.isDirectory) await copyDir(source, target)
      else await host().writeBinary(target, await host().readBinary(source))
    }
  }
  return {
    join: (...parts) => p.join(...parts),
    dirname: target => p.dirname(target),
    basename: target => p.basename(target),
    relative: (from, to) => p.relative(from, to),
    async readText(target) { return await kind(target) === 'file' ? host().readFile(target) : null },
    async readBinary(target) { return await kind(target) === 'file' ? host().readBinary(target) : null },
    async writeText(target, content) { await ensureParent(target); await host().writeFile(target, content) },
    async writeBinary(target, data) { await ensureParent(target); await host().writeBinary(target, data) },
    async appendText(target, content) {
      await ensureParent(target)
      const existing = await kind(target) === 'file' ? await host().readFile(target) : ''
      await host().writeFile(target, existing + content)
    },
    list, kind,
    async mkdir(target) { await host().mkdir(target) },
    async remove(target) { if (await kind(target)) await host().remove(target) },
    async rename(from, to) { await ensureParent(to); await host().rename(from, to) },
    copyDir,
    watch(dir, onChange) {
      let pending = new Set<string>()
      let timer: ReturnType<typeof setTimeout> | undefined
      const stop = host().watch(dir, changed => {
        pending.add(changed)
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => { const paths = [...pending]; pending = new Set(); onChange(paths) }, debounceMs)
      })
      return () => { if (timer) clearTimeout(timer); stop() }
    },
    // The host watches a workspace's whole tree with one native watcher, shared with the file
    // explorer, so hearing of every arrival costs no polling and no round trips.
    watchArrivals(dir, onChange) {
      let pending = new Map<string, 'create' | 'update' | 'delete'>()
      let timer: ReturnType<typeof setTimeout> | undefined
      const stop = host().watch(dir, (changed, type) => {
        // A path created and then written to within one notice arrived; one created and removed did not.
        pending.set(changed, type === 'update' && pending.get(changed) === 'create' ? 'create' : type)
        // Told a fixed moment after the first of them, however many follow: a busy workspace can't hold an arrival back.
        timer ??= setTimeout(() => { timer = undefined; const changes = [...pending].map(([path, kind]) => ({ path, type: kind })); pending = new Map(); onChange(changes) }, debounceMs)
      })
      return () => { if (timer) clearTimeout(timer); stop() }
    },
  }
}

/** Whether a folder of a remote workspace is in a git repository (REQ-017.2),
 *  asked of the host that has it. A `.git` in the folder or a folder above it,
 *  up to the workspace's own; then git itself, for a repository that starts
 *  above the workspace. A host that can't answer counts as no repository. */
export function runtimeInGitRepository(vcs: () => VcsHost, workspacePath: string, access: FileAccessContext): (folder: string) => Promise<boolean> {
  const p = path.posix
  return async folder => {
    const inside = folder === workspacePath || !p.relative(workspacePath, folder).startsWith('..')
    try {
      for (let current = inside ? folder : workspacePath; ; current = p.dirname(current)) {
        if (await vcs().isRepo(current, access).catch(() => false)) return true
        if (current === workspacePath || p.dirname(current) === current) break
      }
      const status = await vcs().monitorStatus(workspacePath, access)
      return status.branch !== null || status.branches.length > 0
    } catch { return false }
  }
}
