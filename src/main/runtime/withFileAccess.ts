import { englishT } from '../../shared/i18n'
import type { FileAccessContext, FileHost, Runtime } from './types'

export type WorkspaceFileAccess = FileAccessContext & { scopeId: string }

/** Bind lifecycle helpers to their owning workspace without changing the shared
 * runtime or its default scope. Watches retain the same context after startup. */
export function withFileAccess(runtime: Runtime, access: WorkspaceFileAccess): Runtime {
  if (!access?.scopeId) throw new Error(englishT('main:runtimeFileAccess.contextRequired'))
  const source = runtime.file
  const context = (extra?: FileAccessContext) => ({ ...extra, ...access })
  const file: FileHost = {
    ...source,
    readFile: (p, a) => source.readFile(p, context(a)),
    readBinary: (p, a) => source.readBinary(p, context(a)),
    readRange: (p, offset, length, a) => source.readRange(p, offset, length, context(a)),
    writeFile: (p, data, a) => source.writeFile(p, data, context(a)),
    writeBinary: (p, data, a) => source.writeBinary(p, data, context(a)),
    readDir: (p, a, includeFolderTools) => source.readDir(p, context(a), includeFolderTools),
    itemModifiedTimes: (targets, a) => source.itemModifiedTimes?.(targets, context(a)) ?? Promise.resolve(targets.map(() => null)),
    stat: (p, a) => source.stat(p, context(a)),
    remove: (p, a) => source.remove(p, context(a)),
    rename: (p, dest, a) => source.rename(p, dest, context(a)),
    mkdir: (p, a) => source.mkdir(p, context(a)),
    copy: (p, dest, a) => source.copy(p, dest, context(a)),
    importEntries: (entries, dest, mode, a) => source.importEntries(entries, dest, mode, context(a)),
    search: (p, query, opts, a) => source.search(p, query, opts, context(a)),
    searchContent: (p, opts, callbacks, a) => source.searchContent(p, opts, callbacks, context(a)),
    watch: (p, callback, a, onEnd) => source.watch(p, callback, context(a), onEnd),
    ...(source.provenance && { provenance: (p, opts, a) => source.provenance!(p, opts, context(a)) }),
    ...(source.workspaceSearch && { workspaceSearch: (p, opts, a) => source.workspaceSearch!(p, opts, context(a)) }),
    ...(source.workspaceRead && { workspaceRead: (p, name, section, a) => source.workspaceRead!(p, name, section, context(a)) }),
    ...(source.workspaceStatus && { workspaceStatus: (p, a) => source.workspaceStatus!(p, context(a)) }),
    ...(source.workspaceOutline && { workspaceOutline: (p, name, a) => source.workspaceOutline!(p, name, context(a)) }),
  }
  return new Proxy(runtime, {
    get(target, key) {
      if (key === 'file') return file
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
